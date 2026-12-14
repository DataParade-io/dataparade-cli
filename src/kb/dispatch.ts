import { z } from "zod";

import { argsValidator, commandName, type ArgValues, type KbCommandSpec, type KbResult } from "./command-spec";
import { KB_COMMANDS } from "./commands";
import { KbError } from "./kb-store";
import { SlotValueError } from "./slot-shapes";

/** A call to the single `kb` tool: the command words after `kb`, and flag names mapped to values. */
export interface KbToolInput {
  command: string;
  args?: Record<string, unknown>;
}

export interface KbToolOutput {
  /** The JSON object the CLI prints. */
  result: KbResult;
  /** The CLI's exit code: 1 whenever `result.ok` is false. */
  exitCode: 0 | 1;
}

export function findKbCommand(name: string): KbCommandSpec | undefined {
  return KB_COMMANDS.find((spec) => commandName(spec) === name.trim().split(/\s+/).join(" "));
}

export function errorResult(error: unknown): KbResult {
  const code = error instanceof KbError ? error.code : error instanceof SlotValueError ? "BAD_VALUE" : "ERROR";
  return { ok: false, code, error: error instanceof Error ? error.message : String(error) };
}

function output(result: KbResult): KbToolOutput {
  return { result, exitCode: result.ok ? 0 : 1 };
}

/**
 * Runs one kb command from the registry. The CLI calls this after parsing flags, and the hosted
 * MCP server's `kb` tool can call it with the tool input, so both give the same result.
 */
export async function callKbTool(input: KbToolInput): Promise<KbToolOutput> {
  const spec = typeof input?.command === "string" ? findKbCommand(input.command) : undefined;
  if (!spec) {
    const known = KB_COMMANDS.map(commandName).join(", ");
    return output({ ok: false, code: "UNKNOWN_COMMAND", error: `Unknown kb command '${String(input?.command)}'. Commands: ${known}.` });
  }
  const parsed = argsValidator(spec.args).safeParse(input.args ?? {});
  if (!parsed.success) {
    return output({ ok: false, code: "BAD_ARGS", error: `kb ${commandName(spec)}: ${z.prettifyError(parsed.error)}` });
  }
  try {
    return output(await spec.run(parsed.data as ArgValues<typeof spec.args>));
  } catch (error) {
    return output(errorResult(error));
  }
}

/** The text the CLI prints for a result; MCP hosts can use it as the tool's text content. */
export function formatKbResult(result: KbResult): string {
  return JSON.stringify(result, null, 2);
}
