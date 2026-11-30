/** Carries person-set threat statuses from the previous threat-model.json onto a fresh scan (DATAP-920). */
import type { ThreatModelFile, ThreatModelThreat, UnmatchedPersonSetThreatStatus } from "./schema";

export interface PersonSetStatusCarryForwardResult {
  threatModel: ThreatModelFile;
  carriedForwardCount: number;
  unmatchedCount: number;
}

const KEY_SEPARATOR = "\u0000";

function buildIdentityKey(entry: Pick<UnmatchedPersonSetThreatStatus, "elementKind" | "elementIdentityKey" | "framework" | "category">): string {
  return [entry.elementKind, entry.elementIdentityKey, entry.framework, entry.category].join(KEY_SEPARATOR);
}

function buildElementIdKey(entry: Pick<UnmatchedPersonSetThreatStatus, "elementKind" | "elementId" | "framework" | "category">): string {
  return [entry.elementKind, entry.elementId, entry.framework, entry.category].join(KEY_SEPARATOR);
}

function collectPreviousPersonSetEntries(previousThreatModel: ThreatModelFile): UnmatchedPersonSetThreatStatus[] {
  const entriesFromCurrentThreats: UnmatchedPersonSetThreatStatus[] = [];
  for (const threat of previousThreatModel.threats) {
    if (!threat.personSetStatus) continue;
    entriesFromCurrentThreats.push({
      threatId: threat.id,
      elementId: threat.elementId,
      elementKind: threat.elementKind,
      ...(threat.elementIdentityKey !== undefined ? { elementIdentityKey: threat.elementIdentityKey } : {}),
      framework: threat.framework,
      category: threat.category,
      personSetStatus: threat.personSetStatus,
      lastMatchedScannedAt: previousThreatModel.scan.scannedAt,
    });
  }
  return [...entriesFromCurrentThreats, ...previousThreatModel.unmatchedPersonSetStatuses];
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareUnmatchedEntries(left: UnmatchedPersonSetThreatStatus, right: UnmatchedPersonSetThreatStatus): number {
  return (
    compareText(left.elementKind, right.elementKind) ||
    compareText(left.elementId, right.elementId) ||
    compareText(left.framework, right.framework) ||
    compareText(left.category, right.category) ||
    compareText(left.lastMatchedScannedAt, right.lastMatchedScannedAt)
  );
}

export function carryForwardPersonSetStatuses(
  freshThreatModel: ThreatModelFile,
  previousThreatModel: ThreatModelFile | undefined,
): PersonSetStatusCarryForwardResult {
  if (!previousThreatModel) {
    return { threatModel: freshThreatModel, carriedForwardCount: 0, unmatchedCount: 0 };
  }

  const previousEntries = collectPreviousPersonSetEntries(previousThreatModel);
  const entryByIdentityKey = new Map<string, UnmatchedPersonSetThreatStatus>();
  const entryByElementIdKey = new Map<string, UnmatchedPersonSetThreatStatus>();
  for (const entry of previousEntries) {
    if (entry.elementIdentityKey !== undefined) {
      const identityKey = buildIdentityKey(entry);
      if (!entryByIdentityKey.has(identityKey)) entryByIdentityKey.set(identityKey, entry);
    }
    const elementIdKey = buildElementIdKey(entry);
    if (!entryByElementIdKey.has(elementIdKey)) entryByElementIdKey.set(elementIdKey, entry);
  }

  const consumedEntries = new Set<UnmatchedPersonSetThreatStatus>();
  const threatsWithCarriedStatuses: ThreatModelThreat[] = freshThreatModel.threats.map((freshThreat) => {
    let matchedEntry: UnmatchedPersonSetThreatStatus | undefined;
    if (freshThreat.elementIdentityKey !== undefined) {
      const byIdentity = entryByIdentityKey.get(buildIdentityKey(freshThreat));
      if (byIdentity && !consumedEntries.has(byIdentity)) matchedEntry = byIdentity;
    }
    if (!matchedEntry) {
      const byElementId = entryByElementIdKey.get(buildElementIdKey(freshThreat));
      if (byElementId && !consumedEntries.has(byElementId)) matchedEntry = byElementId;
    }
    if (!matchedEntry) return freshThreat;
    consumedEntries.add(matchedEntry);
    return { ...freshThreat, personSetStatus: { ...matchedEntry.personSetStatus } };
  });

  const unmatchedPersonSetStatuses = previousEntries
    .filter((entry) => !consumedEntries.has(entry))
    .map((entry) => ({ ...entry, personSetStatus: { ...entry.personSetStatus } }))
    .sort(compareUnmatchedEntries);

  return {
    threatModel: { ...freshThreatModel, threats: threatsWithCarriedStatuses, unmatchedPersonSetStatuses },
    carriedForwardCount: consumedEntries.size,
    unmatchedCount: unmatchedPersonSetStatuses.length,
  };
}
