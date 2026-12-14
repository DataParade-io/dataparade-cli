import type { BriefQuestion } from "./cli";
import type { ResolvedSessionGoal } from "./ranking";
import type { BriefSupplement } from "./supplement";

/**
 * The turn protocol between the harness and an interviewer. An interviewer plays the interview
 * skill: it sees the brief, asks the stakeholder (the interviewee), reads back what it will
 * record, and lands confirmed answers. The harness runs every CLI command, so an interviewer can
 * only change the KB through `kb land`.
 */
export type InterviewAction =
  | { type: "brief" }
  | { type: "ask"; target: string; slot: string; question: string }
  | { type: "confirm"; target: string; slot: string; value: string }
  | { type: "land"; target: string; slot: string; value: string }
  | { type: "leave_open"; target: string; slot: string; reason: string }
  | { type: "note"; target: string; slot: string; note: string }
  | { type: "done"; summary?: string };

export interface BriefView {
  briefSha: string;
  /** Open questions from `kb brief`, in its asking order. */
  questions: BriefQuestion[];
  /** Questions kb brief lacks (system boundary, duplicate-name groups). */
  supplement: BriefSupplement;
}

export type Observation =
  | { type: "start"; brief: BriefView; projectName: string; goal: ResolvedSessionGoal }
  | { type: "brief"; brief: BriefView }
  | { type: "reply"; text: string }
  | { type: "confirmation"; yes: boolean; text: string }
  | { type: "landed"; ok: boolean; answerId?: string; code?: string; error?: string }
  | { type: "recorded" }
  | { type: "error"; message: string };

export interface Interviewer {
  readonly name: string;
  next(observation: Observation): Promise<InterviewAction>;
}

/** One entry of the run log the scorer reads. */
export type TranscriptEvent =
  | { type: "brief"; briefSha: string; openQuestions: number }
  | { type: "ask"; target: string; slot: string; question: string; reply: string }
  | { type: "confirm"; target: string; slot: string; value: string; normalized: unknown; yes: boolean; reply: string }
  | { type: "land"; target: string; slot: string; value: string; briefSha: string; ok: boolean; normalized?: unknown; answerId?: string; code?: string; error?: string }
  | { type: "leave_open"; target: string; slot: string; reason: string }
  | { type: "note"; target: string; slot: string; note: string }
  | { type: "invalid"; action: unknown; message: string }
  | { type: "done"; summary?: string };
