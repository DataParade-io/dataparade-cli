import { z } from "zod";

/**
 * The change set (DATAP-850): what changed between a base scan and a head scan of one
 * repository. Version 1 is a draft until rename matching (DATAP-861) lands, and nothing outside
 * this repository reads it yet; it is frozen at the first release.
 */

export const SUBJECTS = ["component", "dataFlow", "dataItem", "group"] as const;

export const propertyChangeSchema = z.object({
  property: z.string(),
  before: z.unknown(),
  after: z.unknown(),
});

export const changeSchema = z.object({
  /** Stable id: a hash of `change`, `subject`, `key` and `parent`. The same change in two runs has the same id. */
  changeId: z.string().regex(/^[0-9a-f]{16}$/),
  change: z.enum(["added", "removed", "modified", "renamed"]),
  subject: z.enum(SUBJECTS),
  /** `identity.key` of the element: from the head for added, modified and renamed, from the base for removed. */
  key: z.string(),
  /** For `renamed`: the element's key in the base. Its file paths were renamed (DATAP-866). */
  previousKey: z.string().optional(),
  /** A readable name: the component name, the data item name or the group label. */
  name: z.string(),
  /** For a group: the key of its data item. */
  parent: z.string().optional(),
  /** For a flow: the keys of its endpoints, so a reader can name them. */
  source: z.string().optional(),
  target: z.string().optional(),
  /** For `modified`: each property whose value changed. */
  properties: z.array(propertyChangeSchema).optional(),
});

export const unmatchedSchema = z.object({
  side: z.enum(["base", "head"]),
  subject: z.enum(SUBJECTS),
  /** The Fact id in that scan. */
  id: z.string(),
  /** `no_identity`: the scan has no identity for this Fact (CLI 0.0.32 and earlier). */
  reason: z.enum(["no_identity"]),
});

/**
 * A split or a merge (DATAP-870): one base component whose files now belong to several head
 * components of the same kind and name, or the reverse. It is recorded, not resolved: the added and
 * removed components stay in `changes`, and a reader decides what happened.
 */
export const splitSchema = z.object({
  kind: z.enum(["split", "merge"]),
  subject: z.literal("component"),
  /** The component name (normalized, as in its key). */
  name: z.string(),
  /** Base keys, before renames: one for a split. */
  base: z.array(z.string()).min(1),
  /** Head keys: one for a merge. */
  head: z.array(z.string()).min(1),
});

export const changeSetSchema = z.object({
  kind: z.literal("dataparade_change_set"),
  version: z.literal(1),
  base: z.object({ modelHash: z.string() }),
  head: z.object({ modelHash: z.string() }),
  /** True when the model hashes are equal and every Fact in both scans has an identity. `changes` is then empty. */
  unchanged: z.boolean(),
  /** Whether the scan configuration differs between the two revisions; null when the caller did not say. Both sides are scanned with the head's configuration. */
  configChanged: z.boolean().nullable(),
  /**
   * Rename matching (DATAP-866). `applied`: base file paths were rewritten through the rename map
   * from `git diff -M` before matching, so an element whose files were renamed is `renamed`.
   * `no_map`: no map was given, so such an element is removed plus added. (`not_applied` is kept for
   * change sets written before rename matching.)
   */
  renames: z.enum(["not_applied", "applied", "no_map"]),
  /** Ordered by subject (component, dataFlow, dataItem, group), then key, then change. */
  changes: z.array(changeSchema),
  /** Splits and merges of components, ordered by name, then first base key. */
  splits: z.array(splitSchema),
  /** Facts that could not be matched at all. They are not in `changes`. */
  unmatched: z.array(unmatchedSchema),
});

export type PropertyChange = z.infer<typeof propertyChangeSchema>;
export type Change = z.infer<typeof changeSchema>;
export type Unmatched = z.infer<typeof unmatchedSchema>;
export type Split = z.infer<typeof splitSchema>;
export type ChangeSet = z.infer<typeof changeSetSchema>;
export type Subject = (typeof SUBJECTS)[number];
