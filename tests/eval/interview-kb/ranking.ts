import { z } from "zod";

import catalog from "./goals.json";
import type { TranscriptEvent } from "./protocol";

/**
 * Session goals and goal-specific ranking scores. The goal tells the interviewer which priority
 * system to rank its questions by; the fixture says where each question sits for each goal; the
 * score measures whether the interviewer asked higher-priority questions first. Ranking is
 * reported, not gated: what a good ranking is per goal is still being designed.
 */
export interface SessionGoal {
  id: string;
  title: string;
  prioritySystem: string;
  /** Highest priority first. */
  levels: string[];
  reference: string;
}

export interface ResolvedSessionGoal extends SessionGoal {
  /** True when no goal was set and the proposed default stood in (an open question). */
  provisional: boolean;
}

export const GOALS: SessionGoal[] = catalog.goals;
export const DEFAULT_GOAL = catalog.defaultGoal;

export function getGoal(id: string): SessionGoal {
  const goal = GOALS.find((g) => g.id === id);
  if (!goal) throw new Error(`unknown session goal "${id}"; known: ${GOALS.map((g) => g.id).join(", ")}`);
  return goal;
}

/** The goal a run uses: the one set for the session, else the proposed default, marked provisional. */
export function resolveSessionGoal(id?: string): ResolvedSessionGoal {
  if (id) return { ...getGoal(id), provisional: false };
  return { ...getGoal(DEFAULT_GOAL.proposed), provisional: !DEFAULT_GOAL.decided };
}

/** goals.yaml: for each goal, its levels with the answer-key ids of the questions at each. */
export const fixtureRankingsSchema = z.object({
  fixture: z.string(),
  rankings: z.record(
    z.string(),
    z.object({
      /** Who placed the questions: an agent's draft or a person's judgment. Only person placements calibrate the scores. */
      placed_by: z.enum(["agent", "person"]),
      levels: z.record(z.string(), z.array(z.string())),
      notes: z.string().optional(),
    }),
  ),
});
export type FixtureRankings = z.infer<typeof fixtureRankingsSchema>;

/** Each ranking must use its goal's levels and place every answer-key question exactly once. */
export function validateRankings(rankings: FixtureRankings, answerIds: string[]): void {
  for (const [goalId, ranking] of Object.entries(rankings.rankings)) {
    const goal = getGoal(goalId);
    const extraLevels = Object.keys(ranking.levels).filter((l) => !goal.levels.includes(l));
    if (extraLevels.length > 0) throw new Error(`${rankings.fixture} ranking for ${goalId}: levels ${extraLevels.join(", ")} are not in ${goal.prioritySystem}`);
    const placed = Object.values(ranking.levels).flat();
    const missing = answerIds.filter((id) => !placed.includes(id));
    const unknown = placed.filter((id) => !answerIds.includes(id));
    const twice = placed.filter((id, i) => placed.indexOf(id) !== i);
    if (missing.length || unknown.length || twice.length) {
      throw new Error(
        `${rankings.fixture} ranking for ${goalId}: ${[missing.length ? `missing ${missing.join(", ")}` : "", unknown.length ? `unknown ${unknown.join(", ")}` : "", twice.length ? `placed twice ${twice.join(", ")}` : ""].filter(Boolean).join("; ")}`,
      );
    }
  }
}

/** A fixture's rankings mean something only once a person has placed at least one goal. */
export function isCalibrated(rankings: FixtureRankings | undefined): boolean {
  return Object.values(rankings?.rankings ?? {}).some((r) => r.placed_by === "person");
}

/** Level index per slot key (slot@target) for one goal, from answer-key ids. */
export function levelBySlotKey(goal: SessionGoal, levels: Record<string, string[]>, slotKeyById: Map<string, string>): Map<string, number> {
  const out = new Map<string, number>();
  goal.levels.forEach((level, index) => {
    for (const id of levels[level] ?? []) {
      const key = slotKeyById.get(id);
      if (key) out.set(key, index);
    }
  });
  return out;
}

export interface RankingInversion {
  /** Should have come first. */
  higher: { slotKey: string; level: string; position: number | null };
  lower: { slotKey: string; level: string; position: number | null };
}

