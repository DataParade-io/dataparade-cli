import { z } from "zod";

/**
 * One `kb` command, defined once. The CLI builds its parser from these specs and every other
 * caller (the hosted MCP server's single `kb` tool) dispatches through `callKbTool`, so a command
 * added to the registry appears in both places with no extra code.
 */

/** A string flag: `--<name> <placeholder>`. */
export interface StringArgSpec {
  type: "string";
  description: string;
  /** The value name shown in help, e.g. `dir` for `--kb <dir>`. */
  placeholder: string;
  required?: boolean;
  default?: string;
}

/** A boolean switch: `--<name>`, true when given. */
export interface BooleanArgSpec {
  type: "boolean";
  description: string;
}

export type ArgSpec = StringArgSpec | BooleanArgSpec;

/**
 * Argument names are the CLI flag names without `--` (kebab-case, e.g. `dry-run`), so a tool call
 * spells arguments exactly as the CLI does. Key order is the order of the options in `--help`.
 */
export type ArgSpecs = Record<string, ArgSpec>;

type ArgValue<A extends ArgSpec> = A extends StringArgSpec
  ? A["required"] extends true
    ? string
    : A["default"] extends string
      ? string
      : string | undefined
  : boolean | undefined;

export type ArgValues<S extends ArgSpecs> = { [K in keyof S]: ArgValue<S[K]> };

/** What every kb command prints: one JSON object, with `ok: false` on failure. */
export type KbResult = { ok: boolean } & Record<string, unknown>;

export interface KbCommandSpec<S extends ArgSpecs = ArgSpecs> {
  /** Words after `kb`, e.g. `["brief"]`, or `["skills", "show"]` for a nested command. */
  path: readonly string[];
  description: string;
  args: S;
  /** True when the command never writes to the KB or the network, whatever its arguments. */
  readOnly: boolean;
  run(args: ArgValues<S>): KbResult | Promise<KbResult>;
}

/** Keeps each spec's argument types while collecting specs of different shapes in one list. */
export function defineKbCommand<S extends ArgSpecs>(spec: KbCommandSpec<S>): KbCommandSpec {
  return spec as unknown as KbCommandSpec;
}

export function stringArg<const O extends Omit<StringArgSpec, "type">>(options: O): O & { type: "string" } {
  return { type: "string", ...options };
}

export function booleanArg(description: string): BooleanArgSpec {
  return { type: "boolean", description };
}

/** The command's name in a tool call and in the manifest: its path joined by spaces. */
export function commandName(spec: Pick<KbCommandSpec, "path">): string {
  return spec.path.join(" ");
}

/** `--kb <dir>` or `--all`, as commander and `--help` spell it. */
export function flagOf(name: string, arg: ArgSpec): string {
  return arg.type === "string" ? `--${name} <${arg.placeholder}>` : `--${name}`;
}

/** Validates tool-call arguments and fills defaults; unknown names are refused. */
export function argsValidator(args: ArgSpecs): z.ZodType<Record<string, string | boolean | undefined>> {
  const shape: Record<string, z.ZodType> = {};
  for (const [name, arg] of Object.entries(args)) {
    if (arg.type === "boolean") shape[name] = z.boolean().optional();
    else if (arg.required) shape[name] = z.string();
    else if (arg.default !== undefined) shape[name] = z.string().default(arg.default);
    else shape[name] = z.string().optional();
  }
  return z.strictObject(shape) as unknown as z.ZodType<Record<string, string | boolean | undefined>>;
}

/** JSON Schema (draft 2020-12) for a command's arguments object. */
export function argsJsonSchema(args: ArgSpecs): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [name, arg] of Object.entries(args)) {
    if (arg.type === "boolean") {
      properties[name] = { type: "boolean", description: arg.description };
      continue;
    }
    properties[name] = {
      type: "string",
      description: arg.description,
      ...(arg.default !== undefined ? { default: arg.default } : {}),
    };
    if (arg.required) required.push(name);
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}
