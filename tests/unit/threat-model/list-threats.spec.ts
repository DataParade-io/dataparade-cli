import fs from "fs";
import os from "os";
import path from "path";

import type { FactsFile } from "../../../src/facts/schema";
import {
  ThreatListingError,
  listThreats,
  renderThreatListing,
  resolveThreatModelLayout,
} from "../../../src/threat-model/list-threats";
import type { ThreatModelFile, ThreatModelThreat } from "../../../src/threat-model/schema";

/** `dataparade threats` (DATAP-921). */

const scannedAt = "2026-12-01T00:00:00.000Z";
const scan = { projectName: "shop", scannedAt, cliVersion: "0.1.1", scannerVersion: "abc" };

function threat(overrides: Partial<ThreatModelThreat> & Pick<ThreatModelThreat, "elementId" | "category">): ThreatModelThreat {
  return {
    id: `threat:${overrides.elementId}:stride:${overrides.category}`,
    elementKind: "component",
    frameworkElementKind: "process",
    framework: "stride",
    ruleStatus: "unknown",
    ruleId: "stride/v3/process",
    evidence: [],
    ...overrides,
  };
}

const threatModel: ThreatModelFile = {
  schemaVersion: 1,
  scan,
  frameworks: [
    {
      id: "stride",
      rulesVersion: 3,
      categories: [
        { id: "S", name: "Spoofing" },
        { id: "T", name: "Tampering" },
        { id: "I", name: "Information disclosure" },
      ],
    },
  ],
  threats: [
    threat({ elementId: "cmp_api", category: "S" }),
    threat({ elementId: "cmp_api", category: "T" }),
    threat({
      elementId: "flow_mail",
      elementKind: "dataFlow",
      frameworkElementKind: "data_flow",
      category: "I",
      ruleStatus: "mitigated",
      ruleId: "stride/v3/data_flow",
      statusRuleId: "stride/v3/data_flow/I",
      evidence: [{ control: "tls", filePath: "src/mail.ts", line: 3 }],
    }),
    threat({
      elementId: "flow_mail",
      elementKind: "dataFlow",
      frameworkElementKind: "data_flow",
      category: "T",
      ruleStatus: "open",
      ruleId: "stride/v3/data_flow",
      evidence: [{ control: "plain_http", filePath: "src/mail.ts", line: 3 }],
      personSetStatus: { status: "accepted", by: "dev@example.com", note: "internal network only" },
    }),
  ],
  unmatchedPersonSetStatuses: [],
};

const facts: FactsFile = {
  schemaVersion: 1,
  scan,
  components: [
    { id: "cmp_api", name: "api", type: "asset", subType: "service", confidence: 1, sourceLocations: [], codeRefs: [] },
    { id: "cmp_mail", name: "Sendgrid", type: "third_party", subType: "", confidence: 1, sourceLocations: [], codeRefs: [] },
  ],
  dataFlows: [
    {
      id: "flow_mail",
      sourceComponentId: "cmp_api",
      targetComponentId: "cmp_mail",
      type: "api_call",
      confidence: 1,
      sourceLocations: [],
      codeRefs: [],
    },
  ],
  dataItems: [],
  relations: [],
};

let repositoryFolder: string;
let outputFolder: string;

beforeEach(() => {
  repositoryFolder = fs.mkdtempSync(path.join(os.tmpdir(), "dataparade-threats-"));
  outputFolder = path.join(repositoryFolder, ".dataparade");
  fs.mkdirSync(outputFolder);
  fs.writeFileSync(path.join(outputFolder, "threat-model.json"), JSON.stringify(threatModel));
  fs.writeFileSync(path.join(outputFolder, "facts.json"), JSON.stringify(facts));
});

afterEach(() => {
  fs.rmSync(repositoryFolder, { recursive: true, force: true });
});

describe("resolveThreatModelLayout", () => {
  it("finds the threat model from the repository, the output folder or a file in it", () => {
    expect(resolveThreatModelLayout(repositoryFolder).dir).toBe(outputFolder);
    expect(resolveThreatModelLayout(outputFolder).dir).toBe(outputFolder);
    expect(resolveThreatModelLayout(path.join(outputFolder, "dataflow.json")).dir).toBe(outputFolder);
  });
});

