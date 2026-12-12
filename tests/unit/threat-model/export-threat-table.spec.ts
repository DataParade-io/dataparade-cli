import fs from "fs";
import os from "os";
import path from "path";

import type { FactsFile } from "../../../src/facts/schema";
import {
  THREAT_TABLE_CSV_HEADERS,
  buildThreatTableRows,
  exportThreatTable,
  renderThreatTableAsCsv,
} from "../../../src/threat-model/export-threat-table";
import { listThreats } from "../../../src/threat-model/list-threats";
import type { ThreatModelFile, ThreatModelThreat } from "../../../src/threat-model/schema";

/** `dataparade export threats` (DATAP-917). */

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
      personSetStatus: { status: "accepted", by: "dev@example.com", at: "2026-12-01T10:00:00.000Z", note: "internal network, \"VPN\" only" },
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
  repositoryFolder = fs.mkdtempSync(path.join(os.tmpdir(), "dataparade-export-threats-"));
  outputFolder = path.join(repositoryFolder, ".dataparade");
  fs.mkdirSync(outputFolder);
  fs.writeFileSync(path.join(outputFolder, "threat-model.json"), JSON.stringify(threatModel));
  fs.writeFileSync(path.join(outputFolder, "facts.json"), JSON.stringify(facts));
});

afterEach(() => {
  fs.rmSync(repositoryFolder, { recursive: true, force: true });
});

function parseCsvLine(csvLine: string): string[] {
  const cells: string[] = [];
  let currentCell = "";
  let insideQuotes = false;
  for (let characterIndex = 0; characterIndex < csvLine.length; characterIndex += 1) {
    const character = csvLine[characterIndex]!;
    if (insideQuotes) {
      if (character === '"' && csvLine[characterIndex + 1] === '"') {
        currentCell += '"';
        characterIndex += 1;
      } else if (character === '"') {
        insideQuotes = false;
      } else {
        currentCell += character;
      }
    } else if (character === '"') {
      insideQuotes = true;
    } else if (character === ",") {
      cells.push(currentCell);
      currentCell = "";
    } else {
      currentCell += character;
    }
  }
  cells.push(currentCell);
  return cells;
}

function csvRowsAsRecords(csv: string): Array<Record<string, string>> {
  const [headerLine, ...dataLines] = csv.trimEnd().split("\r\n");
  const headers = parseCsvLine(headerLine!);
  return dataLines.map((dataLine) => Object.fromEntries(parseCsvLine(dataLine).map((cell, index) => [headers[index], cell])));
}

describe("exportThreatTable as CSV", () => {
  it("writes one row per threat with the effective status, names from facts.json and evidence", () => {
    const { renderedTable, threatCount } = exportThreatTable(repositoryFolder, { format: "csv" });
    expect(threatCount).toBe(4);
    expect(renderedTable.split("\r\n")[0]).toBe(THREAT_TABLE_CSV_HEADERS.join(","));

    const records = csvRowsAsRecords(renderedTable);
    expect(records.map((record) => record.threat_id)).toEqual([
      "threat:cmp_api:stride:S",
      "threat:cmp_api:stride:T",
      "threat:flow_mail:stride:I",
      "threat:flow_mail:stride:T",
    ]);
    const acceptedTampering = records[3]!;
    expect(acceptedTampering).toMatchObject({
      element_name: "api → Sendgrid",
      element_kind: "dataFlow",
      rules_version: "3",
      category_name: "Tampering",
      status: "accepted",
      rule_status: "open",
      person_set_status: "accepted",
      person_set_by: "dev@example.com",
      person_set_at: "2026-12-01T10:00:00.000Z",
      person_set_note: 'internal network, "VPN" only',
      evidence: "plain_http at src/mail.ts:3",
      status_rule_id: "",
    });
  });

  it("applies the same status and category filters as dataparade threats", () => {
    const { renderedTable } = exportThreatTable(repositoryFolder, { format: "csv", status: "unknown", category: "S" });
    expect(csvRowsAsRecords(renderedTable).map((record) => record.threat_id)).toEqual(["threat:cmp_api:stride:S"]);
  });

  it("keeps spreadsheet formulas in element names as text", () => {
    const rows = buildThreatTableRows(listThreats(repositoryFolder, { category: "S" }));
    const csv = renderThreatTableAsCsv([{ ...rows[0]!, elementName: '=HYPERLINK("http://evil")' }]);
    expect(csvRowsAsRecords(csv)[0]!.element_name).toBe("'=HYPERLINK(\"http://evil\")");
  });
});

describe("exportThreatTable as JSON", () => {
  it("writes the scan, the frameworks, the filters and the rows to a file", () => {
    const outputFilePath = path.join(repositoryFolder, "exports", "threats.json");
    const result = exportThreatTable(outputFolder, { format: "json", status: "accepted", outputFilePath });
    expect(result.writtenFilePath).toBe(outputFilePath);

    const threatTable = JSON.parse(fs.readFileSync(outputFilePath, "utf8"));
    expect(threatTable.schemaVersion).toBe(1);
    expect(threatTable.scan.projectName).toBe("shop");
    expect(threatTable.frameworks[0].rulesVersion).toBe(3);
    expect(threatTable.filters).toEqual({ statuses: ["accepted"] });
    expect(threatTable.threats).toEqual([
      expect.objectContaining({
        threatId: "threat:flow_mail:stride:T",
        status: "accepted",
        personSetNote: 'internal network, "VPN" only',
        evidence: ["plain_http at src/mail.ts:3"],
      }),
    ]);
  });
});
