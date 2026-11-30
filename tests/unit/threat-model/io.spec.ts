import fs from "fs";
import os from "os";
import path from "path";

import { layoutForDir, type OutputLayout } from "../../../src/facts/layout";
import { carryForwardPersonSetStatuses } from "../../../src/threat-model/carry-forward-person-set-statuses";
import {
  readPreviousThreatModelForCarryForward,
  readThreatModel,
  ThreatModelError,
  writeThreatModel,
} from "../../../src/threat-model/io";
import { threatIdForElementAndCategory, type ThreatModelFile } from "../../../src/threat-model/schema";

function buildThreatModel(scannedAt = "2026-11-01T00:00:00.000Z"): ThreatModelFile {
  const identity = { elementId: "component:api", framework: "stride", category: "spoofing" };
  return {
    schemaVersion: 1,
    scan: { projectName: "demo", scannedAt, cliVersion: "0.0.36", scannerVersion: "1.0.0" },
    frameworks: [{ id: "stride", rulesVersion: 1, categories: [{ id: "spoofing", name: "Spoofing" }] }],
    threats: [
      {
        id: threatIdForElementAndCategory(identity),
        elementKind: "component",
        frameworkElementKind: "process",
        ruleStatus: "open",
        ruleId: "rule-spoofing",
        evidence: [],
        ...identity,
      },
    ],
    unmatchedPersonSetStatuses: [],
  };
}

describe("threat model file io", () => {
  let temporaryDirectory: string;
  let layout: OutputLayout;

  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "threat-model-io-"));
    layout = layoutForDir(path.join(temporaryDirectory, ".dataparade"));
  });

  afterEach(() => {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it("writes threat-model.json and reads it back", () => {
    const threatModel = buildThreatModel();
    writeThreatModel(layout, threatModel);
    expect(fs.existsSync(layout.threatModelPath)).toBe(true);
    expect(fs.readFileSync(layout.threatModelPath, "utf8").endsWith("\n")).toBe(true);
    expect(readThreatModel(layout)).toEqual(threatModel);
  });

  it("refuses to write a threat model that does not match the schema", () => {
    const invalidThreatModel = { ...buildThreatModel(), schemaVersion: 2 } as unknown as ThreatModelFile;
    expect(() => writeThreatModel(layout, invalidThreatModel)).toThrow();
    expect(fs.existsSync(layout.threatModelPath)).toBe(false);
  });

  it("reports absent when there is no previous threat-model.json", () => {
    expect(readPreviousThreatModelForCarryForward(layout)).toEqual({ outcome: "absent" });
  });

  it("reads the previous threat model for carry-forward", () => {
    const threatModel = buildThreatModel();
    writeThreatModel(layout, threatModel);
    expect(readPreviousThreatModelForCarryForward(layout)).toEqual({ outcome: "read", threatModel });
  });

  it("keeps an unreadable previous file as threat-model.unreadable.json and reports why", () => {
    const unreadableContents = ["{ not json", JSON.stringify({ ...buildThreatModel(), schemaVersion: 2 })];
    for (const contents of unreadableContents) {
      fs.rmSync(layout.threatModelUnreadableCopyPath, { force: true });
      fs.mkdirSync(layout.dir, { recursive: true });
      fs.writeFileSync(layout.threatModelPath, contents, "utf8");
      const result = readPreviousThreatModelForCarryForward(layout);
      if (result.outcome !== "unreadable") throw new Error("expected an unreadable outcome");
      expect(result.reason.length).toBeGreaterThan(0);
      expect(result.unreadableCopyPath).toBe(layout.threatModelUnreadableCopyPath);
      expect(fs.readFileSync(layout.threatModelUnreadableCopyPath, "utf8")).toBe(contents);
    }
  });

  it("readThreatModel says to scan first when the file is missing", () => {
    let caught: unknown;
    try {
      readThreatModel(layout);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ThreatModelError);
    expect((caught as ThreatModelError).code).toBe("NO_THREAT_MODEL");
    expect((caught as ThreatModelError).message).toContain("Scan first");
  });

  it("survives a rescan end to end", () => {
    writeThreatModel(layout, buildThreatModel("2026-11-01T00:00:00.000Z"));
    const onDisk = JSON.parse(fs.readFileSync(layout.threatModelPath, "utf8"));
    onDisk.threats[0].personSetStatus = { status: "mitigated" };
    fs.writeFileSync(layout.threatModelPath, JSON.stringify(onDisk, null, 2), "utf8");

    const previous = readPreviousThreatModelForCarryForward(layout);
    if (previous.outcome !== "read") throw new Error("expected the previous file to be read");
    const { threatModel } = carryForwardPersonSetStatuses(buildThreatModel("2026-11-05T00:00:00.000Z"), previous.threatModel);
    writeThreatModel(layout, threatModel);

    const rewritten = JSON.parse(fs.readFileSync(layout.threatModelPath, "utf8"));
    expect(rewritten.scan.scannedAt).toBe("2026-11-05T00:00:00.000Z");
    expect(rewritten.threats[0].personSetStatus).toEqual({ status: "mitigated" });
  });
});
