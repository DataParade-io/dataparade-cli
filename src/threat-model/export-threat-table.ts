/**
 * `dataparade export threats` (DATAP-917): the threats of the latest scan as a flat table, one row
 * per threat, in CSV or JSON, for spreadsheets, ticket imports and GRC tools. It reads
 * `threat-model.json` like `dataparade threats` and applies the same filters, so the two always
 * agree on which threats exist and what their status is.
 */
import fs from "fs";
import path from "path";

import { listThreats, type ListedThreat, type ThreatListing } from "./list-threats";
import type { ThreatModelFile } from "./schema";

export const THREAT_TABLE_FORMATS = ["csv", "json"] as const;
export type ThreatTableFormat = (typeof THREAT_TABLE_FORMATS)[number];

export const THREAT_TABLE_SCHEMA_VERSION = 1 as const;

export interface ThreatTableRow {
  threatId: string;
  elementId: string;
  elementName: string;
  elementKind: string;
  frameworkElementKind: string;
  framework: string;
  rulesVersion: number | null;
  category: string;
  categoryName: string;
  status: string;
  ruleStatus: string;
  personSetStatus: string | null;
  personSetBy: string | null;
  personSetAt: string | null;
  personSetNote: string | null;
  ruleId: string;
  statusRuleId: string | null;
  evidence: string[];
}

/** Column order of the CSV, with each header's row field. Headers are snake_case for spreadsheet imports. */
const CSV_COLUMNS: ReadonlyArray<[header: string, field: keyof ThreatTableRow]> = [
  ["threat_id", "threatId"],
  ["element_id", "elementId"],
  ["element_name", "elementName"],
  ["element_kind", "elementKind"],
  ["framework_element_kind", "frameworkElementKind"],
  ["framework", "framework"],
  ["rules_version", "rulesVersion"],
  ["category", "category"],
  ["category_name", "categoryName"],
  ["status", "status"],
  ["rule_status", "ruleStatus"],
  ["person_set_status", "personSetStatus"],
  ["person_set_by", "personSetBy"],
  ["person_set_at", "personSetAt"],
  ["person_set_note", "personSetNote"],
  ["rule_id", "ruleId"],
  ["status_rule_id", "statusRuleId"],
  ["evidence", "evidence"],
];

export const THREAT_TABLE_CSV_HEADERS: readonly string[] = CSV_COLUMNS.map(([header]) => header);

function rulesVersionsByFramework(threatModel: ThreatModelFile): Map<string, number> {
  return new Map(threatModel.frameworks.map((framework) => [framework.id, framework.rulesVersion]));
}

function describeEvidence(listedThreat: ListedThreat): string[] {
  return listedThreat.threat.evidence.map((evidence) => `${evidence.control} at ${evidence.filePath}:${evidence.line}`);
}

export function buildThreatTableRows(listing: ThreatListing): ThreatTableRow[] {
  const rulesVersionForFramework = rulesVersionsByFramework(listing.threatModel);
  return listing.elements.flatMap((element) =>
    element.threats.map((listedThreat): ThreatTableRow => {
      const { threat } = listedThreat;
      return {
        threatId: threat.id,
        elementId: threat.elementId,
        elementName: element.elementName,
        elementKind: threat.elementKind,
        frameworkElementKind: threat.frameworkElementKind,
        framework: threat.framework,
        rulesVersion: rulesVersionForFramework.get(threat.framework) ?? null,
        category: threat.category,
        categoryName: listedThreat.categoryName,
        status: listedThreat.status,
        ruleStatus: threat.ruleStatus,
        personSetStatus: threat.personSetStatus?.status ?? null,
        personSetBy: threat.personSetStatus?.by ?? null,
        personSetAt: threat.personSetStatus?.at ?? null,
        personSetNote: threat.personSetStatus?.note ?? null,
        ruleId: threat.ruleId,
        statusRuleId: threat.statusRuleId ?? null,
        evidence: describeEvidence(listedThreat),
      };
    }),
  );
}

/**
 * RFC 4180 quoting. A cell that starts with `=`, `+`, `-`, `@`, tab or carriage return gets a
 * leading apostrophe so spreadsheets show it as text instead of running it as a formula: element
 * names and person-set notes come from code and people, not from us.
 */
function formatCsvCell(value: ThreatTableRow[keyof ThreatTableRow]): string {
  const text = value === null ? "" : Array.isArray(value) ? value.join("; ") : String(value);
  const textSafeFromFormulaInjection = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(textSafeFromFormulaInjection)
    ? `"${textSafeFromFormulaInjection.replace(/"/g, '""')}"`
    : textSafeFromFormulaInjection;
}

export function renderThreatTableAsCsv(rows: ThreatTableRow[]): string {
  const csvLines = [
    THREAT_TABLE_CSV_HEADERS.join(","),
    ...rows.map((row) => CSV_COLUMNS.map(([, field]) => formatCsvCell(row[field])).join(",")),
  ];
  return `${csvLines.join("\r\n")}\r\n`;
}

export function renderThreatTableAsJson(listing: ThreatListing, rows: ThreatTableRow[]): string {
  const threatTable = {
    schemaVersion: THREAT_TABLE_SCHEMA_VERSION,
    scan: listing.threatModel.scan,
    frameworks: listing.threatModel.frameworks,
    filters: listing.filters,
    threats: rows,
  };
  return `${JSON.stringify(threatTable, null, 2)}\n`;
}

export function renderThreatTable(listing: ThreatListing, format: ThreatTableFormat): string {
  const rows = buildThreatTableRows(listing);
  return format === "csv" ? renderThreatTableAsCsv(rows) : renderThreatTableAsJson(listing, rows);
}

export interface ThreatTableExportOptions {
  format: ThreatTableFormat;
  status?: string;
  category?: string;
  /** Where to write the table. Without it the table is returned for printing. */
  outputFilePath?: string;
}

export interface ThreatTableExportResult {
  renderedTable: string;
  threatCount: number;
  writtenFilePath?: string;
}

export function exportThreatTable(pathArgument: string, options: ThreatTableExportOptions): ThreatTableExportResult {
  const listing = listThreats(pathArgument, options);
  const renderedTable = renderThreatTable(listing, options.format);
  const threatCount = listing.elements.reduce((count, element) => count + element.threats.length, 0);
  if (!options.outputFilePath) return { renderedTable, threatCount };
  const writtenFilePath = path.resolve(options.outputFilePath);
  fs.mkdirSync(path.dirname(writtenFilePath), { recursive: true });
  fs.writeFileSync(writtenFilePath, renderedTable, "utf8");
  return { renderedTable, threatCount, writtenFilePath };
}
