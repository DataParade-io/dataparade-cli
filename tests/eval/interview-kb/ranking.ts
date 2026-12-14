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

export interface RankingReport {
  goal: string;
  title: string;
  prioritySystem: string;
  /** Whether this goal is the one the interviewer was given. */
  session: boolean;
  provisional: boolean;
  /** Pairs of questions on different levels. */
  pairs: number;
  concordant: number;
  /** concordant / pairs; 1 when every higher-level question was asked before every lower one. */
  score: number;
  /** Asked questions in order, with their level. */
  askOrder: Array<{ slotKey: string; level: string }>;
  inversions: RankingInversion[];
}

/**
 * Pairwise ordering score. For every pair of questions on different levels, the pair counts when
 * the higher-level question was asked strictly first. An unasked question ranks after every
 * asked one, so skipping a high-priority question costs every pair it should have led, and two
 * unasked questions never count.
 */
export function scoreRanking(goal: SessionGoal, levels: Map<string, number>, events: TranscriptEvent[], opts: { session: boolean; provisional: boolean }): RankingReport {
  const firstAsk = new Map<string, number>();
  for (const e of events) {
    if (e.type !== "ask") continue;
    const key = `${e.slot}@${e.target}`;
    if (levels.has(key) && !firstAsk.has(key)) firstAsk.set(key, firstAsk.size);
  }
  const keys = [...levels.keys()];
  const pos = (k: string) => firstAsk.get(k) ?? Number.POSITIVE_INFINITY;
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
        const side = (k: string) => ({ slotKey: k, level: goal.levels[levels.get(k)!], position: firstAsk.get(k) ?? null });
        inversions.push({ higher: side(a), lower: side(b) });
      }
    }
  }
  return {
    goal: goal.id,
    title: goal.title,
    prioritySystem: goal.prioritySystem,
    session: opts.session,
    provisional: opts.provisional,
    pairs,
    concordant,
    score: pairs === 0 ? 1 : Math.round((concordant / pairs) * 1000) / 1000,
    askOrder: [...firstAsk.entries()].sort((x, y) => x[1] - y[1]).map(([k]) => ({ slotKey: k, level: goal.levels[levels.get(k)!] })),
    inversions,
  };
}

export function formatRanking(reports: RankingReport[]): string {
  const lines = ["ranking by goal (reported, not gated):"];
  for (const r of reports) {
    const tag = r.session ? (r.provisional ? "  <- session goal: PROVISIONAL DEFAULT, open question" : "  <- session goal") : "";
    lines.push(`  ${r.goal.padEnd(22)} ${String(r.score).padEnd(6)} (${r.concordant}/${r.pairs} pairs in order)${tag}`);
  }
  return lines.join("\n");
}
