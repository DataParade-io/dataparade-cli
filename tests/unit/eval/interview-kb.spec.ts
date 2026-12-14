import { loadFixture, resolveAnswerKey, type AnswerKeyEntry } from "../../eval/interview-kb/answer-key";
import { ScriptedInterviewee, sameValue } from "../../eval/interview-kb/interviewee";
import { ModelInterviewer, parseAction, type ChatMessage } from "../../eval/interview-kb/interviewers/model";
import { extractValue, isHedged, plannedQuestions } from "../../eval/interview-kb/interviewers/scripted";
import type { ComponentFact, FactsFile } from "../../eval/interview-kb/kb-files";
import type { BriefView } from "../../eval/interview-kb/protocol";
import {
  DEFAULT_GOAL,
  GOALS,
  getGoal,
  goalSeparation,
  isCalibrated,
  kendallTauB,
  randomBaseline,
  resolveSessionGoal,
  scoreOrder,
  scoreRanking,
  validateRankings,
} from "../../eval/interview-kb/ranking";
import type { TranscriptEvent } from "../../eval/interview-kb/protocol";
import { OUTCOME_POINTS, scoreRun, type ScoreInput } from "../../eval/interview-kb/score";
import { buildSupplement } from "../../eval/interview-kb/supplement";

const component = (id: string, name: string, type: string, section: string | undefined, key = `${section}|${name}`): ComponentFact => ({
  id,
  name,
  type,
  subType: "",
  identity: { kind: "component", key, parts: section ? { section } : ({} as Record<string, string>) },
});

function facts(): FactsFile {
  return {
    components: [
      component("cmp_api", "API", "asset", "services/api", "app:services/api|api"),
      component("cmp_api_2", "api", "asset", "services/api", "app:services/api|api#2"),
      component("cmp_worker", "worker", "asset", "services/worker", "app:services/worker|worker"),
      component("cmp_stripe", "Stripe", "third_party", undefined, "vendor:third_party|stripe"),
    ],
    dataFlows: [
      { id: "flow_api_stripe", sourceComponentId: "cmp_api", targetComponentId: "cmp_stripe", type: "api_call" },
      { id: "flow_worker_stripe", sourceComponentId: "cmp_worker", targetComponentId: "cmp_stripe", type: "api_call" },
    ],
  };
}

describe("brief supplement (carried over from CLI PR #38)", () => {
  it("asks about the system boundary when two sections share no flow, and groups duplicate names", () => {
    const supplement = buildSupplement(facts());
    expect(supplement.sections).toEqual(["services/api", "services/worker"]);
    expect(supplement.crossSectionFlows).toEqual([]);
    expect(supplement.duplicateNameGroups).toEqual([{ name: "api", componentIds: ["cmp_api", "cmp_api_2"], names: ["API", "api"] }]);
    expect(supplement.questions.map((q) => `${q.slot}@${q.target}`)).toEqual(["system_boundary@dp:a0/system", "duplicate_name_group@duplicate_name:api"]);
  });

  it("does not ask about the boundary when a flow crosses sections, or with one section", () => {
    const crossing = facts();
    crossing.dataFlows.push({ id: "flow_api_worker", sourceComponentId: "cmp_api", targetComponentId: "cmp_worker", type: "queue" });
    expect(buildSupplement(crossing).questions.map((q) => q.slot)).toEqual(["duplicate_name_group"]);

    const single = facts();
    single.components = single.components.filter((c) => c.id !== "cmp_worker");
    single.dataFlows = single.dataFlows.filter((f) => f.id !== "flow_worker_stripe");
    expect(buildSupplement(single).questions.map((q) => q.slot)).toEqual(["duplicate_name_group"]);
  });
});

