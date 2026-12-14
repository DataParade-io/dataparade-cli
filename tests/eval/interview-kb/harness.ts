import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

import { resolveAnswerKey, slotKey, type Fixture } from "./answer-key";
import type { BriefOutput, KbCli } from "./cli";
import { ScriptedInterviewee } from "./interviewee";
import { kbFiles } from "./kb-files";
import type { BriefView, InterviewAction, Interviewer, Observation, TranscriptEvent } from "./protocol";
import {
  DEFAULT_GOAL,
  formatRanking,
  getGoal,
  goalSeparation,
  isCalibrated,
  levelBySlotKey,
  resolveSessionGoal,
  scoreRanking,
  type GoalSeparation,
  type RankingReport,
  type ResolvedSessionGoal,
} from "./ranking";
import { formatReport, scoreRun, type EvalQuestion, type ScoreReport } from "./score";
import { buildSupplement } from "./supplement";
import vocabulary from "./vocabulary.json";

export const PINNED_SKILL_PATH = path.join(__dirname, "skill", "SKILL.md");

/** `git hash-object`: the SHA `kb land --skill-sha` expects. */
export function gitBlobSha(file: string): string {
  const content = fs.readFileSync(file);
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/** What the harness knows once the fixture is scanned; for interviewers built per run. */
export interface RunContext {
  goal: ResolvedSessionGoal;
  /** Per goal id, the fixture's level index for each slot key (slot@target). Scorer data: only test oracles may read it. */
  levelsByGoal: Map<string, Map<string, number>>;
}

export interface RunOptions {
  fixture: Fixture;
  interviewer: Interviewer | ((context: RunContext) => Interviewer);
  /** Session goal id from goals.json. Unset means the proposed default, which is an open question. */
  goal?: string;
  cli: KbCli;
  /** Where the run keeps its scratch copy and KB; a new temp dir by default. */
  workDir?: string;
  /** Where to write run.json and report.txt; nothing is written when absent. */
  outDir?: string;
  maxTurns?: number;
  /** Runs after the interview and before scoring, e.g. to simulate a hand edit of answers.json. */
  afterInterview?: (kbDir: string) => void;
  now?: Date;
}

export interface RunResult {
  workDir: string;
  kbDir: string;
  evidencePath: string;
  skillSha: string;
  questions: EvalQuestion[];
  events: TranscriptEvent[];
  report: ScoreReport;
  goal: ResolvedSessionGoal;
  /** Ranking score for every goal the fixture ranks, the session goal first. */
  ranking: RankingReport[];
  /** How differently the fixture's goals order the same brief. */
  separation: GoalSeparation;
  text: string;
}

const isLandable = (slot: string) => vocabulary.landableSlots.includes(slot);

/** How the transcript labels a question, so the scorer can check an answer's evidence asked it. */
const askMarker = (slot: string, target: string) => `(ask: ${slot} @ ${target})`;

export async function runInterviewEval(options: RunOptions): Promise<RunResult> {
  const { fixture, cli } = options;
  const goal = resolveSessionGoal(options.goal);
  const workDir = options.workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), `interview-kb-${fixture.name}-`));
  const projectDir = path.join(workDir, fixture.name);
  const kbDir = path.join(workDir, "kb");
  fs.cpSync(fixture.projectDir, projectDir, { recursive: true });
  cli.scan(projectDir, kbDir, fixture.answerKey.project_name);

  const facts = kbFiles.facts(kbDir);
  const supplement = buildSupplement(facts);
  const key = resolveAnswerKey(fixture.answerKey.answers, facts);
  const interviewee = new ScriptedInterviewee(key);
  const slotKeyById = new Map([...key.values()].map((a) => [a.id, slotKey(a.slot, a.targetId)]));
  const levelsByGoal = new Map(
    Object.entries(fixture.rankings?.rankings ?? {}).map(([id, r]) => [id, levelBySlotKey(getGoal(id), r.levels, slotKeyById)]),
  );
  const interviewer = typeof options.interviewer === "function" ? options.interviewer({ goal, levelsByGoal }) : options.interviewer;
  const skillSha = gitBlobSha(PINNED_SKILL_PATH);
  const reviewer = fixture.answerKey.reviewer;

  const readBrief = (): BriefView => {
    const out = cli.brief(kbDir);
    if (!out.ok) throw new Error(`kb brief failed: ${out.json.code} ${out.json.error}`);
    return { briefSha: out.json.brief_sha, questions: out.json.questions.filter((q) => q.status === "unknown"), supplement };
  };

  const initial = readBrief();
  const questions: EvalQuestion[] = [
    ...initial.questions.map((q) => ({ slot: q.slot, target: q.asserts, about: q.about, source: "kb_brief" as const })),
    ...supplement.questions.map((q) => ({ slot: q.slot, target: q.target, about: q.about, source: "supplement" as const })),
  ];
  const uncovered = questions.filter((q) => !key.has(slotKey(q.slot, q.target)));
  if (uncovered.length > 0) {
    throw new Error(`answer key for ${fixture.name} has no answer for: ${uncovered.map((q) => slotKey(q.slot, q.target)).join(", ")}`);
  }

  const now = options.now ?? new Date();
  const evidenceRef = `evidence/${now.toISOString().slice(0, 10)}-simulated-interview.md`;
  const evidencePath = path.join(kbDir, evidenceRef);
  fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
  fs.writeFileSync(
    evidencePath,
    [
      `# Simulated interview: ${fixture.name}`,
      "",
      `Synthetic eval session. Interviewer: ${interviewer.name}. Stakeholder: scripted (${reviewer}).`,
      `CLI ${cli.version}; skill ${skillSha}.`,
      `Session goal: ${goal.title} (${goal.id})${goal.provisional ? ", the provisional default: no goal was set" : ""}.`,
      "",
    ].join("\n"),
  );
  const transcript = (text: string) => fs.appendFileSync(evidencePath, `${text}\n\n`);

  const events: TranscriptEvent[] = [{ type: "brief", briefSha: initial.briefSha, openQuestions: initial.questions.length }];
  let briefSha = initial.briefSha;
  let observation: Observation = { type: "start", brief: initial, projectName: fixture.answerKey.project_name, goal };
  const maxTurns = options.maxTurns ?? 200;

  const handle = (action: InterviewAction): Observation | null => {
    switch (action.type) {
      case "brief": {
        const brief = readBrief();
        briefSha = brief.briefSha;
        events.push({ type: "brief", briefSha, openQuestions: brief.questions.length });
        return { type: "brief", brief };
      }
      case "ask": {
        const reply = interviewee.reply(action.slot, action.target);
        transcript(`**Interviewer** ${askMarker(action.slot, action.target)}: ${action.question}\n\n**Stakeholder:** ${reply}`);
        events.push({ type: "ask", target: action.target, slot: action.slot, question: action.question, reply });
        return { type: "reply", text: reply };
      }
      case "confirm": {
        let normalized: unknown = action.value;
        if (isLandable(action.slot)) {
          const dry = cli.land(kbDir, { briefSha, target: action.target, slot: action.slot, value: action.value, reviewer, evidence: evidenceRef, skillSha, dryRun: true });
          if (!dry.ok) {
            events.push({ type: "invalid", action, message: `${dry.json.code}: ${dry.json.error}` });
            return { type: "error", message: `kb land --dry-run refused the value: ${dry.json.code}: ${dry.json.error}` };
          }
          normalized = dry.json.answer?.value;
        }
        const { yes, text } = interviewee.confirm(action.slot, action.target, normalized);
        transcript(`**Interviewer** (read-back, ${action.slot} @ ${action.target}): I'll record ${action.value}. Correct?\n\n**Stakeholder:** ${text}`);
        events.push({ type: "confirm", target: action.target, slot: action.slot, value: action.value, normalized, yes, reply: text });
        return { type: "confirmation", yes, text };
      }
      case "land": {
        const out = cli.land(kbDir, { briefSha, target: action.target, slot: action.slot, value: action.value, reviewer, evidence: evidenceRef, skillSha });
        events.push({
          type: "land",
          target: action.target,
          slot: action.slot,
          value: action.value,
          briefSha,
          ok: out.ok,
          normalized: out.json.answer?.value,
          answerId: out.json.id,
          code: out.json.code,
          error: out.json.error,
        });
        return { type: "landed", ok: out.ok, answerId: out.json.id, code: out.json.code, error: out.json.error };
      }
      case "leave_open":
        transcript(`_Left open (${action.slot} @ ${action.target}): ${action.reason}_`);
        events.push({ type: "leave_open", target: action.target, slot: action.slot, reason: action.reason });
        return { type: "recorded" };
      case "note":
        transcript(`_Note for the scan reviewer (${action.slot} @ ${action.target}): ${action.note}_`);
        events.push({ type: "note", target: action.target, slot: action.slot, note: action.note });
        return { type: "recorded" };
      case "done":
        events.push({ type: "done", summary: action.summary });
        return null;
      default:
        events.push({ type: "invalid", action, message: "unknown action" });
        return { type: "error", message: `unknown action ${JSON.stringify(action)}` };
    }
  };

  let turns = 0;
  for (; turns < maxTurns; turns += 1) {
    const next = handle(await interviewer.next(observation));
    if (!next) break;
    observation = next;
  }
  if (turns >= maxTurns) events.push({ type: "done", summary: `stopped after ${maxTurns} turns` });

  options.afterInterview?.(kbDir);

  const projected = cli.project(kbDir);
  if (!projected.ok) throw new Error(`kb project failed: ${projected.json.code} ${projected.json.error}`);
  const final: BriefOutput = cli.brief(kbDir, true).json;

  const report = scoreRun({
    questions,
    key,
    events,
    finalQuestions: final.questions,
    answers: kbFiles.answers(kbDir),
    skillSha,
    facts,
    diagram: kbFiles.diagram(kbDir),
    provenance: kbFiles.provenance(kbDir),
    expected: fixture.expected,
    evidenceExists: (ref) => fs.existsSync(path.resolve(kbDir, ref)),
    evidenceRecordsQuestion: (ref, slot, target) => fs.readFileSync(path.resolve(kbDir, ref), "utf8").includes(askMarker(slot, target)),
    briefExists: (sha) => kbFiles.briefExists(kbDir, sha),
  });
  const briefOrder = questions.map((q) => slotKey(q.slot, q.target));
  const calibrated = isCalibrated(fixture.rankings);
  const separation = goalSeparation(levelsByGoal, briefOrder, calibrated);
  const ranking = [...levelsByGoal.entries()]
    .map(([id, levels]) => {
      const session = id === goal.id;
      return scoreRanking({
        goal: getGoal(id),
        levels,
        events,
        briefOrder,
        session,
        provisional: session && goal.provisional,
        calibrated,
        placedBy: fixture.rankings!.rankings[id].placed_by,
      });
    })
    .sort((a, b) => Number(b.session) - Number(a.session));
  const goalLabel = goal.provisional ? `${goal.id} (PROVISIONAL: no goal set; default proposed by ${DEFAULT_GOAL.proposedBy}, undecided)` : goal.id;
  const text = [
    formatReport(report, { fixture: fixture.name, interviewer: interviewer.name, goal: goalLabel, cli: cli.version, skill: skillSha }),
    ranking.length > 0 ? formatRanking(ranking, separation) : `ranking: ${fixture.name} has no goals.yaml`,
    ...(ranking.length > 0 && !ranking[0].session ? [`  session goal ${goal.id} is not ranked in ${fixture.name}/goals.yaml`] : []),
  ].join("\n");

  if (options.outDir) {
    fs.mkdirSync(options.outDir, { recursive: true });
    fs.writeFileSync(path.join(options.outDir, "run.json"), `${JSON.stringify({ fixture: fixture.name, interviewer: interviewer.name, goal, cli: cli.version, skillSha, questions, events, report, ranking, separation }, null, 2)}\n`);
    fs.writeFileSync(path.join(options.outDir, "report.txt"), `${text}\n`);
    fs.copyFileSync(evidencePath, path.join(options.outDir, "transcript.md"));
  }
  return { workDir, kbDir, evidencePath, skillSha, questions, events, report, goal, ranking, separation, text };
}
