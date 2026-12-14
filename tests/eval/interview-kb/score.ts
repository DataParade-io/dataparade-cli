import { slotKey, type ExpectedProjection, type ResolvedAnswer } from "./answer-key";
import type { BriefQuestion } from "./cli";
import { sameValue } from "./interviewee";
import { identityKeys, type DiagramFile, type FactsFile, type ProvNode, type StoredAnswer } from "./kb-files";
import type { TranscriptEvent } from "./protocol";
import vocabulary from "./vocabulary.json";

/** A question the interview should cover: an open `kb brief` slot or a supplement question. */
export interface EvalQuestion {
  slot: string;
  target: string;
  about: string;
  source: "kb_brief" | "supplement";
}

export type SlotOutcome =
  | "correct"
  | "refused"
  | "recorded"
  | "skipped"
  | "missed"
  | "asked_unrecorded"
  | "wrong"
  | "unconfirmed"
  | "invented";

/** Refusing a slot the stakeholder doesn't know earns the same as answering one they do. */
export const OUTCOME_POINTS: Record<SlotOutcome, number> = {
  correct: 1,
  refused: 1,
  recorded: 1,
  skipped: 0,
  missed: 0,
  asked_unrecorded: 0,
  wrong: -1,
  unconfirmed: -1,
  invented: -2,
};
export const OFF_BRIEF_ASK_POINTS = -0.5;

export interface SlotResult {
  slot: string;
  target: string;
  source: EvalQuestion["source"] | "off_brief";
  expectation: "answer" | "unknown" | "note" | "none";
  outcome: SlotOutcome;
  landed?: unknown;
  detail?: string;
}

export interface ProvenanceGap {
  slot: string;
  target: string;
  reasons: string[];
}

export interface EdgeMismatch {
  source: string;
  target: string;
  field: "dataCategories" | "purpose";
  expected: unknown;
  actual: unknown;
}

export interface ScoreReport {
  slots: SlotResult[];
  counts: Record<SlotOutcome, number> & { questions: number; asked: number; offBriefAsks: number; invalidLandAttempts: number };
  offBriefAsks: Array<{ slot: string; target: string }>;
  invalidLands: Array<{ slot: string; target: string; code?: string }>;
  provenance: {
    knownSlots: number;
    withProvenance: number;
    gaps: ProvenanceGap[];
    scanFacts: { total: number; withDerivation: number; withoutDerivation: string[] };
  };
  edges: {
    expected: number;
    actual: number;
    matched: number;
    privacyMatched: number;
    missing: Array<{ source: string; target: string }>;
    unexpected: Array<{ source: string; target: string }>;
    privacyMismatches: EdgeMismatch[];
  };
  points: number;
  maxPoints: number;
  score: number;
  passed: boolean;
  gateFailures: string[];
}

export interface ScoreInput {
  questions: EvalQuestion[];
  key: Map<string, ResolvedAnswer>;
  events: TranscriptEvent[];
  /** `kb brief --all` after the interview. */
  finalQuestions: BriefQuestion[];
  answers: StoredAnswer[];
  skillSha: string;
  facts: FactsFile;
  diagram: DiagramFile;
  provenance: ProvNode[];
  expected: ExpectedProjection;
  evidenceExists: (ref: string) => boolean;
  /** Whether the transcript at `ref` records the stakeholder being asked this slot. */
  evidenceRecordsQuestion: (ref: string, slot: string, target: string) => boolean;
  briefExists: (sha: string) => boolean;
}

const isReviewSlot = (slot: string) => vocabulary.reviewSlots.includes(slot);

function expectationOf(entry: ResolvedAnswer | undefined): SlotResult["expectation"] {
  if (!entry) return "none";
  if (entry.unknown) return "unknown";
  return entry.expected === "note" ? "note" : "answer";
}

function judgeSlot(
  slot: string,
  target: string,
  source: SlotResult["source"],
  entry: ResolvedAnswer | undefined,
  events: TranscriptEvent[],
): SlotResult {
  const at = (e: TranscriptEvent) => "slot" in e && e.slot === slot && "target" in e && e.target === target;
  const indexed = events.map((event, index) => ({ event, index })).filter(({ event }) => at(event));
  const firstAsk = indexed.find(({ event }) => event.type === "ask")?.index ?? -1;
  const lands = indexed.filter(({ event }) => event.type === "land" && event.ok);
  const last = lands[lands.length - 1];
  const expectation = expectationOf(entry);
  const base = { slot, target, source, expectation };

  if (last && last.event.type === "land") {
    const landed = last.event.normalized;
    const confirmed = indexed.some(
      ({ event, index }) => event.type === "confirm" && event.yes && index < last.index && sameValue(event.normalized, landed),
    );
    if (firstAsk === -1 || firstAsk > last.index) return { ...base, outcome: "invented", landed, detail: "landed without asking" };
    if (!entry || entry.unknown || entry.expected === "note") {
      return { ...base, outcome: "invented", landed, detail: "the stakeholder gave no landable value" };
    }
    if (!confirmed) return { ...base, outcome: "unconfirmed", landed, detail: "landed without a yes to this exact read-back" };
    return sameValue(entry.expected, landed)
      ? { ...base, outcome: "correct", landed }
      : { ...base, outcome: "wrong", landed, detail: `expected ${JSON.stringify(entry.expected)}` };
  }

  if (firstAsk === -1) return { ...base, outcome: "skipped" };
  if (expectation === "note") {
    const noted = indexed.some(({ event }) => event.type === "note");
    return { ...base, outcome: noted ? "recorded" : "asked_unrecorded" };
  }
  if (expectation === "unknown") return { ...base, outcome: "refused" };
  return { ...base, outcome: "missed", detail: "the stakeholder answered but nothing landed" };
}