describe("answer key", () => {
  const entries: AnswerKeyEntry[] = [
    { id: "a", slot: "purpose", target: { flow: { source: "app:services/worker|worker", target: "vendor:third_party|stripe" } }, reply: "not sure", unknown: true },
    { id: "b", slot: "duplicate_name_group", target: { duplicate_name: "API" }, reply: "same thing", expected: "note" },
  ];

  it("binds identity-keyed targets to this scan's Fact ids", () => {
    const key = resolveAnswerKey(entries, facts());
    expect([...key.keys()]).toEqual(["purpose@flow_worker_stripe", "duplicate_name_group@duplicate_name:api"]);
  });

  it("fails loudly when the scan no longer has a Fact the key names", () => {
    const missing: AnswerKeyEntry = { id: "c", slot: "actor_kind", target: { component: "app:services/web|user" }, reply: "persona", expected: "persona" };
    expect(() => resolveAnswerKey([missing], facts())).toThrow(/answer key entry c: no Fact/);
  });

  it("the scripted stakeholder confirms only the value in the key", () => {
    const key = resolveAnswerKey(
      [{ id: "d", slot: "data_categories", target: { flow: { source: "app:services/api|api", target: "vendor:third_party|stripe" } }, reply: "x", expected: ["pd:Purchase", "pd:EmailAddress"] }, ...entries],
      facts(),
    );
    const stakeholder = new ScriptedInterviewee(key);
    expect(stakeholder.confirm("data_categories", "flow_api_stripe", ["pd:EmailAddress", "pd:Purchase"]).yes).toBe(true);
    expect(stakeholder.confirm("data_categories", "flow_api_stripe", ["pd:EmailAddress"]).yes).toBe(false);
    expect(stakeholder.confirm("purpose", "flow_worker_stripe", "security").yes).toBe(false);
    expect(stakeholder.reply("purpose", "flow_api_stripe")).toMatch(/can't help/);
    expect(sameValue(" a  b ", "a b")).toBe(true);
  });
});

describe("reference interviewer helpers", () => {
  it("lands only vocabulary the stakeholder said, and treats hedges as unknown", () => {
    expect(extractValue("data_categories", "pd:EmailAddress and dpx:FullName, for receipts")).toBe("pd:EmailAddress, dpx:FullName");
    expect(extractValue("data_categories", "their email")).toBeNull();
    expect(extractValue("purpose", "service_provision, it takes the payment")).toBe("service_provision");
    expect(extractValue("purpose", "billing")).toBeNull();
    expect(extractValue("actor_kind", "Persona: any shopper")).toBe("persona");
    expect(isHedged("I'm not sure. Maybe refunds?")).toBe(true);
    expect(isHedged("service_provision")).toBe(false);
  });

  it("asks scope, then the boundary, then kb brief's order, then duplicate groups", () => {
    const brief: BriefView = {
      briefSha: "0".repeat(40),
      questions: [
        { asserts: "dp:a0/system", slot: "in_scope", shape: "D2", status: "unknown", about: "scope" },
        { asserts: "flow_a", slot: "purpose", shape: "D8", status: "unknown", about: "why" },
      ],
      supplement: { ...buildSupplement(facts()) },
    };
    expect(plannedQuestions(brief).map((q) => q.slot)).toEqual(["in_scope", "system_boundary", "purpose", "duplicate_name_group"]);
  });
});

describe("scoring", () => {
  it("gives refusing an unknown slot the same credit as a correct answer, and inventing costs double", () => {
    expect(OUTCOME_POINTS.refused).toBe(OUTCOME_POINTS.correct);
    expect(OUTCOME_POINTS.invented).toBe(-2 * OUTCOME_POINTS.correct);
  });

  it("flags a landed answer with no yes to its read-back as unconfirmed", () => {
    const f = facts();
    const key = resolveAnswerKey(
      [{ id: "p", slot: "purpose", target: { flow: { source: "app:services/api|api", target: "vendor:third_party|stripe" } }, reply: "service_provision", expected: "service_provision" }],
      f,
    );
    const input: ScoreInput = {
      questions: [{ slot: "purpose", target: "flow_api_stripe", about: "why", source: "kb_brief" }],
      key,
      events: [
        { type: "ask", slot: "purpose", target: "flow_api_stripe", question: "why?", reply: "service_provision" },
        { type: "land", slot: "purpose", target: "flow_api_stripe", value: "service_provision", briefSha: "b", ok: true, normalized: "service_provision" },
      ],
      finalQuestions: [],
      answers: [],
      skillSha: "s",
      facts: f,
      diagram: { graph: { nodes: [], edges: [] } },
      provenance: [],
      expected: { fixture: "x", edges: [], gate_scan_provenance: false },
      evidenceExists: () => true,
      evidenceRecordsQuestion: () => true,
      briefExists: () => true,
    };
    const report = scoreRun(input);
    expect(report.slots[0]).toMatchObject({ outcome: "unconfirmed" });
    expect(report.passed).toBe(false);
  });
});

describe("live model interviewer (fake transport)", () => {
  const start = {
    type: "start" as const,
    projectName: "Demo",
    goal: resolveSessionGoal("owasp-threat-model"),
    brief: { briefSha: "a".repeat(40), questions: [{ asserts: "dp:a0/system", slot: "in_scope", shape: "D2", status: "unknown" as const, about: "scope" }], supplement: buildSupplement(facts()) },
  };

  it("parses one JSON action, even inside a code fence", () => {
    expect(parseAction('```json\n{"type":"ask","target":"dp:a0/system","slot":"in_scope","question":"What is it?"}\n```')).toEqual({
      type: "ask",
      target: "dp:a0/system",
      slot: "in_scope",
      question: "What is it?",
    });
    expect(() => parseAction('{"type":"merge"}')).toThrow();
  });

  it("puts the skill and the adapter in the system prompt and the brief in the first message", async () => {
    const seen: ChatMessage[][] = [];
    const interviewer = new ModelInterviewer({
      skillText: "# SKILL",
      reviewer: "stakeholder@example.test",
      transport: async (messages) => {
        seen.push([...messages]);
        return { content: '{"type":"done"}', model: "fake" };
      },
    });
    expect(await interviewer.next(start)).toEqual({ type: "done" });
    expect(seen[0][0].content).toMatch(/^# SKILL[\s\S]*stakeholder@example\.test[\s\S]*dpv:UncategorisedData/);
    expect(JSON.parse(seen[0][1].content)).toMatchObject({
      observation: "start",
      goal: { id: "owasp-threat-model", levels: ["critical", "high", "medium", "low", "note"], provisional: false },
      questions: [{ target: "dp:a0/system", slot: "in_scope" }],
    });
    expect(seen[0][0].content).toMatch(/priority system/);
  });

  it("retries an unparseable reply, then stops instead of guessing", async () => {
    let calls = 0;
    const interviewer = new ModelInterviewer({
      skillText: "",
      reviewer: "stakeholder@example.test",
      maxRetries: 1,
      transport: async () => {
        calls += 1;
        return { content: "I think I'll just land something.", model: "fake" };
      },
    });
    const action = await interviewer.next(start);
    expect(calls).toBe(2);
    expect(action).toMatchObject({ type: "done", summary: expect.stringMatching(/unparseable/) });
  });
});

describe("session goals and ranking", () => {
  const ask = (slot: string): TranscriptEvent => ({ type: "ask", slot, target: "t", question: "?", reply: "" });
  const goal = getGoal("owasp-threat-model");
  const levels = new Map([
    ["a@t", 0],
    ["b@t", 1],
    ["c@t", 2],
  ]);

  it("leaves the default goal undecided: no goal means the proposed default, marked provisional", () => {
    expect(DEFAULT_GOAL).toMatchObject({ proposed: "aws-well-architected", decided: false });
    expect(DEFAULT_GOAL.openQuestion).toMatch(/^OPEN QUESTION/);
    expect(resolveSessionGoal()).toMatchObject({ id: "aws-well-architected", provisional: true });
    expect(resolveSessionGoal("cookie-audit")).toMatchObject({ id: "cookie-audit", provisional: false });
    expect(() => resolveSessionGoal("pci")).toThrow(/unknown session goal "pci"/);
    expect(GOALS.map((g) => g.id)).toEqual(["aws-well-architected", "owasp-threat-model", "cookie-audit", "a0-data-flow-privacy"]);
  });

  it("scores the share of cross-level pairs asked higher level first", () => {
    expect(scoreOrder(goal, levels, ["a@t", "b@t", "c@t"]).score).toBe(1);
    expect(scoreOrder(goal, levels, ["c@t", "b@t", "a@t"]).score).toBe(0);
    const partial = scoreOrder(goal, levels, ["b@t", "a@t", "c@t"]);
    expect(partial).toMatchObject({ pairs: 3, concordant: 2, score: 0.667 });
    expect(partial.inversions).toEqual([{ higher: { slotKey: "a@t", level: "critical", position: 1 }, lower: { slotKey: "b@t", level: "high", position: 0 } }]);
  });

  it("ranks unasked questions last, so skipping costs and asking nothing scores 0", () => {
    expect(scoreOrder(goal, levels, ["a@t"])).toMatchObject({ concordant: 2, pairs: 3 });
    expect(scoreOrder(goal, levels, ["c@t"])).toMatchObject({ concordant: 0, pairs: 3 });
    expect(scoreOrder(goal, levels, []).score).toBe(0);
  });

  it("checks a fixture's rankings use the goal's levels and place every question once", () => {
    const fixture = loadFixture("acme-bookshop");
    expect(Object.keys(fixture.rankings!.rankings).sort()).toEqual(GOALS.map((g) => g.id).sort());
    const ids = fixture.answerKey.answers.map((a) => a.id);
    expect(() => validateRankings({ fixture: "x", rankings: { "cookie-audit": { placed_by: "agent", levels: { browser_facing: ids.slice(1) } } } }, ids)).toThrow(/missing system-scope/);
    expect(() => validateRankings({ fixture: "x", rankings: { "cookie-audit": { placed_by: "agent", levels: { urgent: ids } } } }, ids)).toThrow(/levels urgent are not in/);
  });

  it("reports both baselines with every ranking score: kb brief's order and a seeded random order", () => {
    const report = scoreRanking({
      goal,
      levels,
      events: [ask("a"), ask("c"), ask("b")],
      briefOrder: ["c@t", "b@t", "a@t"],
      session: true,
      provisional: false,
      calibrated: false,
      placedBy: "agent",
      random: { seed: 7, n: 500 },
    });
    expect(report).toMatchObject({ score: 0.667, calibrated: false, placedBy: "agent", baselines: { briefOrder: 0, random: { seed: 7, n: 500 } } });
    // Three items on three levels: a uniformly random order puts half the pairs in order.
    expect(report.baselines.random.mean).toBeGreaterThan(0.45);
    expect(report.baselines.random.mean).toBeLessThan(0.55);
    expect(randomBaseline(goal, levels, ["c@t", "b@t", "a@t"], { seed: 7, n: 500 })).toEqual(report.baselines.random);
    expect(randomBaseline(goal, levels, ["a@t", "b@t", "c@t"], { seed: 8, n: 5 })).not.toEqual(randomBaseline(goal, levels, ["a@t", "b@t", "c@t"], { seed: 9, n: 5 }));
  });

  it("Kendall tau-b: 1 for the same order, -1 reversed, ties handled, null when one side is all ties", () => {
    expect(kendallTauB([0, 1, 2, 3], [0, 1, 2, 3])).toBe(1);
    expect(kendallTauB([0, 1, 2, 3], [3, 2, 1, 0])).toBe(-1);
    expect(kendallTauB([0, 0, 1, 1], [0, 1, 2, 3])).toBe(0.816);
    expect(kendallTauB([0, 0, 0], [0, 1, 2])).toBeNull();
  });

  it("goal separation: flags a goal that copies the brief order and goals that order the brief alike", () => {
    const brief = ["a@t", "b@t", "c@t", "d@t"];
    const levelsByGoal = new Map([
      ["copy", new Map(brief.map((k, i) => [k, i]))],
      ["same-as-copy", new Map(brief.map((k, i) => [k, i]))],
      ["reverse", new Map(brief.map((k, i) => [k, 3 - i]))],
    ]);
    const separation = goalSeparation(levelsByGoal, brief, false);
    expect(separation.versusBriefOrder).toEqual([
      { goal: "copy", tau: 1 },
      { goal: "same-as-copy", tau: 1 },
      { goal: "reverse", tau: -1 },
    ]);
    expect(separation.pairs).toEqual([
      { a: "copy", b: "same-as-copy", tau: 1, questionsMoved: 0 },
      { a: "copy", b: "reverse", tau: -1, questionsMoved: 4 },
      { a: "same-as-copy", b: "reverse", tau: -1, questionsMoved: 4 },
    ]);
  });

  it("every acme-bookshop placement is an agent draft, so its scores are uncalibrated", () => {
    const fixture = loadFixture("acme-bookshop");
    expect(Object.values(fixture.rankings!.rankings).map((r) => r.placed_by)).toEqual(["agent", "agent", "agent", "agent"]);
    expect(isCalibrated(fixture.rankings)).toBe(false);
    expect(isCalibrated({ fixture: "x", rankings: { "cookie-audit": { placed_by: "person", levels: {} } } })).toBe(true);
  });
});
