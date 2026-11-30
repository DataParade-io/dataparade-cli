import { carryForwardPersonSetStatuses } from "../../../src/threat-model/carry-forward-person-set-statuses";
import {
  threatIdForElementAndCategory,
  threatModelFileSchema,
  type ThreatModelFile,
  type ThreatModelThreat,
  type UnmatchedPersonSetThreatStatus,
} from "../../../src/threat-model/schema";

function buildThreat(overrides: Partial<ThreatModelThreat> = {}): ThreatModelThreat {
  const base = { elementId: "component:api", framework: "stride", category: "spoofing", ...overrides };
  return {
    id: threatIdForElementAndCategory(base),
    elementKind: "component",
    frameworkElementKind: "process",
    ruleStatus: "open",
    ruleId: "rule-spoofing",
    evidence: [],
    ...base,
  };
}

function buildThreatModel(
  threats: ThreatModelThreat[],
  scannedAt = "2026-11-01T00:00:00.000Z",
  unmatchedPersonSetStatuses: UnmatchedPersonSetThreatStatus[] = [],
): ThreatModelFile {
  return {
    schemaVersion: 1,
    scan: { projectName: "demo", scannedAt, cliVersion: "0.0.36", scannerVersion: "1.0.0" },
    frameworks: [{ id: "stride", rulesVersion: 1, categories: [{ id: "spoofing", name: "Spoofing" }] }],
    threats,
    unmatchedPersonSetStatuses,
  };
}

const MITIGATED_BY_ALEX = {
  status: "mitigated" as const,
  by: "alex@example.com",
  at: "2026-10-30T10:00:00.000Z",
  note: "Handled by the gateway",
};