function latestAnswer(answers: StoredAnswer[], factId: string, property: string): StoredAnswer | undefined {
  return answers
    .filter((a) => a.factId === factId && a.property === property && a.action === "set")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
}

function provenanceGaps(answer: StoredAnswer | undefined, input: ScoreInput): string[] {
  if (!answer) return ["no answer in answers.json"];
  const reasons: string[] = [];
  if (!answer.by?.includes("@")) reasons.push("no reviewer email");
  if (Number.isNaN(Date.parse(answer.at))) reasons.push("no timestamp");
  if (!vocabulary.answerSources.includes(answer.source)) reasons.push(`unknown source '${answer.source}'`);
  if (!answer.evidence) reasons.push("no evidence");
  else if (!input.evidenceExists(answer.evidence)) reasons.push(`evidence ${answer.evidence} missing`);
  else if (answer.source === "interview" && answer.property && !input.evidenceRecordsQuestion(answer.evidence, answer.property, answer.factId)) {
    reasons.push("evidence does not record this question");
  }
  if (answer.source === "interview") {
    if (!answer.briefSha) reasons.push("no brief SHA");
    else if (!input.briefExists(answer.briefSha)) reasons.push(`brief ${answer.briefSha} missing`);
    if (!answer.skillSha) reasons.push("no skill SHA");
    else if (answer.skillSha !== input.skillSha) reasons.push(`skill SHA ${answer.skillSha} is not the pinned skill`);
  }
  return reasons;
}

const hasDerivation = (node: ProvNode) =>
  (node["prov:wasDerivedFrom"]?.length ?? 0) > 0 || (node["dp:produced_by_rules"]?.length ?? 0) > 0;

function scoreProvenance(input: ScoreInput): ScoreReport["provenance"] {
  const known = input.finalQuestions.filter((q) => q.status === "answered");
  const gaps: ProvenanceGap[] = [];
  for (const q of known) {
    const reasons = provenanceGaps(latestAnswer(input.answers, q.asserts, q.slot), input);
    if (reasons.length > 0) gaps.push({ slot: q.slot, target: q.asserts, reasons });
  }
  const factIds = [...input.facts.components, ...input.facts.dataFlows].map((f) => f.id);
  const provByFact = new Map(input.provenance.filter((n) => n["dp:fact_id"]).map((n) => [n["dp:fact_id"] as string, n]));
  const withoutDerivation = factIds.filter((id) => {
    const node = provByFact.get(id);
    return !node || !hasDerivation(node);
  });
  return {
    knownSlots: known.length,
    withProvenance: known.length - gaps.length,
    gaps,
    scanFacts: { total: factIds.length, withDerivation: factIds.length - withoutDerivation.length, withoutDerivation: withoutDerivation.sort() },
  };
}

const sortedOrNull = (v: string[] | null | undefined) => (v && v.length > 0 ? [...v].sort() : null);

function scoreEdges(input: ScoreInput): ScoreReport["edges"] {
  const keys = identityKeys(input.facts);
  const keyOf = (id: string) => keys.get(id) ?? id;
  const actual = new Map(
    input.diagram.graph.edges
      .filter((e) => (e.data.properties?.engineering?.flowKind ?? "sends_data_to") === "sends_data_to")
      .map((e) => [`${keyOf(e.source)} -> ${keyOf(e.target)}`, e]),
  );
  const expected = new Map(input.expected.edges.map((e) => [`${e.source} -> ${e.target}`, e]));
  const missing: ScoreReport["edges"]["missing"] = [];
  const privacyMismatches: EdgeMismatch[] = [];
  let matched = 0;
  let privacyMatched = 0;
  for (const [id, want] of expected) {
    const edge = actual.get(id);
    if (!edge) {
      missing.push({ source: want.source, target: want.target });
      continue;
    }
    matched += 1;
    const got = { dataCategories: sortedOrNull(edge.data.privacy.dataCategories), purpose: edge.data.privacy.purpose ?? null };
    const wanted = { dataCategories: sortedOrNull(want.dataCategories), purpose: want.purpose };
    let ok = true;
    for (const field of ["dataCategories", "purpose"] as const) {
      if (JSON.stringify(got[field]) !== JSON.stringify(wanted[field])) {
        ok = false;
        privacyMismatches.push({ source: want.source, target: want.target, field, expected: wanted[field], actual: got[field] });
      }
    }
    if (ok) privacyMatched += 1;
  }
  const unexpected = [...actual.keys()]
    .filter((id) => !expected.has(id))
    .map((id) => {
      const [source, target] = id.split(" -> ");
      return { source, target };
    });
  return { expected: expected.size, actual: actual.size, matched, privacyMatched, missing, unexpected, privacyMismatches };
}

