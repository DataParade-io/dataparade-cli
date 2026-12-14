import { argsJsonSchema, commandName, flagOf, type KbCommandSpec } from "./command-spec";

export const KB_MANIFEST_VERSION = 1;
export const KB_TOOL_NAME = "kb";

export interface KbManifestFlag {
  /** The argument's name in a tool call: the flag without `--`. */
  name: string;
  /** How the CLI spells it, e.g. `--kb <dir>`. */
  flag: string;
  type: "string" | "boolean";
  required: boolean;
  default?: string;
  description: string;
}

export interface KbManifestCommand {
  /** What a tool call passes as `command`, e.g. `brief` or `skills show`. */
  name: string;
  /** CLI words before the flags, e.g. `["kb", "brief"]`. */
  argv: string[];
  description: string;
  read_only: boolean;
  /** JSON Schema of the `args` object a tool call passes. */
  args_schema: Record<string, unknown>;
  flags: KbManifestFlag[];
}

export interface KbCommandManifest {
  manifest_version: number;
  tool: { name: string; description: string; input_schema: Record<string, unknown> };
  commands: KbManifestCommand[];
}

/**
 * The machine-readable form of the registry: one tool, its input schema, and each command's
 * arguments as JSON Schema. `kb commands` prints it; `kb-commands.manifest.json` is a copy.
 */
export function buildKbCommandManifest(commands: readonly KbCommandSpec[]): KbCommandManifest {
  const names = commands.map(commandName);
  return {
    manifest_version: KB_MANIFEST_VERSION,
    tool: {
      name: KB_TOOL_NAME,
      description:
        "Run a dataPARADE knowledge-base command, exactly as `dataparade kb <command> --flag value` would. " +
        "`command` is the words after `kb`; `args` maps flag names without `--` to values (strings; true for switches). " +
        "Every command returns the JSON object the CLI prints, with `ok: false` and a `code` on failure. " +
        'Call {"command": "commands"} to list the commands and their arguments.',
      input_schema: {
        type: "object",
        properties: {
          command: { type: "string", enum: names, description: "The kb command, e.g. `brief`" },
          args: { type: "object", description: "Flag names without `--` mapped to values; see each command's args_schema" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
    commands: commands.map((spec) => ({
      name: commandName(spec),
      argv: [KB_TOOL_NAME, ...spec.path],
      description: spec.description,
      read_only: spec.readOnly,
      args_schema: argsJsonSchema(spec.args),
      flags: Object.entries(spec.args).map(([name, arg]) => ({
        name,
        flag: flagOf(name, arg),
        type: arg.type,
        required: arg.type === "string" && arg.required === true,
        ...(arg.type === "string" && arg.default !== undefined ? { default: arg.default } : {}),
        description: arg.description,
      })),
    })),
  };
}