describe("carryForwardPersonSetStatuses", () => {
  it("returns the fresh threat model unchanged when there is no previous file", () => {
    const fresh = buildThreatModel([buildThreat()]);
    const result = carryForwardPersonSetStatuses(fresh, undefined);
    expect(result.threatModel).toBe(fresh);
    expect(result.carriedForwardCount).toBe(0);
    expect(result.unmatchedCount).toBe(0);
  });

  it("keeps a person-set status when the same threat is found again", () => {
    const previous = buildThreatModel([buildThreat({ personSetStatus: MITIGATED_BY_ALEX })]);
    const fresh = buildThreatModel([buildThreat()], "2026-11-02T00:00:00.000Z");
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.threatModel.threats[0].personSetStatus).toEqual(MITIGATED_BY_ALEX);
    expect(result.carriedForwardCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
  });

  it("never changes the rule status or evidence of the fresh scan", () => {
    const previous = buildThreatModel([
      buildThreat({ ruleStatus: "open", evidence: [], personSetStatus: MITIGATED_BY_ALEX }),
    ]);
    const freshEvidence = [{ control: "mfa", filePath: "src/auth.ts", line: 4 }];
    const fresh = buildThreatModel(
      [buildThreat({ ruleStatus: "mitigated", evidence: freshEvidence })],
      "2026-11-02T00:00:00.000Z",
    );
    const { threatModel } = carryForwardPersonSetStatuses(fresh, previous);
    expect(threatModel.threats[0].ruleStatus).toBe("mitigated");
    expect(threatModel.threats[0].evidence).toEqual(freshEvidence);
    expect(threatModel.scan.scannedAt).toBe("2026-11-02T00:00:00.000Z");
  });

  it("follows an element whose id changed but whose identity key did not", () => {
    const previous = buildThreatModel([
      buildThreat({ elementId: "component:old-id", elementIdentityKey: "service:api", personSetStatus: MITIGATED_BY_ALEX }),
    ]);
    const fresh = buildThreatModel([buildThreat({ elementId: "component:new-id", elementIdentityKey: "service:api" })]);
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.threatModel.threats[0].personSetStatus).toEqual(MITIGATED_BY_ALEX);
    expect(result.unmatchedCount).toBe(0);
  });

  it("falls back to the element id when the element has no identity key", () => {
    const previous = buildThreatModel([buildThreat({ personSetStatus: MITIGATED_BY_ALEX })]);
    const fresh = buildThreatModel([buildThreat({ elementIdentityKey: "service:api" })]);
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.threatModel.threats[0].personSetStatus).toEqual(MITIGATED_BY_ALEX);
  });

  it("does not carry a status to another category or another framework of the same element", () => {
    const previous = buildThreatModel([buildThreat({ personSetStatus: MITIGATED_BY_ALEX })]);
    const fresh = buildThreatModel([
      buildThreat({ category: "tampering" }),
      buildThreat({ framework: "linddun" }),
    ]);
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.threatModel.threats.every((threat) => threat.personSetStatus === undefined)).toBe(true);
    expect(result.carriedForwardCount).toBe(0);
    expect(result.unmatchedCount).toBe(1);
  });

  it("does not carry a component's status to a data flow with the same id", () => {
    const previous = buildThreatModel([buildThreat({ elementId: "shared-id", personSetStatus: MITIGATED_BY_ALEX })]);
    const fresh = buildThreatModel([buildThreat({ elementId: "shared-id", elementKind: "dataFlow" })]);
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.threatModel.threats[0].personSetStatus).toBeUndefined();
    expect(result.unmatchedCount).toBe(1);
  });

  it("moves a person-set status whose threat is gone to unmatchedPersonSetStatuses, with the scan it was last matched in", () => {
    const previous = buildThreatModel([buildThreat({ personSetStatus: MITIGATED_BY_ALEX })], "2026-11-01T00:00:00.000Z");
    const fresh = buildThreatModel([], "2026-11-02T00:00:00.000Z");
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.unmatchedCount).toBe(1);
    expect(result.threatModel.unmatchedPersonSetStatuses).toEqual([
      {
        threatId: previous.threats[0].id,
        elementId: "component:api",
        elementKind: "component",
        framework: "stride",
        category: "spoofing",
        personSetStatus: MITIGATED_BY_ALEX,
        lastMatchedScannedAt: "2026-11-01T00:00:00.000Z",
      },
    ]);
  });

  it("keeps unmatched person-set statuses across later scans", () => {
    const firstScan = buildThreatModel([buildThreat({ personSetStatus: MITIGATED_BY_ALEX })], "2026-11-01T00:00:00.000Z");
    const secondScan = carryForwardPersonSetStatuses(buildThreatModel([], "2026-11-02T00:00:00.000Z"), firstScan).threatModel;
    const thirdScan = carryForwardPersonSetStatuses(buildThreatModel([], "2026-11-03T00:00:00.000Z"), secondScan);
    expect(thirdScan.unmatchedCount).toBe(1);
    expect(thirdScan.threatModel.unmatchedPersonSetStatuses[0].lastMatchedScannedAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("re-attaches an unmatched person-set status when its threat comes back", () => {
    const firstScan = buildThreatModel([buildThreat({ personSetStatus: MITIGATED_BY_ALEX })], "2026-11-01T00:00:00.000Z");
    const secondScan = carryForwardPersonSetStatuses(buildThreatModel([], "2026-11-02T00:00:00.000Z"), firstScan).threatModel;
    const thirdScan = carryForwardPersonSetStatuses(buildThreatModel([buildThreat()], "2026-11-03T00:00:00.000Z"), secondScan);
    expect(thirdScan.threatModel.threats[0].personSetStatus).toEqual(MITIGATED_BY_ALEX);
    expect(thirdScan.threatModel.unmatchedPersonSetStatuses).toEqual([]);
    expect(thirdScan.carriedForwardCount).toBe(1);
  });

  it("prefers the status on a current threat over an older unmatched one for the same threat", () => {
    const olderUnmatched: UnmatchedPersonSetThreatStatus = {
      threatId: threatIdForElementAndCategory({ elementId: "component:api", framework: "stride", category: "spoofing" }),
      elementId: "component:api",
      elementKind: "component",
      framework: "stride",
      category: "spoofing",
      personSetStatus: { status: "open", note: "older" },
      lastMatchedScannedAt: "2026-10-01T00:00:00.000Z",
    };
    const previous = buildThreatModel(
      [buildThreat({ personSetStatus: MITIGATED_BY_ALEX })],
      "2026-11-01T00:00:00.000Z",
      [olderUnmatched],
    );
    const fresh = buildThreatModel([buildThreat()], "2026-11-02T00:00:00.000Z");
    const result = carryForwardPersonSetStatuses(fresh, previous);
    expect(result.threatModel.threats[0].personSetStatus).toEqual(MITIGATED_BY_ALEX);
    expect(result.threatModel.unmatchedPersonSetStatuses).toEqual([olderUnmatched]);
    expect(result.carriedForwardCount).toBe(1);
    expect(result.unmatchedCount).toBe(1);
  });

  it("gives the same output for the same inputs, and does not mutate them", () => {
    const previous = buildThreatModel(
      [buildThreat({ personSetStatus: MITIGATED_BY_ALEX }), buildThreat({ elementId: "component:db", personSetStatus: { status: "open" } })],
      "2026-11-01T00:00:00.000Z",
    );
    const fresh = buildThreatModel([buildThreat()], "2026-11-02T00:00:00.000Z");
    const previousSnapshot = JSON.stringify(previous);
    const freshSnapshot = JSON.stringify(fresh);
    const first = carryForwardPersonSetStatuses(fresh, previous);
    const second = carryForwardPersonSetStatuses(fresh, previous);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(previous)).toBe(previousSnapshot);
    expect(JSON.stringify(fresh)).toBe(freshSnapshot);
    expect(first.threatModel).not.toBe(fresh);
  });

  it("returns a file that matches the schema", () => {
    const previous = buildThreatModel([
      buildThreat({ personSetStatus: MITIGATED_BY_ALEX }),
      buildThreat({ elementId: "component:gone", personSetStatus: { status: "open" } }),
    ]);
    const fresh = buildThreatModel([buildThreat()], "2026-11-02T00:00:00.000Z");
    const { threatModel } = carryForwardPersonSetStatuses(fresh, previous);
    expect(threatModelFileSchema.safeParse(threatModel).success).toBe(true);
  });
});
