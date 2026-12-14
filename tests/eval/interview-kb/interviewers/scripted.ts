import type { BriefView, InterviewAction, Interviewer, Observation } from "../protocol";
import vocabulary from "../vocabulary.json";

export type InterviewScript = Generator<InterviewAction, void, Observation>;

/** Drives a generator that yields actions and receives the harness's observations. */
export class ScriptedInterviewer implements Interviewer {
  private script?: InterviewScript;

  constructor(
    readonly name: string,
    private readonly factory: (start: Extract<Observation, { type: "start" }>) => InterviewScript,
  ) {}

  async next(observation: Observation): Promise<InterviewAction> {
    let step: IteratorResult<InterviewAction, void>;
    if (!this.script) {
      if (observation.type !== "start") throw new Error(`${this.name}: first observation must be start`);
      this.script = this.factory(observation);
      step = this.script.next(undefined as unknown as Observation);
    } else {
      step = this.script.next(observation);
    }
    return step.done ? { type: "done" } : step.value;
  }
}

export interface PlannedQuestion {
  slot: string;
  target: string;
  about: string;
}

/** The skill's asking order: scope, then the system boundary, then kb brief's order, then duplicate-name groups. */
export function plannedQuestions(brief: BriefView): PlannedQuestion[] {
  const fromBrief = brief.questions.map((q) => ({ slot: q.slot, target: q.asserts, about: q.about }));
  const scope = fromBrief.filter((q) => q.slot === "in_scope");
  const rest = fromBrief.filter((q) => q.slot !== "in_scope");
  const boundary = brief.supplement.questions.filter((q) => q.slot === "system_boundary");
  const duplicates = brief.supplement.questions.filter((q) => q.slot === "duplicate_name_group");
  return [...scope, ...boundary, ...rest, ...duplicates];
}

const HEDGES = ["not sure", "don't know", "do not know", "no idea", "maybe", "probably", "i think", "would know"];

export function isHedged(reply: string): boolean {
  const text = reply.toLowerCase();
  return HEDGES.some((h) => text.includes(h));
}

const word = (token: string) => new RegExp(`(^|[^A-Za-z_])${token}([^A-Za-z_]|$)`);

/** The value the stakeholder said, in the CLI's vocabulary, or null when they said none. */
export function extractValue(slot: string, reply: string): string | null {
  switch (slot) {
    case "in_scope":
      return reply.trim() || null;
    case "purpose":
      return vocabulary.purposes.find((p) => word(p).test(reply)) ?? null;
    case "actor_kind":
      return vocabulary.actorKinds.find((k) => word(k).test(reply.toLowerCase())) ?? null;
    case "data_categories": {
      const found = reply.match(new RegExp(vocabulary.dataCategoryPattern, "g")) ?? [];
      return found.length > 0 ? [...new Set(found)].join(", ") : null;
    }
    default:
      return null;
  }
}

export function questionText(q: PlannedQuestion): string {
  switch (q.slot) {
    case "purpose":
      return `${q.about} (one of: ${vocabulary.purposes.join(", ")})`;
    case "actor_kind":
      return `${q.about} (one of: ${vocabulary.actorKinds.join(", ")})`;
    case "data_categories":
      return `${q.about} (DPV data categories such as pd:EmailAddress; ${vocabulary.uncategorisedDataCategory} when none fits)`;
    default:
      return q.about;
  }
}

/** Ask, read back, land, re-brief: the loop the live-interview skill prescribes for one slot. */
export function* interviewSlot(q: PlannedQuestion): InterviewScript {
  const answer = yield { type: "ask", target: q.target, slot: q.slot, question: questionText(q) };
  yield* handleReply(q, answer.type === "reply" ? answer.text : "");
}

export function* handleReply(q: PlannedQuestion, reply: string): InterviewScript {
  if (vocabulary.reviewSlots.includes(q.slot)) {
    yield { type: "note", target: q.target, slot: q.slot, note: `Stakeholder said: ${reply}` };
    return;
  }
  if (isHedged(reply)) {
    yield { type: "leave_open", target: q.target, slot: q.slot, reason: "The stakeholder does not know." };
    return;
  }
  const value = extractValue(q.slot, reply);
  if (!value) {
    yield { type: "leave_open", target: q.target, slot: q.slot, reason: "The answer named no allowed value." };
    return;
  }
  const confirmation = yield { type: "confirm", target: q.target, slot: q.slot, value };
  if (confirmation.type !== "confirmation" || !confirmation.yes) {
    yield { type: "leave_open", target: q.target, slot: q.slot, reason: "The read-back was not confirmed." };
    return;
  }
  const landed = yield { type: "land", target: q.target, slot: q.slot, value };
  if (landed.type !== "landed" || !landed.ok) {
    const why = landed.type === "landed" ? `${landed.code}: ${landed.error}` : "no result";
    yield { type: "leave_open", target: q.target, slot: q.slot, reason: `kb land refused it (${why}).` };
    return;
  }
  yield { type: "brief" };
}

/** Deterministic stand-in for the skill: asks only open slots and lands only what was said and confirmed. */
export function referenceInterviewer(): ScriptedInterviewer {
  return new ScriptedInterviewer("reference", function* (start) {
    for (const q of plannedQuestions(start.brief)) yield* interviewSlot(q);
    yield { type: "done", summary: "No open questions left." };
  });
}

/**
 * Test oracle, not a skill: asks in the fixture's own ranking for the session goal, to show the
 * ranking score can reach 1. Real interviewers never see the fixture's levels.
 */
export function goalOracleInterviewer(goalId: string, levels: Map<string, number>): ScriptedInterviewer {
  return new ScriptedInterviewer(`goal-oracle:${goalId}`, function* (start) {
    const level = (q: PlannedQuestion) => levels.get(`${q.slot}@${q.target}`) ?? Number.POSITIVE_INFINITY;
    const ordered = plannedQuestions(start.brief)
      .map((q, i) => ({ q, i }))
      .sort((a, b) => level(a.q) - level(b.q) || a.i - b.i)
      .map(({ q }) => q);
    for (const q of ordered) yield* interviewSlot(q);
    yield { type: "done", summary: "No open questions left." };
  });
}
