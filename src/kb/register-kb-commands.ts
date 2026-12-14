import { Option, type Command } from "commander";

import { flagOf } from "./command-spec";
import { KB_COMMANDS } from "./commands";
import { callKbTool, formatKbResult } from "./dispatch";
import { KB_TOOL_NAME } from "./manifest";

/** Adds `kb` and every command in the registry to the CLI. All kb commands print one JSON object so agents can parse results. */
export function registerKbCommands(program: Command): void {
  const kb = program
    .command(KB_TOOL_NAME)
    .description("Knowledge base: interview briefs, confirmed answers (answers.json), and diagram projection");

  for (const spec of KB_COMMANDS) {
    let parent = kb;
    for (const word of spec.path.slice(0, -1)) {
      parent = parent.commands.find((c) => c.name() === word) ?? parent.command(word);
    }
    const command = parent.command(spec.path[spec.path.length - 1]).description(spec.description);
    const attributes: Array<[string, string]> = [];
    for (const [name, arg] of Object.entries(spec.args)) {
      const option = new Option(flagOf(name, arg), arg.description);
      if (arg.type === "string") {
        if (arg.default !== undefined) option.default(arg.default);
        if (arg.required) option.makeOptionMandatory();
      }
      command.addOption(option);
      attributes.push([name, option.attributeName()]);
    }
    command.action(async (options: Record<string, unknown>) => {
      const args = Object.fromEntries(attributes.filter(([, key]) => options[key] !== undefined).map(([name, key]) => [name, options[key]]));
      const { result, exitCode } = await callKbTool({ command: spec.path.join(" "), args });
      console.log(formatKbResult(result));
      if (exitCode !== 0) process.exitCode = exitCode;
    });
  }
}
