import { loadNonPiiSignalRules as loadScannerNonPiiSignalRules } from "@dataparade/scanner";

export interface NonPiiSignalRule {
  id: string;
  category: "auth_artifacts" | "usage_metadata" | "telemetry" | "content_files" | "identifiers";
  labels: string[];
  patterns: RegExp[];
  capabilities: string[];
  directionHint?: "outbound_to_third_party" | "inbound_from_third_party";
}

let cachedRules: NonPiiSignalRule[] | undefined;

export function clearNonPiiSignalRulesCacheForTest(): void {
  cachedRules = undefined;
}

/** `non-pii-signals/auth-token-artifacts` -> `auth_token_artifacts`, the id the data-flow code keys on. */
function localRuleId(id: string): string {
  return id.replace(/^[^/]*\//, "").replace(/-/g, "_");
}

/** The scanner's non-personal signal rules, loaded by its rule engine. */
export function loadNonPiiSignalRules(): NonPiiSignalRule[] {
  if (cachedRules) return cachedRules;
  cachedRules = loadScannerNonPiiSignalRules().map((rule) => ({
    id: localRuleId(rule.ruleId),
    category: rule.category,
    labels: [...rule.labels],
    patterns: [...rule.patterns],
    capabilities: [...rule.capabilities],
    directionHint: rule.directionHint,
  }));
  return cachedRules;
}
