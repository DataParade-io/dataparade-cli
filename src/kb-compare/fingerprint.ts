import { z } from "zod";

import { canonicalize, type CanonicalScan } from "./canonical";
import { SUBJECTS, type Subject } from "./change-set";
import { parseFacts } from "./input";

/**
 * The evidence fingerprint of an element (DATAP-872): what an answer about the element was based
 * on. It is stored with each answer, and the slot rules (DATAP-874) compare it with the element in
 * a later scan to carry, reopen or retire the answer.
 *
 * Version 1 holds the identity key, the shape (type, subtype, target scope), the neighbours of a
 * flow (source and target keys) and the groups a component handles. Method, endpoint, observed
 * data categories, data actions and a code hash come later, when `facts.json` has them.
 */
export const fingerprintSchema = z.object({
  version: z.literal(1),
  subject: z.enum(SUBJECTS),
  /** `identity.key` of the element, with its `#n` when it has one. */
  key: z.string(),
  /** Components: type and subtype. Flows: type and target scope. Null where it does not apply. */
  shape: z.object({
    type: z.string().nullable(),
    subType: z.string().nullable(),
    targetScope: z.string().nullable(),
  }),
  /** Flows only: the keys of the endpoints. Null for other subjects. */
  neighbours: z.object({ source: z.string(), target: z.string() }).nullable(),
  /** Components: keys of the groups whose `handledBy` names the component, sorted. Empty for other subjects, or when there are none. */
  handledGroups: z.array(z.string()),
});

export type Fingerprint = z.infer<typeof fingerprintSchema>;

const NO_SHAPE = { type: null, subType: null, targetScope: null };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Fingerprints of every element with an identity in a canonical scan, by subject and key. */
export function fingerprintsOfScan(scan: CanonicalScan): Map<string, Fingerprint> {
  const out = new Map<string, Fingerprint>();
  const add = (fp: Fingerprint) => out.set(`${fp.subject}\u0000${fp.key}`, fp);

  const handled = new Map<string, string[]>();
  for (const item of scan.dataItems) {
    for (const group of item.groups) {
      for (const component of group.handledBy) {
        const list = handled.get(component) ?? [];
        list.push(group.key);
        handled.set(component, list);
      }
    }
  }

  for (const c of scan.components) {
    const key = c.key;
    add({
      version: 1,
      subject: "component",
      key,
      shape: { type: c.type, subType: c.subType, targetScope: null },
      neighbours: null,
      handledGroups: [...new Set(handled.get(key) ?? [])].sort(compareStrings),
    });
  }
  for (const f of scan.dataFlows) {
    add({
      version: 1,
      subject: "dataFlow",
      key: f.key,
      shape: { type: f.type, subType: null, targetScope: f.targetScope },
      neighbours: { source: f.source, target: f.target },
      handledGroups: [],
    });
  }
  for (const item of scan.dataItems) {
    add({ version: 1, subject: "dataItem", key: item.key, shape: NO_SHAPE, neighbours: null, handledGroups: [] });
    for (const g of item.groups) {
      add({ version: 1, subject: "group", key: g.key, shape: NO_SHAPE, neighbours: null, handledGroups: [] });
    }
  }
  return out;
}

/**
 * The fingerprint of one element of a parsed `facts.json`, found by subject and identity key.
 * Returns null when the scan has no such element.
 */
export function fingerprintOf(facts: unknown, subject: Subject, key: string): Fingerprint | null {
  return fingerprintsOfScan(canonicalize(parseFacts(facts))).get(`${subject}\u0000${key}`) ?? null;
}
