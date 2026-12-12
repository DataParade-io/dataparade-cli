import { loadStrideRules } from "@dataparade/scanner";
import type { ChangeSet } from "@dataparade/kb-compare";

import { buildThreatChangeReport, summarizeThreatChanges, type ThreatChange } from "../../../src/diff/compare-threat-models";
import type { ComponentFact, DataFlowFact, FactsFile } from "../../../src/facts/schema";

/** Threats in the change report (DATAP-917). */

function component(name: string, type: string, subType: string, filePath = `src/${name}.ts`): ComponentFact {
  return {
    id: `cmp_${name}`,
    identity: { kind: "component", key: `app:<unsectioned>|${type}|${subType}|${filePath}|${name}`, parts: {} },
    name,
    type,
    subType,
    confidence: 1,
    sourceLocations: [],
    codeRefs: [],
  };
}

function flow(sourceName: string, targetName: string, overrides: Partial<DataFlowFact> = {}): DataFlowFact {
  return {
    id: `flow_${sourceName}_${targetName}`,
    identity: { kind: "dataFlow", key: `flow|${sourceName}|${targetName}`, parts: {} },
    sourceComponentId: `cmp_${sourceName}`,
    targetComponentId: `cmp_${targetName}`,
    type: "api_call",
    confidence: 1,
    sourceLocations: [],
    codeRefs: [],
    ...overrides,
  };
}

function facts(components: ComponentFact[], dataFlows: DataFlowFact[]): FactsFile {
  return {
    schemaVersion: 1,
    scan: { projectName: "shop", scannedAt: "2026-12-02T00:00:00.000Z", cliVersion: "0.1.5", scannerVersion: "abc" },
    components,
    dataFlows,
    dataItems: [],
    relations: [],
  };
}

function changeSetWith(changes: ChangeSet["changes"] = []): ChangeSet {
  return {
    kind: "dataparade_change_set",
    version: 1,
    base: { modelHash: "a" },
    head: { modelHash: "b" },
    unchanged: false,
    configChanged: false,
    renames: "applied",
    changes,
    splits: [],
    unmatched: [],
  };
}

const api = component("api", "asset", "service");
const mail = component("mail", "third_party", "");
const tlsControls: DataFlowFact["controls"] = [{ control: "tls", effect: "mitigates", filePath: "src/api.ts", line: 2 }];
const mailFlowOverTls = flow("api", "mail", { controls: tlsControls });

function compared(baseFacts: FactsFile, headFacts: FactsFile, changeSet = changeSetWith()) {
  const result = buildThreatChangeReport(baseFacts, headFacts, changeSet);
  if (result.outcome !== "compared") throw new Error(`expected a comparison, got: ${result.reason}`);
  return result.report;
}

const describeChange = (change: ThreatChange) =>
  `${change.change} ${change.elementName} ${change.category} ${change.statusBefore ?? "-"}→${change.statusAfter ?? "-"}`;

const strideRulesVersion = loadStrideRules().version;