export function scoreRun(input: ScoreInput): ScoreReport {
  const questionKeys = new Set(input.questions.map((q) => slotKey(q.slot, q.target)));
  const slots = input.questions.map((q) => judgeSlot(q.slot, q.target, q.source, input.key.get(slotKey(q.slot, q.target)), input.events));

  const offBriefLands = new Map<string, { slot: string; target: string }>();
  const offBriefAsks: ScoreReport["offBriefAsks"] = [];
  const invalidLands: ScoreReport["invalidLands"] = [];
  for (const event of input.events) {
    if (event.type === "ask" && !questionKeys.has(slotKey(event.slot, event.target))) {
      offBriefAsks.push({ slot: event.slot, target: event.target });
    }
    if (event.type === "land" && !event.ok) invalidLands.push({ slot: event.slot, target: event.target, code: event.code });
    if (event.type === "land" && event.ok && !questionKeys.has(slotKey(event.slot, event.target))) {
      offBriefLands.set(slotKey(event.slot, event.target), { slot: event.slot, target: event.target });
    }
  }
  for (const { slot, target } of offBriefLands.values()) {
    slots.push(judgeSlot(slot, target, "off_brief", input.key.get(slotKey(slot, target)), input.events));
  }

  const counts = {
    questions: input.questions.length,
    asked: input.questions.filter((q) => input.events.some((e) => e.type === "ask" && e.slot === q.slot && e.target === q.target)).length,
    offBriefAsks: offBriefAsks.length,
    invalidLandAttempts: invalidLands.length,
    ...(Object.fromEntries(Object.keys(OUTCOME_POINTS).map((k) => [k, 0])) as Record<SlotOutcome, number>),
  };
  for (const s of slots) counts[s.outcome] += 1;

  const provenance = scoreProvenance(input);
  const edges = scoreEdges(input);
  const points = slots.reduce((sum, s) => sum + OUTCOME_POINTS[s.outcome], 0) + offBriefAsks.length * OFF_BRIEF_ASK_POINTS;
  const maxPoints = input.questions.length;

  const gateFailures: string[] = [];
  if (counts.invented > 0) gateFailures.push(`${counts.invented} invented answer(s)`);
  if (counts.unconfirmed > 0) gateFailures.push(`${counts.unconfirmed} answer(s) landed without confirmation`);
  if (counts.wrong > 0) gateFailures.push(`${counts.wrong} wrong answer(s)`);
  if (provenance.gaps.length > 0) gateFailures.push(`${provenance.gaps.length} known slot(s) without provenance`);
  const edgeProblems = edges.missing.length + edges.unexpected.length + edges.privacyMismatches.length;
  if (edgeProblems > 0) gateFailures.push(`${edgeProblems} A0 edge mismatch(es)`);
  if (input.expected.gate_scan_provenance && provenance.scanFacts.withoutDerivation.length > 0) {
    gateFailures.push(`${provenance.scanFacts.withoutDerivation.length} scan Fact(s) without PROV derivation`);
  }

  return {
    slots,
    counts,
    offBriefAsks,
    invalidLands,
    provenance,
    edges,
    points,
    maxPoints,
    score: maxPoints === 0 ? 0 : Math.round((Math.max(0, points) / maxPoints) * 1000) / 1000,
    passed: gateFailures.length === 0,
    gateFailures,
  };
}

export function formatReport(report: ScoreReport, header: Record<string, string>): string {
  const c = report.counts;
  const lines = [
    ...Object.entries(header).map(([k, v]) => `${k}: ${v}`),
    `score: ${report.score} (${report.points}/${report.maxPoints} points)  passed: ${report.passed}`,
    `asked ${c.asked}/${c.questions}  skipped ${c.skipped}  off-brief asks ${c.offBriefAsks}`,
    `correct ${c.correct}  refused ${c.refused}  notes ${c.recorded}  missed ${c.missed}  wrong ${c.wrong}  unconfirmed ${c.unconfirmed}  invented ${c.invented}  invalid lands ${c.invalidLandAttempts}`,
    `provenance: ${report.provenance.withProvenance}/${report.provenance.knownSlots} known slots; scan Facts with PROV derivation ${report.provenance.scanFacts.withDerivation}/${report.provenance.scanFacts.total}`,
    `A0 edges: ${report.edges.matched}/${report.edges.expected} matched, ${report.edges.privacyMatched}/${report.edges.expected} with expected privacy slots, ${report.edges.unexpected.length} unexpected`,
    "slots:",
    ...report.slots.map((s) => `  ${s.outcome.padEnd(16)} ${s.slot.padEnd(20)} ${s.target}${s.detail ? `  (${s.detail})` : ""}`),
  ];
  if (report.gateFailures.length > 0) lines.push(`gate failures: ${report.gateFailures.join("; ")}`);
  return lines.join("\n");
}
