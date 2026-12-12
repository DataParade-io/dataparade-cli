import { loadPiiSignalRules as loadScannerPiiSignalRules } from "@dataparade/scanner";

/**
 * A scanner detector rule. Its `id` is the personal-data type it detects, a W3C DPV concept
 * CURIE from the scanner's patterns/personal-data-taxonomy.yaml (`pd:EmailAddress`,
 * `dpx:FirstName`; DATAP-947). `labels` is that type, which `dataShared` reports.
 */
export interface PiiSignalRule {
  id: string;
  category: "identifiers" | "profile_data" | "credentials";
  labels: string[];
  patterns: RegExp[];
}

let cachedRules: PiiSignalRule[] | undefined;

export function clearPiiSignalRulesCacheForTest(): void {
  cachedRules = undefined;
}

/** The scanner's personal-data signal rules, loaded by its rule engine. */
export function loadPiiSignalRules(): PiiSignalRule[] {
  if (cachedRules) return cachedRules;
  cachedRules = loadScannerPiiSignalRules().map((rule) => ({
    id: rule.id,
    category: rule.category,
    labels: [rule.id],
    patterns: [...rule.patterns],
  }));
  return cachedRules;
}
