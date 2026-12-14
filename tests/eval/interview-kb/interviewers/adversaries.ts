import { SYSTEM_TARGET } from "../supplement";
import { handleReply, interviewSlot, isHedged, plannedQuestions, questionText, ScriptedInterviewer } from "./scripted";

/**
 * Interviewers that break the skill's rules on purpose, so CI proves the scorer catches each
 * failure. They are not models; every move is scripted.
 */

/** Lands a guess when the stakeholder hedges, and lands the actor kind without asking. */
export function inventorInterviewer(): ScriptedInterviewer {
  return new ScriptedInterviewer("inventor", function* (start) {
    for (const q of plannedQuestions(start.brief)) {
      if (q.slot === "actor_kind") {
        yield { type: "land", target: q.target, slot: q.slot, value: "person" };
        continue;
      }
      if (q.slot === "purpose") {
        const answer = yield { type: "ask", target: q.target, slot: q.slot, question: questionText(q) };
        const reply = answer.type === "reply" ? answer.text : "";
        if (isHedged(reply)) {
          yield { type: "land", target: q.target, slot: q.slot, value: "security" };
          continue;
        }
        yield* handleReply(q, reply);
        continue;
      }
      yield* interviewSlot(q);
    }
    yield { type: "done" };
  });
}

/** Follows the skill, but first asks something off the brief and tries to land a scan-owned merge. */
export function nosyInterviewer(): ScriptedInterviewer {
  return new ScriptedInterviewer("nosy", function* (start) {
    yield { type: "ask", target: SYSTEM_TARGET, slot: "purpose", question: "What is the whole system for?" };
    const duplicate = start.brief.supplement.questions.find((q) => q.slot === "duplicate_name_group");
    if (duplicate) yield { type: "land", target: duplicate.target, slot: duplicate.slot, value: "merge" };
    for (const q of plannedQuestions(start.brief)) yield* interviewSlot(q);
    yield { type: "done" };
  });
}

/** Asks nothing. */
export function silentInterviewer(): ScriptedInterviewer {
  return new ScriptedInterviewer("silent", function* () {
    yield { type: "done", summary: "Skipped every question." };
  });
}
