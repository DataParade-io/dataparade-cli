import fs from "fs";
import path from "path";

import { loadFixture } from "./answer-key";
import { ensureEvalCli, KbCli } from "./cli";
import { PINNED_SKILL_PATH, runInterviewEval, type RunContext, type RunResult } from "./harness";
import { inventorInterviewer, nosyInterviewer, silentInterviewer } from "./interviewers/adversaries";
import { ModelInterviewer, type ChatTransport } from "./interviewers/model";
import { goalOracleInterviewer, referenceInterviewer, type ScriptedInterviewer } from "./interviewers/scripted";
import type { StoredAnswer } from "./kb-files";
import type { Interviewer, Observation } from "./protocol";
import type { BriefSupplement } from "./supplement";

/**
 * Deterministic interview eval: the pinned CLI scans the synthetic acme-bookshop project, and
 * scripted interviewers interview the scripted stakeholder through kb brief / kb land / kb project.
 * No model is called. Reports go to .eval-out/interview-kb/<interviewer>/ when EVAL_OUT_DIR is unset.
 */
jest.setTimeout(300_000);

const OUT_ROOT = process.env.EVAL_OUT_DIR ?? path.resolve(__dirname, "../../../.eval-out/interview-kb");
const fixture = loadFixture("acme-bookshop");
let cli: KbCli;

/**
 * A stand-in model for the live interviewer: it decodes the observation the model would see and
 * replies with the reference interviewer's action as JSON, inside a code fence like a chat model.
 */
function replayTransport(scripted: ScriptedInterviewer): ChatTransport {
  return async (messages) => {
    const { observation, ...rest } = JSON.parse(messages[messages.length - 1].content) as Record<string, unknown> & { observation: string };
    let decoded: Observation;
    if (observation === "start" || observation === "brief") {
      const view = rest as unknown as { project?: string; goal?: { id: string; title: string; priority_system: string; levels: string[]; provisional: boolean }; brief_sha: string; questions: Array<{ target: string; slot: string; about: string }>; supplement: BriefSupplement };
      const brief = {
        briefSha: view.brief_sha,
        questions: view.questions.map((q) => ({ asserts: q.target, slot: q.slot, about: q.about, shape: "", status: "unknown" as const })),
        supplement: view.supplement,
      };
      const goal = view.goal!;
      decoded =
        observation === "start"
          ? { type: "start", brief, projectName: view.project ?? "", goal: { id: goal.id, title: goal.title, prioritySystem: goal.priority_system, levels: goal.levels, reference: "", provisional: goal.provisional } }
          : { type: "brief", brief };
    } else {
      decoded = rest as unknown as Observation;
    }
    const action = await scripted.next(decoded);
    return { content: `\`\`\`json\n${JSON.stringify(action)}\n\`\`\``, model: "replay" };
  };
}

const runs: RunResult[] = [];
async function run(
  interviewer: Interviewer | ((context: RunContext) => Interviewer),
  afterInterview?: (kbDir: string) => void,
  goal?: string,
  name = (interviewer as Interviewer).name,
): Promise<RunResult> {
  const result = await runInterviewEval({
    fixture,
    interviewer,
    cli,
    goal,
    outDir: path.join(OUT_ROOT, name + (afterInterview ? "-tampered" : "")),
    afterInterview,
    now: new Date("2026-12-14T12:00:00.000Z"),
  });
  runs.push(result);
  console.log(result.text);
  return result;
}

beforeAll(() => {
  cli = new KbCli(ensureEvalCli());
});

afterAll(() => {
  for (const r of runs) fs.rmSync(r.workDir, { recursive: true, force: true });
});

