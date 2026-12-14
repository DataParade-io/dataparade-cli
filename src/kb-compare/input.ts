import { z } from "zod";

/**
 * The parts of a scan's `facts.json` that a comparison reads. The CLI owns the full schema
 * (`cli/src/facts/schema.ts`); this package declares only what it needs, so it does not depend
 * on the CLI. Unknown fields are ignored.
 */
export const identityInputSchema = z.object({
  kind: z.enum(["component", "dataFlow", "dataItem", "group"]),
  key: z.string(),
  parts: z.record(z.string(), z.string()),
  duplicateIndex: z.number().int().min(2).optional(),
});

/** Only the file paths are read (for rename matching, DATAP-866). */
const sourceLocationsInputSchema = z.array(z.object({ filePath: z.string() })).optional();

const componentInputSchema = z.object({
  id: z.string(),
  identity: identityInputSchema.optional(),
  sourceLocations: sourceLocationsInputSchema,
  name: z.string(),
  type: z.string(),
  subType: z.string(),
  confidence: z.number(),
});

const dataFlowInputSchema = z.object({
  id: z.string(),
  identity: identityInputSchema.optional(),
  sourceLocations: sourceLocationsInputSchema,
  sourceComponentId: z.string(),
  targetComponentId: z.string(),
  type: z.string(),
  targetScope: z.string().optional(),
  confidence: z.number(),
});

const groupInputSchema = z.object({
  id: z.string(),
  identity: identityInputSchema.optional(),
  label: z.string(),
  basis: z.string().optional(),
  handledBy: z.array(z.string()),
});

const dataItemInputSchema = z.object({
  id: z.string(),
  identity: identityInputSchema.optional(),
  name: z.string(),
  labels: z.array(z.string()),
  groups: z.array(groupInputSchema),
});

/** `facts.scan.stamps` (DATAP-876); see cli/src/facts/schema.ts. */
export const stampsInputSchema = z.object({
  scannerCommit: z.string(),
  cliVersion: z.string(),
  catalogHash: z.string(),
  configHash: z.string(),
  aiInference: z.boolean(),
  structureGraph: z.boolean(),
  commitSha: z.string().nullable(),
  dirty: z.boolean().nullable(),
  rootCommitSha: z.string().nullable(),
  scanRoot: z.string().nullable(),
});

export const factsInputSchema = z.object({
  schemaVersion: z.literal(1),
  scan: z.object({ stamps: stampsInputSchema.optional() }).optional(),
  components: z.array(componentInputSchema),
  dataFlows: z.array(dataFlowInputSchema),
  dataItems: z.array(dataItemInputSchema),
});

export type IdentityInput = z.infer<typeof identityInputSchema>;
export type FactsInput = z.infer<typeof factsInputSchema>;
export type StampsInput = z.infer<typeof stampsInputSchema>;

/** Parses a `facts.json` value. Throws a ZodError that names the bad field. */
export function parseFacts(value: unknown): FactsInput {
  return factsInputSchema.parse(value);
}
