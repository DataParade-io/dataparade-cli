import { KB_COMMANDS } from "./commands";
import { buildKbCommandManifest, type KbCommandManifest } from "./manifest";

export {
  argsJsonSchema,
  booleanArg,
  commandName,
  defineKbCommand,
  stringArg,
  type ArgSpec,
  type ArgSpecs,
  type ArgValues,
  type KbCommandSpec,
  type KbResult,
} from "./command-spec";
export { KB_COMMANDS } from "./commands";
export { callKbTool, findKbCommand, formatKbResult, type KbToolInput, type KbToolOutput } from "./dispatch";
export {
  buildKbCommandManifest,
  KB_MANIFEST_VERSION,
  KB_TOOL_NAME,
  type KbCommandManifest,
  type KbManifestCommand,
  type KbManifestFlag,
} from "./manifest";
export { registerKbCommands } from "./register-kb-commands";

/** The manifest of every kb command, as `dataparade kb commands` prints it (without `ok`). */
export function kbCommandManifest(): KbCommandManifest {
  return buildKbCommandManifest(KB_COMMANDS);
}
