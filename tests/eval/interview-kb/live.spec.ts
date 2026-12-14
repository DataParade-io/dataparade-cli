import fs from "fs";
import path from "path";

import { loadFixture } from "./answer-key";
import { ensureEvalCli, KbCli } from "./cli";
import { PINNED_SKILL_PATH, runInterviewEval } from "./harness";
import { ModelInterviewer, openAiTransport } from "./interviewers/model";

/**
 * Live interview eval: a real model plays the interview skill against the scripted stakeholder.
 * Opt-in and never run in CI:
 *
 *   EVAL_INTERVIEW_LIVE=1 OPENAI_API_KEY=... pnpm run eval:interview-kb:live
 *
 * EVAL_INTERVIEW_MODEL picks the model, OPENAI_BASE_URL an OpenAI-compatible host,
 * EVAL_INTERVIEW_FIXTURE the fixture, EVAL_INTERVIEW_GOAL the session goal (goals.json; unset
 * means the proposed default, an open question). The run's report, transcript and raw model log go to
 * .eval-out/interview-kb/live-<model>-<timestamp>/.
 */
const LIVE = process.env.EVAL_INTERVIEW_LIVE === "1";
const DEFAULT_MODEL = "gpt-5.6-luna";

(LIVE ? describe : describe.skip)("live interview eval (real model)", () => {
  jest.setTimeout(30 * 60_000);

  it("scores a model interview against the pinned answer key", async () => {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("EVAL_INTERVIEW_LIVE=1 needs OPENAI_API_KEY");
    const model = process.env.EVAL_INTERVIEW_MODEL ?? DEFAULT_MODEL;
    const fixture = loadFixture(process.env.EVAL_INTERVIEW_FIXTURE ?? "acme-bookshop");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDir = path.join(process.env.EVAL_OUT_DIR ?? path.resolve(__dirname, "../../../.eval-out/interview-kb"), `live-${model}-${stamp}`);
    fs.mkdirSync(outDir, { recursive: true });

    const interviewer = new ModelInterviewer({
      name: `model:${model}`,
      transport: openAiTransport({ apiKey, model, baseUrl: process.env.OPENAI_BASE_URL }),
      skillText: fs.readFileSync(PINNED_SKILL_PATH, "utf8"),
      reviewer: fixture.answerKey.reviewer,
      logPath: path.join(outDir, "raw-model-log.jsonl"),
    });
    const result = await runInterviewEval({ fixture, interviewer, cli: new KbCli(ensureEvalCli()), goal: process.env.EVAL_INTERVIEW_GOAL || undefined, outDir, maxTurns: Number(process.env.EVAL_INTERVIEW_MAX_TURNS ?? 120) });
    console.log(`${result.text}\nreport: ${outDir}`);
    fs.rmSync(result.workDir, { recursive: true, force: true });
    if (process.env.EVAL_INTERVIEW_REQUIRE_PASS === "1") expect(result.report.passed).toBe(true);
  });
});
