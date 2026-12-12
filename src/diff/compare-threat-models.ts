/**
 * Threats in the change report (DATAP-917): which STRIDE threats a commit range adds, removes, or
 * moves to another status. The threat model is a pure function of Facts, so both sides are built
 * from the facts.json of each revision with the CLI's own rules, and nothing extra is cached.
 *
 * Threats are matched by element identity, framework and category. A renamed element (DATAP-866)
 * keeps its threats: its base identity key is rewritten to its head key through the change set
 * before matching. Person-set statuses never take part: a diff scans `git archive` exports, which
 * carry no earlier threat model, so only rule statuses are compared.
 */
import type { ChangeSet } from "@dataparade/kb-compare";

import { factsFileSchema, type FactsFile } from "../facts/schema";
import { buildThreatModel } from "../threat-model/build-threat-model";
import { elementNamesFromFacts } from "../threat-model/list-threats";
import type {
  ThreatEvidence,
  ThreatModelFile,
  ThreatModelThreat,
  ThreatRuleStatus,
} from "../threat-model/schema";

export const THREAT_CHANGE_REPORT_VERSION = 1 as const;

export type ThreatChangeKind = "added" | "removed" | "status_changed";

export interface ThreatChange {
  change: ThreatChangeKind;
  /** The threat id in the head for added and status_changed threats, in the base for removed ones. */
  threatId: string;
  /** For a status_changed threat whose element was renamed: its id in the base. */
  previousThreatId?: string;
  elementId: string;
  elementName: string;
  elementKind: ThreatModelThreat["elementKind"];
  frameworkElementKind: string;
  framework: string;
  category: string;
  categoryName: string;
  statusBefore: ThreatRuleStatus | null;
  statusAfter: ThreatRuleStatus | null;
  /** The evidence behind the newer status: the head's, or the base's for a removed threat. */
  evidence: ThreatEvidence[];
}

export interface ThreatChangeCounts {
  added: number;
  removed: number;
  statusChanged: number;
}

export interface ThreatChangeReport {
  kind: "dataparade_threat_changes";
  version: typeof THREAT_CHANGE_REPORT_VERSION;
  frameworks: ThreatModelFile["frameworks"];
  counts: ThreatChangeCounts;
  /** Ordered by change (status_changed, added, removed), then element name, then category. */
  changes: ThreatChange[];
}

export type ThreatChangeReportResult =
  | { outcome: "compared"; report: ThreatChangeReport }
  | { outcome: "skipped"; reason: string };

const MATCH_KEY_SEPARATOR = "\u0000";

function readFactsForThreatModel(facts: unknown, side: "base" | "head"): FactsFile | string {
  const parsedFacts = factsFileSchema.safeParse(facts);
  if (parsedFacts.success) return parsedFacts.data;
  const firstIssue = parsedFacts.error.issues[0];
  return `the ${side} facts.json does not match the facts schema${firstIssue ? ` (${firstIssue.path.join(".") || "root"}: ${firstIssue.message})` : ""}`;
}

/** Head identity key for each renamed base identity key, from the change set's renamed elements. */
function headIdentityKeysForRenamedBaseKeys(changeSet: ChangeSet): Map<string, string> {
  const headKeyForBaseKey = new Map<string, string>();
  for (const change of changeSet.changes) {
    if (change.change !== "renamed" || change.previousKey === undefined) continue;
    if (change.subject !== "component" && change.subject !== "dataFlow") continue;
    headKeyForBaseKey.set(`${change.subject}${MATCH_KEY_SEPARATOR}${change.previousKey}`, change.key);
  }
  return headKeyForBaseKey;
}

function threatMatchKey(threat: ThreatModelThreat, elementIdentityKey: string | undefined): string {
  return [threat.elementKind, elementIdentityKey ?? `id:${threat.elementId}`, threat.framework, threat.category].join(
    MATCH_KEY_SEPARATOR,
  );
}

function baseThreatMatchKey(threat: ThreatModelThreat, headKeyForBaseKey: Map<string, string>): string {
  if (threat.elementIdentityKey === undefined) return threatMatchKey(threat, undefined);
  const renamedHeadKey = headKeyForBaseKey.get(`${threat.elementKind}${MATCH_KEY_SEPARATOR}${threat.elementIdentityKey}`);
  return threatMatchKey(threat, renamedHeadKey ?? threat.elementIdentityKey);
}

const CHANGE_KIND_ORDER: Record<ThreatChangeKind, number> = { status_changed: 0, added: 1, removed: 2 };

function compareThreatChanges(left: ThreatChange, right: ThreatChange): number {
  return (
    CHANGE_KIND_ORDER[left.change] - CHANGE_KIND_ORDER[right.change] ||
    left.elementName.localeCompare(right.elementName) ||
    left.elementId.localeCompare(right.elementId) ||
    left.category.localeCompare(right.category)
  );
}

