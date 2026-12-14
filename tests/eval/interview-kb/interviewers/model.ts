import fs from "fs";
import { z } from "zod";

import type { InterviewAction, Interviewer, Observation } from "../protocol";
import vocabulary from "../vocabulary.json";

/**
 * The live eval interviewer: a real model plays the pinned interview skill. It only ever sees the
 * brief and the stakeholder's replies, and the harness runs every CLI command it asks for.
 */
const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("brief") }),
  z.object({ type: z.literal("ask"), target: z.string(), slot: z.string(), question: z.string() }),
  z.object({ type: z.literal("confirm"), target: z.string(), slot: z.string(), value: z.string() }),
  z.object({ type: z.literal("land"), target: z.string(), slot: z.string(), value: z.string() }),
  z.object({ type: z.literal("leave_open"), target: z.string(), slot: z.string(), reason: z.string() }),
  z.object({ type: z.literal("note"), target: z.string(), slot: z.string(), note: z.string() }),
  z.object({ type: z.literal("done"), summary: z.string().optional() }),
]);

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResponse {
  content: string;
  model: string;
  usage?: unknown;
}

/** One chat completion. Injected so tests can run the interviewer without a network. */
export type ChatTransport = (messages: ChatMessage[]) => Promise<ChatResponse>;

export function adapterPrompt(reviewer: string): string {
  return [
    "You are running the interview skill above inside an evaluation harness, with a simulated stakeholder.",
    "You cannot run shell commands or steer a diagram. The harness runs `kb brief`, `kb land` and `kb project` for you.",
    `The reviewer email is already confirmed: ${reviewer}.`,
    "",
    "Reply with exactly one JSON object per turn, one of:",
    '  {"type":"brief"}                                              re-run kb brief (do it after every landed answer)',
    '  {"type":"ask","target":"<asserts>","slot":"<slot>","question":"<plain-language question>"}',
    '  {"type":"confirm","target":"<asserts>","slot":"<slot>","value":"<value you will record>"}   read back before landing',
    '  {"type":"land","target":"<asserts>","slot":"<slot>","value":"<value>"}                      only after a yes to that read-back',
    '  {"type":"leave_open","target":"<asserts>","slot":"<slot>","reason":"<why>"}                 the stakeholder does not know',
    '  {"type":"note","target":"<target>","slot":"<slot>","note":"<what they said>"}               for scan-owned questions',
    '  {"type":"done","summary":"<what was confirmed and what is open>"}',
    "",
    "Targets and slots come from the brief: `questions` (kb brief, landable) and `supplement.questions` (system_boundary and duplicate_name_group, which are scan-owned: ask them, then record the answer with note; never land them).",
    "Ask only about open questions. Never land a value the stakeholder did not give; if they don't know or hedge, use leave_open.",
    `Allowed values: purpose is one of ${vocabulary.purposes.join(", ")}; actor_kind is one of ${vocabulary.actorKinds.join(", ")};`,
    `data_categories is one or more W3C DPV, DPV-PD or dpx concepts (e.g. pd:EmailAddress, dpx:FullName), comma-separated, or ${vocabulary.uncategorisedDataCategory} when none fits;`,
    "in_scope is the stakeholder's own sentence. This replaces the category list in the skill text.",
    "",
    "The start observation names the session goal and its priority system, with its levels highest first. Ask the open questions in the order that priority system gives them for this project: what matters most to the goal first. When `goal.provisional` is true, no goal was set and the harness supplied a default.",
  ].join("\n");
}

function describeObservation(observation: Observation): string {
  if (observation.type === "start" || observation.type === "brief") {
    const { brief } = observation;
    return JSON.stringify({
      observation: observation.type,
      ...(observation.type === "start"
        ? {
            project: observation.projectName,
            goal: {
              id: observation.goal.id,
              title: observation.goal.title,
              priority_system: observation.goal.prioritySystem,
              levels: observation.goal.levels,
              provisional: observation.goal.provisional,
            },
          }
        : {}),
      brief_sha: brief.briefSha,
      questions: brief.questions.map((q) => ({ target: q.asserts, slot: q.slot, about: q.about })),
      supplement: { questions: brief.supplement.questions },
    });
  }
  return JSON.stringify({ observation: observation.type, ...observation });
}

/** The first JSON object in a reply, tolerating code fences or prose around it. */
export function parseAction(content: string): InterviewAction {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start === -1 || end < start) throw new Error("no JSON object in the reply");
  return actionSchema.parse(JSON.parse(content.slice(start, end + 1))) as InterviewAction;
}

export interface ModelInterviewerOptions {
  transport: ChatTransport;
  skillText: string;
  reviewer: string;
  /** Raw request/response log, one JSON line per model call. */
  logPath?: string;
  maxRetries?: number;
  name?: string;
}

export class ModelInterviewer implements Interviewer {
  readonly name: string;
  private readonly messages: ChatMessage[];

  constructor(private readonly options: ModelInterviewerOptions) {
    this.name = options.name ?? "model";
    this.messages = [{ role: "system", content: `${options.skillText}\n\n---\n\n${adapterPrompt(options.reviewer)}` }];
  }

  async next(observation: Observation): Promise<InterviewAction> {
    this.messages.push({ role: "user", content: describeObservation(observation) });
    const retries = this.options.maxRetries ?? 2;
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.options.transport(this.messages);
      this.log({ turn: this.messages.length, attempt, model: response.model, content: response.content, usage: response.usage });
      this.messages.push({ role: "assistant", content: response.content });
      try {
        return parseAction(response.content);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt >= retries) return { type: "done", summary: `stopped: unparseable action (${message})` };
        this.messages.push({ role: "user", content: JSON.stringify({ observation: "error", message: `Reply with one JSON action. ${message}` }) });
      }
    }
  }

  private log(entry: Record<string, unknown>): void {
    if (this.options.logPath) fs.appendFileSync(this.options.logPath, `${JSON.stringify(entry)}\n`);
  }
}

/** OpenAI-compatible chat completions (OPENAI_BASE_URL for other hosts). */
export function openAiTransport(options: { apiKey: string; model: string; baseUrl?: string; temperature?: number }): ChatTransport {
  const url = `${(options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`;
  return async (messages) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` },
      body: JSON.stringify({
        model: options.model,
        messages,
        response_format: { type: "json_object" },
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      }),
    });
    const payload = (await response.json()) as { model?: string; usage?: unknown; choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } };
    if (!response.ok) throw new Error(`chat completion failed (${response.status}): ${payload.error?.message ?? "unknown error"}`);
    return { content: payload.choices?.[0]?.message?.content ?? "", model: payload.model ?? options.model, usage: payload.usage };
  };
}
