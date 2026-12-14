import fs from "fs";
import path from "path";
import YAML from "yaml";
import { z } from "zod";

import type { FactsFile } from "./kb-files";
import { fixtureRankingsSchema, validateRankings, type FixtureRankings } from "./ranking";
import { duplicateGroupTarget, SYSTEM_TARGET } from "./supplement";
import vocabulary from "./vocabulary.json";

const SLOTS = [...vocabulary.landableSlots, ...vocabulary.reviewSlots] as [string, ...string[]];

const targetSchema = z.union([
  z.object({ system: z.literal(true) }),
  z.object({ component: z.string() }),
  z.object({ flow: z.object({ source: z.string(), target: z.string() }) }),
  z.object({ duplicate_name: z.string() }),
]);

const answerSchema = z
  .object({
    id: z.string(),
    slot: z.enum(SLOTS),
    target: targetSchema,
    reply: z.string().min(1),
    expected: z.union([z.string(), z.array(z.string())]).optional(),
    unknown: z.boolean().optional(),
  })
  .refine((a) => a.unknown === true || a.expected !== undefined, { message: "an answer needs `expected` or `unknown: true`" });

const answerKeySchema = z.object({
  fixture: z.string(),
  project_name: z.string(),
  reviewer: z.string().email(),
  answers: z.array(answerSchema).min(1),
});

const expectedEdgeSchema = z.object({
  source: z.string(),
  target: z.string(),
  dataCategories: z.array(z.string()).nullable(),
  purpose: z.string().nullable(),
});

const expectedSchema = z.object({
  fixture: z.string(),
  edges: z.array(expectedEdgeSchema),
  gate_scan_provenance: z.boolean().default(false),
});

export type AnswerKeyEntry = z.infer<typeof answerSchema>;
export type ExpectedEdge = z.infer<typeof expectedEdgeSchema>;
export type ExpectedProjection = z.infer<typeof expectedSchema>;

export interface Fixture {
  name: string;
  dir: string;
  projectDir: string;
  answerKey: z.infer<typeof answerKeySchema>;
  expected: ExpectedProjection;
  /** goals.yaml: per-goal question levels; absent when the fixture ranks no goals. */
  rankings?: FixtureRankings;
}

export const FIXTURES_DIR = path.resolve(__dirname, "../../fixtures/interview-kb");

export function loadFixture(name: string, fixturesDir = FIXTURES_DIR): Fixture {
  const dir = path.join(fixturesDir, name);
  const read = (file: string) => YAML.parse(fs.readFileSync(path.join(dir, file), "utf8")) as unknown;
  const answerKey = answerKeySchema.parse(read("answer-key.yaml"));
  const rankings = fs.existsSync(path.join(dir, "goals.yaml")) ? fixtureRankingsSchema.parse(read("goals.yaml")) : undefined;
  if (rankings) validateRankings(rankings, answerKey.answers.map((a) => a.id));
  return {
    name,
    dir,
    projectDir: path.join(dir, "project"),
    answerKey,
    expected: expectedSchema.parse(read("expected.yaml")),
    rankings,
  };
}

/** An answer key entry bound to this scan's Fact ids. */
export interface ResolvedAnswer extends AnswerKeyEntry {
  /** The id `kb brief` and `kb land` use: a Fact id, dp:a0/system, or duplicate_name:<name>. */
  targetId: string;
}

export function slotKey(slot: string, target: string): string {
  return `${slot}@${target}`;
}

/** Binds identity-keyed targets to the Fact ids of this scan. Throws if the scan lacks one. */
export function resolveAnswerKey(entries: AnswerKeyEntry[], facts: FactsFile): Map<string, ResolvedAnswer> {
  const componentByKey = new Map(facts.components.filter((c) => c.identity).map((c) => [c.identity!.key, c.id]));
  const resolved = new Map<string, ResolvedAnswer>();
  for (const entry of entries) {
    const t = entry.target;
    let targetId: string | undefined;
    if ("system" in t) targetId = SYSTEM_TARGET;
    else if ("duplicate_name" in t) targetId = duplicateGroupTarget(t.duplicate_name.toLowerCase());
    else if ("component" in t) targetId = componentByKey.get(t.component);
    else {
      const source = componentByKey.get(t.flow.source);
      const target = componentByKey.get(t.flow.target);
      targetId = facts.dataFlows.find((f) => f.sourceComponentId === source && f.targetComponentId === target)?.id;
    }
    if (!targetId) throw new Error(`answer key entry ${entry.id}: no Fact in this scan matches ${JSON.stringify(t)}`);
    resolved.set(slotKey(entry.slot, targetId), { ...entry, targetId });
  }
  return resolved;
}
