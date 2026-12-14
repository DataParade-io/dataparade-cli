import { createHash } from "crypto";

import type { FactsInput, IdentityInput } from "./input";

/**
 * Canonical form of a scan (DATAP-849): what the scan says about the system, with everything
 * that changes when nothing real changed left out.
 *
 * Left out: the `scan` block (time, project name, versions), ids (they are derived from keys),
 * source locations, line numbers, code refs, occurrence counts, relations (flows already hold
 * them), and the order of the arrays. Confidence is kept only as a band, so a small score
 * change is not a change.
 *
 * Components, flows, data items and groups are matched by `identity.key`. Facts without an
 * identity (CLI 0.0.32 and earlier) cannot be matched; they are listed in `withoutIdentity`
 * and are not in the model hash.
 */

export type ConfidenceBand = "low" | "medium" | "high";

/** low: below 0.5; medium: 0.5 to below 0.8; high: 0.8 and above. */
export function confidenceBand(confidence: number): ConfidenceBand {
  if (confidence >= 0.8) return "high";
  if (confidence >= 0.5) return "medium";
  return "low";
}

export interface CanonicalComponent {
  key: string;
  duplicateIndex?: number;
  name: string;
  type: string;
  subType: string;
  confidence: ConfidenceBand;
}

export interface CanonicalDataFlow {
  key: string;
  duplicateIndex?: number;
  /** Keys of the endpoints; `id:<id>` when an endpoint has no identity. */
  source: string;
  target: string;
  type: string;
  targetScope: string | null;
  confidence: ConfidenceBand;
}

export interface CanonicalGroup {
  key: string;
  duplicateIndex?: number;
  label: string;
  basis: string | null;
  /** Keys of the components that handle the group, sorted. */
  handledBy: string[];
}

export interface CanonicalDataItem {
  key: string;
  labels: string[];
  groups: CanonicalGroup[];
}

export interface WithoutIdentity {
  subject: "component" | "dataFlow" | "dataItem" | "group";
  id: string;
}

/**
 * What rename matching needs to rebuild a key (DATAP-866): the identity parts and the element's
 * files, sorted. Not part of the model, so it is not in the model hash.
 */
export interface KeySource {
  parts: Record<string, string>;
  files: string[];
}

export interface CanonicalScan {
  components: CanonicalComponent[];
  dataFlows: CanonicalDataFlow[];
  dataItems: CanonicalDataItem[];
  withoutIdentity: WithoutIdentity[];
  /** By element key (with its `#n`). */
  keySources: { components: Record<string, KeySource>; dataFlows: Record<string, KeySource> };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sorts by key, then by duplicate index, so the order never depends on the input order. */
function byKey<T extends { key: string; duplicateIndex?: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => compareStrings(a.key, b.key) || (a.duplicateIndex ?? 1) - (b.duplicateIndex ?? 1));
}

function duplicate(identity: IdentityInput): { duplicateIndex?: number } {
  return identity.duplicateIndex ? { duplicateIndex: identity.duplicateIndex } : {};
}

const filesOf = (locations?: Array<{ filePath: string }>) =>
  [...new Set((locations ?? []).map((l) => l.filePath.split("\\").join("/")))].sort(compareStrings);

export function canonicalize(facts: FactsInput): CanonicalScan {
  const withoutIdentity: WithoutIdentity[] = [];
  const keySources: CanonicalScan["keySources"] = { components: {}, dataFlows: {} };
  const componentKey = new Map<string, string>();
  const components: CanonicalComponent[] = [];
  for (const c of facts.components) {
    if (!c.identity) {
      withoutIdentity.push({ subject: "component", id: c.id });
      continue;
    }
    componentKey.set(c.id, c.identity.key);
    keySources.components[c.identity.key] = { parts: c.identity.parts, files: filesOf(c.sourceLocations) };
    components.push({
      key: c.identity.key,
      ...duplicate(c.identity),
      name: c.name,
      type: c.type,
      subType: c.subType,
      confidence: confidenceBand(c.confidence),
    });
  }
  const keyOf = (id: string) => componentKey.get(id) ?? `id:${id}`;

  const dataFlows: CanonicalDataFlow[] = [];
  for (const f of facts.dataFlows) {
    if (!f.identity) {
      withoutIdentity.push({ subject: "dataFlow", id: f.id });
      continue;
    }
    keySources.dataFlows[f.identity.key] = { parts: f.identity.parts, files: filesOf(f.sourceLocations) };
    dataFlows.push({
      key: f.identity.key,
      ...duplicate(f.identity),
      source: keyOf(f.sourceComponentId),
      target: keyOf(f.targetComponentId),
      type: f.type,
      targetScope: f.targetScope ?? null,
      confidence: confidenceBand(f.confidence),
    });
  }

  const dataItems: CanonicalDataItem[] = [];
  for (const item of facts.dataItems) {
    if (!item.identity) {
      withoutIdentity.push({ subject: "dataItem", id: item.id });
      continue;
    }
    const groups: CanonicalGroup[] = [];
    for (const g of item.groups) {
      if (!g.identity) {
        withoutIdentity.push({ subject: "group", id: g.id });
        continue;
      }
      groups.push({
        key: g.identity.key,
        ...duplicate(g.identity),
        label: g.label,
        basis: g.basis ?? null,
        handledBy: [...new Set(g.handledBy.map(keyOf))].sort(compareStrings),
      });
    }
    dataItems.push({ key: item.identity.key, labels: [...new Set(item.labels)].sort(compareStrings), groups: byKey(groups) });
  }

  return {
    components: byKey(components),
    dataFlows: byKey(dataFlows),
    dataItems: byKey(dataItems),
    withoutIdentity: withoutIdentity.sort((a, b) => compareStrings(a.subject, b.subject) || compareStrings(a.id, b.id)),
    keySources,
  };
}

/** JSON with sorted object keys, so equal values always give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => compareStrings(a, b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * The model hash: `sha256:` + the SHA-256 of the canonical form without `withoutIdentity`.
 * Two scans with the same model hash say the same thing, so "nothing changed" is a hash compare.
 */
export function modelHash(scan: CanonicalScan): string {
  const { withoutIdentity: _ignored, keySources: _sources, ...model } = scan;
  return `sha256:${sha256(canonicalJson(model))}`;
}
