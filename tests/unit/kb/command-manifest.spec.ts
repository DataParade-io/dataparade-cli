import fs from "fs";
import path from "path";

import type { Command, Option } from "commander";

import { createProgram, run } from "../../../src/cli";
import { kbCommandManifest, KB_COMMANDS, type KbManifestCommand } from "../../../src/kb";

const MANIFEST_PATH = path.join(__dirname, "..", "..", "..", "kb-commands.manifest.json");

function kbCommand(): Command {
  const kb = createProgram().commands.find((c) => c.name() === "kb");
  if (!kb) throw new Error("the CLI has no kb command");
  return kb;
}

/** Leaf commands under `kb`, by the words after `kb`. */
function cliLeaves(command: Command, prefix: string[] = []): Map<string, Command> {
  const out = new Map<string, Command>();
  for (const child of command.commands) {
    const words = [...prefix, child.name()];
    if (child.commands.length > 0) for (const [name, leaf] of cliLeaves(child, words)) out.set(name, leaf);
    else out.set(words.join(" "), child);
  }
  return out;
}

function optionsOf(command: Command): Option[] {
  return command.options.filter((o) => o.long !== "--help");
}

describe("kb command manifest", () => {
  const manifest = kbCommandManifest();

  it("is the checked-in kb-commands.manifest.json (run `pnpm run kb:manifest` after changing a command)", () => {
    expect(JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"))).toEqual(manifest);
  });

  it("lists exactly the kb commands the CLI has, once each", () => {
    const names = manifest.commands.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...cliLeaves(kbCommand()).keys()].sort()).toEqual([...names].sort());
    expect(manifest.tool.input_schema).toMatchObject({ properties: { command: { enum: names } }, required: ["command"] });
    expect(names).toEqual(KB_COMMANDS.map((spec) => spec.path.join(" ")));
  });

  describe.each(manifest.commands.map((c) => [c.name, c] as [string, KbManifestCommand]))("kb %s", (name, entry) => {
    const cli = cliLeaves(kbCommand()).get(name)!;

    it("has the CLI's description and argv", () => {
      expect(entry.description).toBe(cli.description());
      expect(entry.argv).toEqual(["kb", ...name.split(" ")]);
    });

    it("has the CLI's flags, in --help order, with the same descriptions, defaults and required flags", () => {
      expect(
        entry.flags.map((f) => ({ flag: f.flag, description: f.description, required: f.required, default: f.default })),
      ).toEqual(
        optionsOf(cli).map((o) => ({
          flag: o.flags,
          description: o.description,
          required: o.mandatory,
          default: o.defaultValue as string | undefined,
        })),
      );
      expect(entry.flags.map((f) => `--${f.name}`)).toEqual(optionsOf(cli).map((o) => o.long));
      expect(entry.flags.map((f) => f.type)).toEqual(optionsOf(cli).map((o) => (o.required ? "string" : "boolean")));
    });

    it("describes the tool-call args as a closed JSON Schema object keyed by flag name", () => {
      const schema = entry.args_schema as { type: string; properties: Record<string, { type: string; default?: string }>; required?: string[]; additionalProperties: boolean };
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);
      expect(Object.keys(schema.properties)).toEqual(entry.flags.map((f) => f.name));
      expect(schema.required ?? []).toEqual(entry.flags.filter((f) => f.required).map((f) => f.name));
      for (const flag of entry.flags) {
        expect(schema.properties[flag.name]).toMatchObject({ type: flag.type, ...(flag.default !== undefined ? { default: flag.default } : {}) });
      }
    });
  });

  it("is what `kb commands` prints", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await run(["node", "dataparade", "kb", "commands"]);
      expect(JSON.parse(String(log.mock.calls[0][0]))).toEqual({ ok: true, ...manifest });
    } finally {
      log.mockRestore();
    }
  });
});
