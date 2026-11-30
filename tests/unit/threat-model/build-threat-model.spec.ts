import type { ComponentFact, DataFlowFact, FactsFile } from "../../../src/facts/schema";
import { buildThreatModel } from "../../../src/threat-model/build-threat-model";
import { threatModelFileSchema, type ThreatModelFile } from "../../../src/threat-model/schema";

const apiComponent: ComponentFact = {
  id: "cmp_api",
  identity: { kind: "component", key: "app:<unsectioned>|asset|service|src/api.ts|api", parts: {} },
  name: "api",
  type: "asset",
  subType: "service",
  confidence: 1,
  sourceLocations: [],
  codeRefs: [],
};

const mailComponent: ComponentFact = {
  id: "cmp_mail",
  name: "mail",
  type: "third_party",
  subType: "",
  confidence: 1,
  sourceLocations: [],
  codeRefs: [],
};

const databaseComponent: ComponentFact = {
  id: "cmp_db",
  name: "db",
  type: "asset",
  subType: "database",
  confidence: 1,
  sourceLocations: [],
  codeRefs: [],
};

function mailFlowWith(overrides: Partial<DataFlowFact> = {}): DataFlowFact {
  return {
    id: "flow_mail",
    identity: { kind: "dataFlow", key: "flow-key", parts: {} },
    sourceComponentId: "cmp_api",
    targetComponentId: "cmp_mail",
    type: "api_call",
    confidence: 1,
    sourceLocations: [],
    codeRefs: [],
    ...overrides,
  };
}

function factsWith(dataFlows: DataFlowFact[], scanOverrides: Partial<FactsFile["scan"]> = {}): FactsFile {
  return {
    schemaVersion: 1,
    scan: {
      projectName: "shop",
      scannedAt: "2026-10-09T00:00:00.000Z",
      cliVersion: "0.0.36",
      scannerVersion: "abc",
      ...scanOverrides,
    },
    components: [apiComponent, mailComponent, databaseComponent],
    dataFlows,
    dataItems: [],
    relations: [],
  };
}

function categoriesOfElement(threatModel: ThreatModelFile, elementId: string): string {
  return threatModel.threats
    .filter((threat) => threat.elementId === elementId)
    .map((threat) => threat.category)
    .join("");
}

function findThreat(threatModel: ThreatModelFile, elementId: string, category: string) {
  return threatModel.threats.find((threat) => threat.elementId === elementId && threat.category === category);
}

const flowWithTlsAndTimeoutControls = mailFlowWith({
  controls: [
    { control: "tls", effect: "mitigates", filePath: "src/api.ts", line: 2 },
    { control: "timeout", effect: "mitigates", filePath: "src/api.ts", line: 5 },
  ],
  authentication: { status: "none_seen", kinds: [], evidence: [] },
});