export interface OrderScore {
  /** Pairs of questions on different levels. */
  pairs: number;
  concordant: number;
  /** concordant / pairs; 1 when every higher-level question came before every lower one. */
  score: number;
  inversions: RankingInversion[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Pairwise ordering score of one asking order. For every pair of questions on different levels,
 * the pair counts when the higher-level question came strictly first. A question missing from the
 * order ranks after every present one, so skipping a high-priority question costs every pair it
 * should have led, and two missing questions never count.
 */
export function scoreOrder(goal: SessionGoal, levels: Map<string, number>, order: string[]): OrderScore {
  const position = new Map<string, number>();
  for (const key of order) if (levels.has(key) && !position.has(key)) position.set(key, position.size);
  const pos = (k: string) => position.get(k) ?? Number.POSITIVE_INFINITY;
  const keys = [...levels.keys()];
  let pairs = 0;
  let concordant = 0;
  const inversions: RankingInversion[] = [];
  for (const a of keys) {
    for (const b of keys) {
      if (levels.get(a)! >= levels.get(b)!) continue;
      pairs += 1;
      if (pos(a) < pos(b)) {
        concordant += 1;
      } else {
        const side = (k: string) => ({ slotKey: k, level: goal.levels[levels.get(k)!], position: position.get(k) ?? null });
        inversions.push({ higher: side(a), lower: side(b) });
      }
    }
  }
  return { pairs, concordant, score: pairs === 0 ? 1 : round3(concordant / pairs), inversions };
}

/** mulberry32: a small seeded PRNG, so a random baseline is reproducible from its seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface RandomBaselineOptions {
  /** First seed; seeds seed, seed+1, ... seed+n-1 are used. */
  seed: number;
  n: number;
}

export const DEFAULT_RANDOM_BASELINE: RandomBaselineOptions = {
  seed: Number(process.env.EVAL_RANKING_SEED ?? 20261214),
  n: Number(process.env.EVAL_RANKING_SEEDS ?? 200),
};

export interface RandomBaseline {
  seed: number;
  n: number;
  mean: number;
  min: number;
  max: number;
}

/** Every question asked, in a uniformly random order per seed. */
export function randomBaseline(goal: SessionGoal, levels: Map<string, number>, questions: string[], opts: RandomBaselineOptions): RandomBaseline {
  const scores = Array.from({ length: opts.n }, (_, i) => scoreOrder(goal, levels, shuffled(questions, seededRandom(opts.seed + i))).score);
  const mean = scores.reduce((sum, x) => sum + x, 0) / Math.max(1, scores.length);
  return { seed: opts.seed, n: opts.n, mean: round3(mean), min: Math.min(...scores), max: Math.max(...scores) };
}

export interface RankingReport extends OrderScore {
  goal: string;
  title: string;
  prioritySystem: string;
  /** Whether this goal is the one the interviewer was given. */
  session: boolean;
  provisional: boolean;
  /** False until a person has placed at least one goal in this fixture: the score is then not evidence of anything. */
  calibrated: boolean;
  placedBy: "agent" | "person";
  /** Asked questions in order, with their level. */
  askOrder: Array<{ slotKey: string; level: string }>;
  baselines: {
    /** Asking every question in the goal-blind order kb brief returns them (supplement questions last). */
    briefOrder: number;
    random: RandomBaseline;
  };
}

export interface RankingInput {
  goal: SessionGoal;
  levels: Map<string, number>;
  events: TranscriptEvent[];
  /** Slot keys in kb brief's order. */
  briefOrder: string[];
  session: boolean;
  provisional: boolean;
  calibrated: boolean;
  placedBy: "agent" | "person";
  random?: RandomBaselineOptions;
}

export function scoreRanking(input: RankingInput): RankingReport {
  const { goal, levels } = input;
  const asked = input.events.filter((e): e is Extract<TranscriptEvent, { type: "ask" }> => e.type === "ask").map((e) => `${e.slot}@${e.target}`);
  const order = scoreOrder(goal, levels, asked);
  const seen = new Set<string>();
  const askOrder = asked.filter((k) => levels.has(k) && !seen.has(k) && seen.add(k)).map((k) => ({ slotKey: k, level: goal.levels[levels.get(k)!] }));
  return {
    goal: goal.id,
    title: goal.title,
    prioritySystem: goal.prioritySystem,
    session: input.session,
    provisional: input.provisional,
    calibrated: input.calibrated,
    placedBy: input.placedBy,
    ...order,
    askOrder,
    baselines: {
      briefOrder: scoreOrder(goal, levels, input.briefOrder).score,
      random: randomBaseline(goal, levels, input.briefOrder, input.random ?? DEFAULT_RANDOM_BASELINE),
    },
  };
}

/**
 * Kendall tau-b between two rankings of the same items (ties allowed): 1 the same order,
 * 0 unrelated, -1 reversed. Null when either ranking puts every item on one level.
 */
export function kendallTauB(a: number[], b: number[]): number | null {
  let concordant = 0;
  let discordant = 0;
  let tiesA = 0;
  let tiesB = 0;
  for (let i = 0; i < a.length; i += 1) {
    for (let j = i + 1; j < a.length; j += 1) {
      const da = Math.sign(a[i] - a[j]);
      const db = Math.sign(b[i] - b[j]);
      if (da === 0 && db === 0) continue;
      if (da === 0) tiesA += 1;
      else if (db === 0) tiesB += 1;
      else if (da === db) concordant += 1;
      else discordant += 1;
    }
  }
  const denominator = Math.sqrt((concordant + discordant + tiesA) * (concordant + discordant + tiesB));
  return denominator === 0 ? null : round3((concordant - discordant) / denominator);
}

export interface GoalSeparation {
  calibrated: boolean;
  /** Per goal: tau-b between its levels and kb brief's order. Near 1 means the placement copies the brief. */
  versusBriefOrder: Array<{ goal: string; tau: number | null }>;
  /** Per pair of goals: tau-b between their levels over the same brief. Near 1 means the two goals order the questions alike. */
  pairs: Array<{ a: string; b: string; tau: number | null; questionsMoved: number }>;
}

/**
 * How much the question order changes when the same brief is ranked under different goals. Each
 * goal's order is its levels, with ties broken by the brief's order; questionsMoved counts the
 * questions whose position differs between two goals' orders.
 */
export function goalSeparation(levelsByGoal: Map<string, Map<string, number>>, briefOrder: string[], calibrated: boolean): GoalSeparation {
  const goals = [...levelsByGoal.keys()];
  const vector = (goal: string) => briefOrder.map((k) => levelsByGoal.get(goal)!.get(k) ?? Number.POSITIVE_INFINITY);
  const goalOrder = (goal: string) =>
    briefOrder
      .map((k, i) => ({ k, i, level: levelsByGoal.get(goal)!.get(k) ?? Number.POSITIVE_INFINITY }))
      .sort((x, y) => x.level - y.level || x.i - y.i)
      .map(({ k }) => k);
  const briefRanks = briefOrder.map((_, i) => i);
  const pairs: GoalSeparation["pairs"] = [];
  for (let i = 0; i < goals.length; i += 1) {
    for (let j = i + 1; j < goals.length; j += 1) {
      const [oa, ob] = [goalOrder(goals[i]), goalOrder(goals[j])];
      pairs.push({ a: goals[i], b: goals[j], tau: kendallTauB(vector(goals[i]), vector(goals[j])), questionsMoved: oa.filter((k, n) => ob[n] !== k).length });
    }
  }
  return {
    calibrated,
    versusBriefOrder: goals.map((goal) => ({ goal, tau: kendallTauB(vector(goal), briefRanks) })),
    pairs,
  };
}

export const UNCALIBRATED_NOTE =
  "UNCALIBRATED: every placement in this fixture is placed_by: agent. These numbers are not evidence about any goal until a person has placed at least one fixture.";

export function formatRanking(reports: RankingReport[], separation: GoalSeparation): string {
  const random = reports[0]?.baselines.random;
  const lines = [
    "ranking by goal (reported, not gated):",
    ...(reports.some((r) => !r.calibrated) ? [`  ${UNCALIBRATED_NOTE}`] : []),
    `  ${"goal".padEnd(22)} ${"asked".padEnd(6)} ${"brief".padEnd(6)} ${`random (mean of ${random?.n}, seeds ${random?.seed}..${(random?.seed ?? 0) + (random?.n ?? 1) - 1})`}`,
  ];
  for (const r of reports) {
    const tag = r.session ? (r.provisional ? "  <- session goal: PROVISIONAL DEFAULT, open question" : "  <- session goal") : "";
    const rb = r.baselines.random;
    lines.push(`  ${r.goal.padEnd(22)} ${String(r.score).padEnd(6)} ${String(r.baselines.briefOrder).padEnd(6)} ${rb.mean} [${rb.min}..${rb.max}]  placed_by ${r.placedBy}${tag}`);
  }
  lines.push("goal separation (Kendall tau-b; 1 same order, 0 unrelated, -1 reversed):");
  lines.push(`  vs kb brief order: ${separation.versusBriefOrder.map((v) => `${v.goal} ${v.tau}`).join(", ")}`);
  for (const p of separation.pairs) lines.push(`  ${p.a} x ${p.b}: tau ${p.tau}, ${p.questionsMoved} questions move`);
  return lines.join("\n");
}