describe("listThreats", () => {
  it("names elements from facts.json and uses the person-set status over the rule status", () => {
    const listing = listThreats(repositoryFolder, {});
    expect(listing.elements.map((element) => element.elementName)).toEqual(["api", "api → Sendgrid"]);
    const tamperingOnFlow = listing.elements[1]!.threats.find((listed) => listed.threat.category === "T");
    expect(tamperingOnFlow?.status).toBe("accepted");
  });

  it("falls back to element ids when facts.json is missing", () => {
    fs.rmSync(path.join(outputFolder, "facts.json"));
    const listing = listThreats(repositoryFolder, {});
    expect(listing.elements.map((element) => element.elementName)).toEqual(["cmp_api", "flow_mail"]);
  });

  it("filters by status and by category id or name", () => {
    const unknownOnly = listThreats(repositoryFolder, { status: "unknown" });
    expect(unknownOnly.elements.flatMap((element) => element.threats.map((listed) => listed.threat.id))).toEqual([
      "threat:cmp_api:stride:S",
      "threat:cmp_api:stride:T",
    ]);

    const tampering = listThreats(repositoryFolder, { category: "tampering" });
    expect(tampering.elements.flatMap((element) => element.threats.map((listed) => listed.threat.id))).toEqual([
      "threat:cmp_api:stride:T",
      "threat:flow_mail:stride:T",
    ]);
    expect(tampering.countsByCategory.map((counts) => counts.categoryId)).toEqual(["T"]);

    const mitigatedDisclosure = listThreats(repositoryFolder, { status: "mitigated,accepted", category: "I" });
    expect(mitigatedDisclosure.elements.flatMap((element) => element.threats.map((listed) => listed.threat.id))).toEqual([
      "threat:flow_mail:stride:I",
    ]);
  });

  it("counts by category and status", () => {
    const listing = listThreats(repositoryFolder, {});
    const tamperingCounts = listing.countsByCategory.find((counts) => counts.categoryId === "T");
    expect(tamperingCounts?.countsByStatus).toMatchObject({ unknown: 1, accepted: 1, open: 0 });
    expect(tamperingCounts?.total).toBe(2);
  });

  it("rejects an unknown status or category", () => {
    expect(() => listThreats(repositoryFolder, { status: "missing" })).toThrow(ThreatListingError);
    expect(() => listThreats(repositoryFolder, { category: "Q" })).toThrow(/Unknown category Q/);
  });

  it("explains how to get a threat model when there is none", () => {
    const emptyFolder = fs.mkdtempSync(path.join(os.tmpdir(), "dataparade-threats-empty-"));
    try {
      expect(() => listThreats(emptyFolder, {})).toThrow(/No threat-model.json/);
    } finally {
      fs.rmSync(emptyFolder, { recursive: true, force: true });
    }
  });
});

describe("renderThreatListing", () => {
  it("prints text with the counts first, then each element with its evidence", () => {
    const text = renderThreatListing(listThreats(repositoryFolder, {}), "text");
    const textLines = text.split("\n");
    expect(textLines[0]).toBe(`Threats in shop, scanned ${scannedAt}, stride rules v3`);
    expect(textLines[2]).toBe("S Spoofing: 1 unknown");
    expect(textLines[3]).toBe("T Tampering: 1 unknown, 1 accepted");
    expect(text).toContain("api → Sendgrid (data flow)");
    expect(text).toContain("  I Information disclosure: mitigated");
    expect(text).toContain("    tls at src/mail.ts:3");
    expect(text).toContain(
      "  T Tampering: accepted (set by a person, dev@example.com: internal network only, rule says open)",
    );
  });

  it("prints Markdown tables", () => {
    const markdown = renderThreatListing(listThreats(repositoryFolder, {}), "markdown");
    expect(markdown).toContain("# Threats in shop");
    expect(markdown).toContain("| Category | open | unknown | mitigated | accepted | not_applicable | Total |");
    expect(markdown).toContain("| T Tampering | 0 | 1 | 0 | 1 | 0 | 2 |");
    expect(markdown).toContain("## api → Sendgrid (data flow)");
    expect(markdown).toContain("| I Information disclosure | mitigated | tls at `src/mail.ts:3` |");
  });

  it("prints JSON with the effective status and element names", () => {
    const parsed = JSON.parse(renderThreatListing(listThreats(repositoryFolder, { category: "I" }), "json"));
    expect(parsed.scan.projectName).toBe("shop");
    expect(parsed.filters).toEqual({ categoryIds: ["I"] });
    expect(parsed.elements).toHaveLength(1);
    expect(parsed.elements[0]).toMatchObject({ elementName: "api → Sendgrid", elementKind: "dataFlow" });
    expect(parsed.elements[0].threats[0]).toMatchObject({ category: "I", status: "mitigated", categoryName: "Information disclosure" });
  });

  it("says when no threat matches", () => {
    expect(renderThreatListing(listThreats(repositoryFolder, { status: "not_applicable" }), "text")).toContain(
      "No threats match.",
    );
  });
});