describe("buildThreatModel", () => {
  it("gives each component and flow its STRIDE categories, unknown without evidence (DATAP-914)", () => {
    const threatModel = buildThreatModel(factsWith([mailFlowWith()]));

    expect(categoriesOfElement(threatModel, "cmp_api")).toBe("STRIDE");
    expect(categoriesOfElement(threatModel, "cmp_mail")).toBe("SR");
    expect(categoriesOfElement(threatModel, "cmp_db")).toBe("TRID");
    expect(categoriesOfElement(threatModel, "flow_mail")).toBe("TID");
    for (const flowThreat of threatModel.threats.filter((threat) => threat.elementId === "flow_mail")) {
      expect(flowThreat.ruleStatus).toBe("unknown");
      expect(flowThreat.ruleId).toBe("stride/v3/data_flow");
      expect(flowThreat.evidence).toEqual([]);
      expect(flowThreat).not.toHaveProperty("statusRuleId");
    }
  });

  it("sets rule statuses from flow controls, with the evidence lines (DATAP-915)", () => {
    const threatModel = buildThreatModel(factsWith([flowWithTlsAndTimeoutControls]));

    expect(findThreat(threatModel, "flow_mail", "I")).toEqual({
      id: "threat:flow_mail:stride:I",
      elementId: "flow_mail",
      elementKind: "dataFlow",
      frameworkElementKind: "data_flow",
      elementIdentityKey: "flow-key",
      framework: "stride",
      category: "I",
      ruleStatus: "mitigated",
      ruleId: "stride/v3/data_flow",
      statusRuleId: "stride/v3/data_flow/I",
      evidence: [{ control: "tls", filePath: "src/api.ts", line: 2 }],
    });
    expect(findThreat(threatModel, "cmp_mail", "S")?.ruleStatus).toBe("mitigated");
    expect(findThreat(threatModel, "cmp_mail", "R")?.ruleStatus).toBe("unknown");
  });

  it("opens a threat when a control is weakened", () => {
    const threatModel = buildThreatModel(
      factsWith([
        mailFlowWith({
          controls: [{ control: "plaintext_http", effect: "weakens", filePath: "src/api.ts", line: 9 }],
        }),
      ]),
    );

    const informationDisclosureThreat = findThreat(threatModel, "flow_mail", "I");
    expect(informationDisclosureThreat?.ruleStatus).toBe("open");
    expect(informationDisclosureThreat?.statusRuleId).toBeDefined();
  });

  it("gives a structural flow no threats and leaves it out of its components' threats", () => {
    const threatModel = buildThreatModel(
      factsWith([mailFlowWith({ relationship: "uses_in_process", controls: flowWithTlsAndTimeoutControls.controls })]),
    );

    expect(categoriesOfElement(threatModel, "flow_mail")).toBe("");
    expect(findThreat(threatModel, "cmp_mail", "S")?.ruleStatus).toBe("unknown");
  });

  it("names the element by id, kind, framework element kind and identity key", () => {
    const threatModel = buildThreatModel(factsWith([mailFlowWith()]));

    expect(findThreat(threatModel, "cmp_api", "S")).toMatchObject({
      elementKind: "component",
      frameworkElementKind: "process",
      elementIdentityKey: "app:<unsectioned>|asset|service|src/api.ts|api",
    });
    const mailThreat = findThreat(threatModel, "cmp_mail", "S");
    expect(mailThreat).toMatchObject({ elementKind: "component", frameworkElementKind: "external_entity" });
    expect(mailThreat).not.toHaveProperty("elementIdentityKey");
    expect(findThreat(threatModel, "cmp_db", "T")).toMatchObject({
      elementKind: "component",
      frameworkElementKind: "data_store",
    });
    expect(findThreat(threatModel, "flow_mail", "T")).toMatchObject({
      elementKind: "dataFlow",
      frameworkElementKind: "data_flow",
    });
  });

  it("gives every threat a stable id that is unique in the file", () => {
    const facts = factsWith([mailFlowWith()]);
    const firstThreatIds = buildThreatModel(facts).threats.map((threat) => threat.id);
    const secondThreatIds = buildThreatModel(facts).threats.map((threat) => threat.id);

    expect(new Set(firstThreatIds).size).toBe(firstThreatIds.length);
    expect(secondThreatIds).toEqual(firstThreatIds);
  });

  it("copies the scan block of the facts, so the two files can be matched", () => {
    const stamps = {
      scannerCommit: "abc",
      cliVersion: "0.0.36",
      catalogHash: "cat",
      configHash: "cfg",
      aiInference: false,
      structureGraph: false,
      commitSha: null,
      dirty: null,
      rootCommitSha: null,
      scanRoot: null,
    };
    const facts = factsWith([mailFlowWith()], { stamps });

    expect(buildThreatModel(facts).scan).toEqual(facts.scan);
    expect(buildThreatModel(facts).scan.stamps).toEqual(stamps);
    expect(buildThreatModel(factsWith([])).scan.stamps).toBeUndefined();
  });

  it("lists the framework with its rules version and category names", () => {
    const { frameworks } = buildThreatModel(factsWith([]));

    expect(frameworks).toHaveLength(1);
    expect(frameworks[0]).toMatchObject({ id: "stride", rulesVersion: 3 });
    expect(frameworks[0]!.categories).toHaveLength(6);
    expect(frameworks[0]!.categories).toContainEqual({ id: "I", name: "Information disclosure" });
  });

  it("orders component threats before flow threats, in facts order", () => {
    const threatModel = buildThreatModel(factsWith([mailFlowWith()]));
    const elementIdsInOrder = threatModel.threats
      .map((threat) => threat.elementId)
      .filter((elementId, index, all) => all.indexOf(elementId) === index);

    expect(elementIdsInOrder).toEqual(["cmp_api", "cmp_mail", "cmp_db", "flow_mail"]);
  });

  it("matches the schema and has no person-set statuses", () => {
    const threatModel = buildThreatModel(factsWith([flowWithTlsAndTimeoutControls]));

    expect(() => threatModelFileSchema.parse(threatModel)).not.toThrow();
    expect(threatModel.threats.some((threat) => threat.personSetStatus !== undefined)).toBe(false);
    expect(threatModel.unmatchedPersonSetStatuses).toEqual([]);
  });
});