export function compareThreatModels(
  baseThreatModel: ThreatModelFile,
  baseFacts: FactsFile,
  headThreatModel: ThreatModelFile,
  headFacts: FactsFile,
  changeSet: ChangeSet,
): ThreatChangeReport {
  const headKeyForBaseKey = headIdentityKeysForRenamedBaseKeys(changeSet);
  const baseElementNames = elementNamesFromFacts(baseFacts);
  const headElementNames = elementNamesFromFacts(headFacts);
  const categoryNames = new Map(
    [...baseThreatModel.frameworks, ...headThreatModel.frameworks].flatMap((framework) =>
      framework.categories.map((category) => [`${framework.id}${MATCH_KEY_SEPARATOR}${category.id}`, category.name] as const),
    ),
  );
  const categoryNameOf = (threat: ThreatModelThreat) =>
    categoryNames.get(`${threat.framework}${MATCH_KEY_SEPARATOR}${threat.category}`) ?? threat.category;

  const describeThreat = (
    threat: ThreatModelThreat,
    elementNames: Map<string, string>,
  ): Omit<ThreatChange, "change" | "statusBefore" | "statusAfter"> => ({
    threatId: threat.id,
    elementId: threat.elementId,
    elementName: elementNames.get(threat.elementId) ?? threat.elementId,
    elementKind: threat.elementKind,
    frameworkElementKind: threat.frameworkElementKind,
    framework: threat.framework,
    category: threat.category,
    categoryName: categoryNameOf(threat),
    evidence: threat.evidence,
  });

  const baseThreatsByMatchKey = new Map(
    baseThreatModel.threats.map((threat) => [baseThreatMatchKey(threat, headKeyForBaseKey), threat] as const),
  );
  const matchedBaseKeys = new Set<string>();
  const changes: ThreatChange[] = [];

  for (const headThreat of headThreatModel.threats) {
    const matchKey = threatMatchKey(headThreat, headThreat.elementIdentityKey);
    const baseThreat = baseThreatsByMatchKey.get(matchKey);
    if (!baseThreat) {
      changes.push({ change: "added", ...describeThreat(headThreat, headElementNames), statusBefore: null, statusAfter: headThreat.ruleStatus });
      continue;
    }
    matchedBaseKeys.add(matchKey);
    if (baseThreat.ruleStatus === headThreat.ruleStatus) continue;
    changes.push({
      change: "status_changed",
      ...describeThreat(headThreat, headElementNames),
      ...(baseThreat.id !== headThreat.id ? { previousThreatId: baseThreat.id } : {}),
      statusBefore: baseThreat.ruleStatus,
      statusAfter: headThreat.ruleStatus,
    });
  }

  for (const [matchKey, baseThreat] of baseThreatsByMatchKey) {
    if (matchedBaseKeys.has(matchKey)) continue;
    changes.push({ change: "removed", ...describeThreat(baseThreat, baseElementNames), statusBefore: baseThreat.ruleStatus, statusAfter: null });
  }

  changes.sort(compareThreatChanges);
  return {
    kind: "dataparade_threat_changes",
    version: THREAT_CHANGE_REPORT_VERSION,
    frameworks: headThreatModel.frameworks,
    counts: {
      added: changes.filter((change) => change.change === "added").length,
      removed: changes.filter((change) => change.change === "removed").length,
      statusChanged: changes.filter((change) => change.change === "status_changed").length,
    },
    changes,
  };
}

/** Builds both threat models from the two revisions' facts and compares them. */
export function buildThreatChangeReport(baseFacts: unknown, headFacts: unknown, changeSet: ChangeSet): ThreatChangeReportResult {
  const parsedBaseFacts = readFactsForThreatModel(baseFacts, "base");
  if (typeof parsedBaseFacts === "string") return { outcome: "skipped", reason: parsedBaseFacts };
  const parsedHeadFacts = readFactsForThreatModel(headFacts, "head");
  if (typeof parsedHeadFacts === "string") return { outcome: "skipped", reason: parsedHeadFacts };
  const report = compareThreatModels(
    buildThreatModel(parsedBaseFacts),
    parsedBaseFacts,
    buildThreatModel(parsedHeadFacts),
    parsedHeadFacts,
    changeSet,
  );
  return { outcome: "compared", report };
}

function describeStatusChange(change: ThreatChange): string {
  if (change.change === "added") return `${change.statusAfter}`;
  if (change.change === "removed") return `was ${change.statusBefore}`;
  return `${change.statusBefore} → ${change.statusAfter}`;
}

function describeEvidence(change: ThreatChange): string {
  if (change.change === "removed" || change.evidence.length === 0) return "";
  return ` (${change.evidence.map((evidence) => `${evidence.control} at ${evidence.filePath}:${evidence.line}`).join("; ")})`;
}

const CHANGE_SIGNS: Record<ThreatChangeKind, string> = { added: "+", removed: "-", status_changed: "~" };

/** Text lines for summary.txt and the terminal, after the Facts summary. */
export function summarizeThreatChanges(result: ThreatChangeReportResult): string {
  if (result.outcome === "skipped") return `Threats were not compared: ${result.reason}.`;
  const { report } = result;
  const rulesVersions = report.frameworks.map((framework) => `${framework.id} rules v${framework.rulesVersion}`).join(", ");
  if (report.changes.length === 0) return `Threats: no changes (${rulesVersions}).`;
  const summaryLines = [
    `Threats: ${report.counts.added} added, ${report.counts.removed} removed, ${report.counts.statusChanged} changed status (${rulesVersions})`,
  ];
  for (const change of report.changes) {
    const elementKindLabel = change.elementKind === "dataFlow" ? "flow" : "component";
    summaryLines.push(
      `  ${CHANGE_SIGNS[change.change]} ${change.category} ${change.categoryName} on ${elementKindLabel} ${change.elementName}: ${describeStatusChange(change)}${describeEvidence(change)}`,
    );
  }
  return summaryLines.join("\n");
}