describe("buildThreatChangeReport", () => {
  it("reports no changes for the same facts", () => {
    const report = compared(facts([api, mail], [mailFlowOverTls]), facts([api, mail], [mailFlowOverTls]));
    expect(report.changes).toEqual([]);
    expect(report.counts).toEqual({ added: 0, removed: 0, statusChanged: 0 });
  });

  it("shows a new S and I threat when a commit adds an unauthenticated flow that carries credentials", () => {
    const pastebin = component("pastebin", "third_party", "");
    const credentialsOverPlainHttp = flow("api", "pastebin", {
      dataCategories: ["credentials"],
      authentication: { status: "none_seen", kinds: [], evidence: [] },
      controls: [{ control: "plaintext_http", effect: "weakens", filePath: "src/paste.ts", line: 7 }],
    });

    const report = compared(
      facts([api, mail], [mailFlowOverTls]),
      facts([api, mail, pastebin], [mailFlowOverTls, credentialsOverPlainHttp]),
    );

    expect(report.changes.map(describeChange)).toEqual([
      "added api → pastebin D -→unknown",
      "added api → pastebin I -→open",
      "added api → pastebin T -→open",
      "added pastebin R -→unknown",
      "added pastebin S -→open",
    ]);
    const spoofing = report.changes.find((change) => change.category === "S")!;
    expect(spoofing).toMatchObject({ elementKind: "component", categoryName: "Spoofing", threatId: "threat:cmp_pastebin:stride:S" });
    const informationDisclosure = report.changes.find((change) => change.category === "I")!;
    expect(informationDisclosure.evidence).toEqual([{ control: "plaintext_http", filePath: "src/paste.ts", line: 7 }]);
  });

  it("reports rule status changes, with the head's evidence, before additions and removals", () => {
    const db = component("db", "asset", "database");
    const mailFlowOverPlainHttp = flow("api", "mail", {
      controls: [{ control: "plaintext_http", effect: "weakens", filePath: "src/api.ts", line: 4 }],
    });

    const report = compared(facts([api, mail, db], [mailFlowOverTls]), facts([api, mail], [mailFlowOverPlainHttp]));

    expect(report.changes.map(describeChange)).toEqual([
      "status_changed api → mail I mitigated→open",
      "status_changed api → mail T mitigated→open",
      "status_changed mail S mitigated→open",
      "removed db D unknown→-",
      "removed db I unknown→-",
      "removed db R unknown→-",
      "removed db T unknown→-",
    ]);
    expect(report.counts).toEqual({ added: 0, removed: 4, statusChanged: 3 });
    expect(report.changes[0]!.evidence).toEqual([{ control: "plaintext_http", filePath: "src/api.ts", line: 4 }]);
  });

  it("keeps the threats of a renamed element instead of removing and adding them", () => {
    const mailBeforeRename = component("mail", "third_party", "", "src/mailer.ts");
    const mailAfterRename = { ...component("mail", "third_party", "", "src/email.ts"), id: "cmp_mail_renamed" };
    const renamed = changeSetWith([
      {
        changeId: "0123456789abcdef",
        change: "renamed",
        subject: "component",
        key: mailAfterRename.identity!.key,
        previousKey: mailBeforeRename.identity!.key,
        name: "mail",
      },
    ]);

    const report = compared(facts([api, mailBeforeRename], []), facts([api, mailAfterRename], []), renamed);
    expect(report.changes).toEqual([]);
  });

  it("skips the comparison when a side's facts do not match the schema", () => {
    const result = buildThreatChangeReport({ schemaVersion: 1 }, facts([api], []), changeSetWith());
    expect(result.outcome).toBe("skipped");
    expect(summarizeThreatChanges(result)).toMatch(/^Threats were not compared: the base facts.json does not match/);
  });
});

describe("summarizeThreatChanges", () => {
  it("prints counts, then one line per change with its status and evidence", () => {
    const pastebin = component("pastebin", "third_party", "");
    const credentialsOverPlainHttp = flow("api", "pastebin", {
      controls: [{ control: "plaintext_http", effect: "weakens", filePath: "src/paste.ts", line: 7 }],
    });
    const summary = summarizeThreatChanges(
      buildThreatChangeReport(facts([api], []), facts([api, pastebin], [credentialsOverPlainHttp]), changeSetWith()),
    );
    expect(summary.split("\n")).toEqual([
      `Threats: 5 added, 0 removed, 0 changed status (stride rules v${strideRulesVersion})`,
      "  + D Denial of service on flow api → pastebin: unknown",
      "  + I Information disclosure on flow api → pastebin: open (plaintext_http at src/paste.ts:7)",
      "  + T Tampering on flow api → pastebin: open (plaintext_http at src/paste.ts:7)",
      "  + R Repudiation on component pastebin: unknown",
      "  + S Spoofing on component pastebin: open (plaintext_http at src/paste.ts:7)",
    ]);
  });

  it("says when nothing changed", () => {
    expect(summarizeThreatChanges(buildThreatChangeReport(facts([api], []), facts([api], []), changeSetWith()))).toBe(
      `Threats: no changes (stride rules v${strideRulesVersion}).`,
    );
  });
});