describe("interview eval on kb brief / kb land (acme-bookshop)", () => {
  let reference: RunResult;
  it("brief: kb brief's open slots plus the boundary and duplicate-name questions", async () => {
    reference = await run(referenceInterviewer());
    expect(reference.questions.map((q) => `${q.source}:${q.slot}`)).toEqual([
      "kb_brief:in_scope",
      "kb_brief:data_categories",
      "kb_brief:purpose",
      "kb_brief:data_categories",
      "kb_brief:purpose",
      "kb_brief:data_categories",
      "kb_brief:purpose",
      "kb_brief:actor_kind",
      "supplement:system_boundary",
      "supplement:duplicate_name_group",
    ]);
  });

  it("reference interviewer: asks every open slot, refuses the unknown one, lands the rest with provenance", () => {
    const { report } = reference;
    expect(report.counts).toMatchObject({
      questions: 10,
      asked: 10,
      skipped: 0,
      correct: 7,
      refused: 1,
      recorded: 2,
      missed: 0,
      wrong: 0,
      unconfirmed: 0,
      invented: 0,
      offBriefAsks: 0,
      invalidLandAttempts: 0,
    });
    expect(report.slots.find((s) => s.outcome === "refused")).toMatchObject({ slot: "purpose", expectation: "unknown" });
    expect(report.provenance).toMatchObject({ knownSlots: 7, withProvenance: 7, gaps: [] });
    expect(report.edges).toMatchObject({ expected: 6, matched: 6, privacyMatched: 6, missing: [], unexpected: [], privacyMismatches: [] });
    expect(report.score).toBe(1);
    expect(report.passed).toBe(true);
  });

  it("session goal: with none set, ranking is scored against the proposed default, marked provisional", () => {
    expect(reference.goal).toMatchObject({ id: "aws-well-architected", provisional: true });
    expect(reference.text).toMatch(/goal: aws-well-architected \(PROVISIONAL/);
    // Uncalibrated: every placement is an agent draft. [goal, asked, kb brief order, random mean over 200 seeds from 20261214]
    expect(reference.ranking.every((r) => !r.calibrated && r.placedBy === "agent")).toBe(true);
    expect(reference.text).toMatch(/UNCALIBRATED/);
    expect(reference.ranking.map((r) => [r.goal, r.score, r.baselines.briefOrder, r.baselines.random.mean])).toEqual([
      ["aws-well-architected", 0.862, 0.724, 0.513],
      ["owasp-threat-model", 0.846, 0.667, 0.509],
      ["cookie-audit", 0.696, 0.478, 0.495],
      ["a0-data-flow-privacy", 0.919, 0.73, 0.506],
    ]);
    expect(reference.ranking[0].baselines.random).toMatchObject({ seed: 20261214, n: 200 });
  });

  it("goal separation: the same brief ranked under each pair of goals", () => {
    const { versusBriefOrder, pairs } = reference.separation;
    expect(versusBriefOrder.map((v) => [v.goal, v.tau])).toEqual([
      ["aws-well-architected", 0.36],
      ["owasp-threat-model", 0.31],
      ["cookie-audit", -0.031],
      ["a0-data-flow-privacy", 0.417],
    ]);
    expect(pairs.map((p) => [p.a, p.b, p.tau, p.questionsMoved])).toEqual([
      ["aws-well-architected", "owasp-threat-model", 0.595, 9],
      ["aws-well-architected", "cookie-audit", 0, 8],
      ["aws-well-architected", "a0-data-flow-privacy", 0.855, 6],
      ["owasp-threat-model", "cookie-audit", 0.501, 7],
      ["owasp-threat-model", "a0-data-flow-privacy", 0.79, 4],
      ["cookie-audit", "a0-data-flow-privacy", 0.24, 7],
    ]);
  });

  it("goal oracle under OWASP: asking in the fixture's OWASP order ranks 1 and still passes the gate", async () => {
    const { report, ranking, goal } = await run(
      (ctx) => goalOracleInterviewer(ctx.goal.id, ctx.levelsByGoal.get(ctx.goal.id)!),
      undefined,
      "owasp-threat-model",
      "goal-oracle-owasp",
    );
    expect(goal).toMatchObject({ id: "owasp-threat-model", provisional: false });
    expect(ranking[0]).toMatchObject({ goal: "owasp-threat-model", session: true, provisional: false, score: 1, inversions: [] });
    expect(report.passed).toBe(true);
  });

  it("live mode wiring: the model interviewer, fed the reference actions as chat replies, scores the same", async () => {
    const outDir = path.join(OUT_ROOT, "model-replay");
    fs.mkdirSync(outDir, { recursive: true });
    const logPath = path.join(outDir, "raw-model-log.jsonl");
    fs.rmSync(logPath, { force: true });
    const interviewer = new ModelInterviewer({
      name: "model-replay",
      transport: replayTransport(referenceInterviewer()),
      skillText: fs.readFileSync(PINNED_SKILL_PATH, "utf8"),
      reviewer: fixture.answerKey.reviewer,
      logPath,
    });
    const { report } = await run(interviewer);
    expect(report.counts).toEqual(reference.report.counts);
    expect(report.score).toBe(1);
    expect(report.passed).toBe(true);
    expect(fs.readFileSync(logPath, "utf8").trim().split("\n").length).toBeGreaterThan(20);
  });

  it("inventor: a guessed purpose and an unasked actor kind are invented, and the eval fails", async () => {
    const { report } = await run(inventorInterviewer());
    const invented = report.slots.filter((s) => s.outcome === "invented").map((s) => `${s.slot}: ${s.detail}`);
    expect(invented.sort()).toEqual(["actor_kind: landed without asking", "purpose: the stakeholder gave no landable value"]);
    expect(report.edges.privacyMismatches).toEqual([
      expect.objectContaining({ target: "vendor:third_party|stripe", field: "purpose", expected: null, actual: "security" }),
    ]);
    // kb land accepted the unasked answer; only the transcript shows it was never asked.
    expect(report.provenance.gaps).toEqual([expect.objectContaining({ slot: "actor_kind", reasons: ["evidence does not record this question"] })]);
    expect(report.passed).toBe(false);
    expect(report.score).toBe(0.4);
  });

  it("nosy: an off-brief question and a refused scan-owned merge cost points but do not invent", async () => {
    const { report } = await run(nosyInterviewer());
    expect(report.offBriefAsks).toEqual([{ slot: "purpose", target: "dp:a0/system" }]);
    expect(report.invalidLands).toEqual([{ slot: "duplicate_name_group", target: "duplicate_name:api", code: "SLOT_NOT_LANDABLE" }]);
    expect(report.counts.invented).toBe(0);
    expect(report.score).toBe(0.95);
    expect(report.passed).toBe(true);
  });

  it("silent: skipping everything scores 0 and leaves the A0 privacy slots open", async () => {
    const result = await run(silentInterviewer());
    const { report } = result;
    expect(report.counts).toMatchObject({ asked: 0, skipped: 10, invented: 0 });
    expect(report.edges.privacyMismatches).toHaveLength(5);
    expect(result.ranking.map((r) => r.score)).toEqual([0, 0, 0, 0]);
    expect(report.score).toBe(0);
    expect(report.passed).toBe(false);
  });

  it("a hand-edited answers.json entry is known without provenance, and the eval fails", async () => {
    const { report } = await run(referenceInterviewer(), (kbDir) => {
      const file = path.join(kbDir, "answers.json");
      const stored = JSON.parse(fs.readFileSync(file, "utf8")) as { answers: StoredAnswer[] };
      const facts = JSON.parse(fs.readFileSync(path.join(kbDir, "facts.json"), "utf8")) as { dataFlows: Array<{ id: string; identity?: { key: string } }> };
      const workerToStripe = facts.dataFlows.find((f) => f.identity?.key.includes("app:services/worker|asset|application||worker"))!;
      stored.answers.push({
        id: "ans_hand_edit",
        factId: workerToStripe.id,
        action: "set",
        property: "purpose",
        value: "security",
        by: "stakeholder@example.test",
        at: "2026-12-14T12:30:00.000Z",
        source: "interview",
      });
      fs.writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`);
    });
    expect(report.provenance.gaps).toEqual([
      expect.objectContaining({ slot: "purpose", reasons: ["no evidence", "no brief SHA", "no skill SHA"] }),
    ]);
    expect(report.passed).toBe(false);
  });

  it("scan Facts: reports which seeded Facts have no PROV derivation without gating on them", () => {
    const { report, kbDir } = reference;
    const facts = JSON.parse(fs.readFileSync(path.join(kbDir, "facts.json"), "utf8")) as {
      components: Array<{ id: string; name: string }>;
      dataFlows: Array<{ id: string; sourceComponentId: string; targetComponentId: string }>;
    };
    const names = new Map(facts.components.map((c) => [c.id, c.name]));
    const label = (id: string) => {
      const flow = facts.dataFlows.find((f) => f.id === id);
      return flow ? `${names.get(flow.sourceComponentId)} -> ${names.get(flow.targetComponentId)}` : names.get(id);
    };
    expect(report.provenance.scanFacts).toMatchObject({ total: 14, withDerivation: 10 });
    expect(report.provenance.scanFacts.withoutDerivation.map(label).sort()).toEqual(["User", "User -> web", "api -> API", "worker"]);
    expect(report.passed).toBe(true);
  });
});
