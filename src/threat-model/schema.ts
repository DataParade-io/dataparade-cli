/**
 * The threat model file, schema v1 (DATAP-920): `.dataparade/threat-model.json`.
 *
 * A scan writes one threat per element and framework category. The rule status comes from the
 * scanner's rules. A person's own status lives in `personSetStatus`, which a scan carries
 * forward and never overwrites. See docs/cli/scan-output.md.
 */
import { z } from "zod";

import { factsFileSchema } from "../facts/schema";

export const THREAT_MODEL_SCHEMA_VERSION = 1 as const;

export const threatElementKindSchema = z.enum(["component", "dataFlow"]);

export const threatRuleStatusSchema = z.enum(["mitigated", "open", "unknown"]);

export const personSetThreatStatusValueSchema = z.enum(["mitigated", "open", "accepted", "not_applicable"]);

export const threatEvidenceSchema = z.object({
  control: z.string(),
  filePath: z.string(),
  line: z.number(),
});

export const personSetThreatStatusSchema = z.object({
  status: personSetThreatStatusValueSchema,
  by: z.string().optional(),
  at: z.string().optional(),
  note: z.string().optional(),
});

export const threatModelThreatSchema = z.object({
  id: z.string(),
  elementId: z.string(),
  elementKind: threatElementKindSchema,
  frameworkElementKind: z.string(),
  elementIdentityKey: z.string().optional(),
  framework: z.string(),
  category: z.string(),
  ruleStatus: threatRuleStatusSchema,
  ruleId: z.string(),
  statusRuleId: z.string().optional(),
  evidence: z.array(threatEvidenceSchema),
  personSetStatus: personSetThreatStatusSchema.optional(),
});

export const unmatchedPersonSetThreatStatusSchema = z.object({
  threatId: z.string(),
  elementId: z.string(),
  elementKind: threatElementKindSchema,
  elementIdentityKey: z.string().optional(),
  framework: z.string(),
  category: z.string(),
  personSetStatus: personSetThreatStatusSchema,
  lastMatchedScannedAt: z.string(),
});

export const threatFrameworkCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const threatFrameworkSchema = z.object({
  id: z.string(),
  rulesVersion: z.number(),
  categories: z.array(threatFrameworkCategorySchema),
});

export const threatModelFileSchema = z.object({
  schemaVersion: z.literal(THREAT_MODEL_SCHEMA_VERSION),
  scan: factsFileSchema.shape.scan,
  frameworks: z.array(threatFrameworkSchema),
  threats: z.array(threatModelThreatSchema),
  unmatchedPersonSetStatuses: z.array(unmatchedPersonSetThreatStatusSchema),
});

export type ThreatElementKind = z.infer<typeof threatElementKindSchema>;
export type ThreatRuleStatus = z.infer<typeof threatRuleStatusSchema>;
export type PersonSetThreatStatusValue = z.infer<typeof personSetThreatStatusValueSchema>;
export type EffectiveThreatStatus = ThreatRuleStatus | PersonSetThreatStatusValue;
export type ThreatEvidence = z.infer<typeof threatEvidenceSchema>;
export type PersonSetThreatStatus = z.infer<typeof personSetThreatStatusSchema>;
export type ThreatModelThreat = z.infer<typeof threatModelThreatSchema>;
export type UnmatchedPersonSetThreatStatus = z.infer<typeof unmatchedPersonSetThreatStatusSchema>;
export type ThreatFramework = z.infer<typeof threatFrameworkSchema>;
export type ThreatModelFile = z.infer<typeof threatModelFileSchema>;

export function threatIdForElementAndCategory(threat: { elementId: string; framework: string; category: string }): string {
  return `threat:${threat.elementId}:${threat.framework}:${threat.category}`;
}

export function effectiveThreatStatus(threat: Pick<ThreatModelThreat, "ruleStatus" | "personSetStatus">): EffectiveThreatStatus {
  return threat.personSetStatus?.status ?? threat.ruleStatus;
}
