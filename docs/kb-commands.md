# `kb` commands: one registry for the CLI and the MCP tool

Every `kb` command is defined once, in [`src/kb/commands.ts`](../src/kb/commands.ts). That one
registry drives three things:

- **The CLI parser.** `dataparade kb <command> --flag value`: `registerKbCommands` builds the
  commander tree, options, defaults and `--help` from the registry.
- **A single tool entry point.** `callKbTool({ command, args })` from `@dataparade/cli/kb` runs
  the same command and returns the same JSON object and exit code. The hosted MCP server
  (`DataParade-io/dataparade`, `backend/src/mcp`) can expose it as one tool named `kb`.
- **A machine-readable manifest.** [`kb-commands.manifest.json`](../kb-commands.manifest.json) is
  shipped in the npm package. `dataparade kb commands` and `{"command": "commands"}` print it.
  It has the tool's input schema and each command's arguments as JSON Schema.

This repository has no MCP server of its own; the MCP side lives in the monorepo.

## Commands

| Command | What it does |
| --- | --- |
| `brief` | Snapshot the KB as a brief: what is known, and the open interview questions in asking order |
| `land` | Land one confirmed answer in `answers.json`: an interview answer, or a reviewer's set/remove of a Fact |
| `migrate` | Import interview records from an old `ocsf-discoveries/` folder, or with `--fingerprints` fingerprint old answers |
| `project` | Project the KB into `diagram.json` for the viewer, optionally pushing it to open tabs |
| `commands` | Print the command manifest |

`kb brief` reads `facts.json`. On this branch `dataparade scan` does not write `facts.json` yet,
so build a KB with the 0.2.0 scan first:

```bash
npx @dataparade/cli@0.2.0 scan path/to/repo --no-ai-inference --skip-auto-upload -o my-kb/dataflow.json
```

## CLI and tool call, side by side

A tool call names the command by the words after `kb`. `args` uses the flag names without `--`,
spelled as on the CLI (`dry-run`, `skill-sha`, `project-name`). String flags take strings. A
switch such as `--all` is `true`. Omitted flags take the CLI's defaults.

| CLI | Tool call (`kb` tool input) |
| --- | --- |
| `dataparade kb brief --kb my-kb` | `{"command": "brief", "args": {"kb": "my-kb"}}` |
| `dataparade kb brief --kb my-kb --all` | `{"command": "brief", "args": {"kb": "my-kb", "all": true}}` |
| `dataparade kb land --kb my-kb --brief fbf4e69f… --target dp:a0/system --slot in_scope --value "Shop web, API and worker" --reviewer dev@example.com --evidence evidence/session.md --skill-sha aaaa… --dry-run` | `{"command": "land", "args": {"kb": "my-kb", "brief": "fbf4e69f…", "target": "dp:a0/system", "slot": "in_scope", "value": "Shop web, API and worker", "reviewer": "dev@example.com", "evidence": "evidence/session.md", "skill-sha": "aaaa…", "dry-run": true}}` |
| `dataparade kb land --kb my-kb --source review --target cmp_user --property actor_kind --value customer --reviewer dev@example.com` | `{"command": "land", "args": {"kb": "my-kb", "source": "review", "target": "cmp_user", "property": "actor_kind", "value": "customer", "reviewer": "dev@example.com"}}` |
| `dataparade kb migrate --kb my-kb --fingerprints --dry-run` | `{"command": "migrate", "args": {"kb": "my-kb", "fingerprints": true, "dry-run": true}}` |
| `dataparade kb project --kb my-kb --project-name "Acme Shop"` | `{"command": "project", "args": {"kb": "my-kb", "project-name": "Acme Shop"}}` |
| `dataparade kb commands` | `{"command": "commands"}` |

Both print, or return, the same JSON object. For example, `kb brief` on the synthetic
`acme-bookshop` fixture gives (questions trimmed):

```json
{
  "ok": true,
  "brief_sha": "fbf4e69f8925ebae098b1ab99517e81af1b2704d",
  "open_questions": 8,
  "answered": 0,
  "questions": [
    { "asserts": "dp:a0/system", "slot": "in_scope", "shape": "D2", "status": "unknown", "about": "What is the system, and what is in scope?" },
    { "asserts": "flow_b8143b476e34", "slot": "data_categories", "shape": "D7", "status": "unknown", "about": "What data goes from worker to Stripe?" }
  ]
}
```

Failures have `ok: false`, a `code` and an `error`, and the CLI exits 1. The tool returns
`exitCode: 1`. The same bad call gives the same object either way:

```json
{ "ok": false, "code": "BAD_ANSWER", "error": "--brief is required for an interview answer." }
```

The tool also checks its input before running a command. It refuses an unknown command
(`UNKNOWN_COMMAND`) and unknown, mistyped or missing arguments (`BAD_ARGS`). On the CLI,
commander reports these.

## Using it from an MCP host

```ts
import { callKbTool, formatKbResult, kbCommandManifest } from "@dataparade/cli/kb";

const manifest = kbCommandManifest();
// Register one tool: manifest.tool.name ("kb"), manifest.tool.description, manifest.tool.input_schema.

async function onKbToolCall(input: { command: string; args?: Record<string, unknown> }) {
  const { result, exitCode } = await callKbTool(input);
  return { content: [{ type: "text", text: formatKbResult(result) }], structuredContent: result, isError: exitCode !== 0 };
}
```

`formatKbResult` gives exactly the text the CLI prints. Paths in `args` (`kb`, `evidence`,
`from`) resolve against the host process's working directory, as they do for the CLI.

A host that does not run Node can read `@dataparade/cli/kb-commands.manifest.json`, or run
`npx @dataparade/cli kb commands`, and then run `npx @dataparade/cli <argv> --<name> <value>…` for
each call. `argv` and `flags[].flag` in the manifest give the exact CLI spelling.

## The manifest

```jsonc
{
  "manifest_version": 1,
  "tool": {
    "name": "kb",
    "description": "Run a dataPARADE knowledge-base command, exactly as `dataparade kb <command> --flag value` would. …",
    "input_schema": {
      "type": "object",
      "properties": {
        "command": { "type": "string", "enum": ["brief", "land", "migrate", "project", "commands"] },
        "args": { "type": "object" }
      },
      "required": ["command"],
      "additionalProperties": false
    }
  },
  "commands": [
    {
      "name": "brief",
      "argv": ["kb", "brief"],
      "description": "Snapshot the KB as a brief: …",
      "read_only": false,
      "args_schema": {
        "type": "object",
        "properties": {
          "kb": { "type": "string", "description": "Knowledge base directory (where scan wrote dataflow.json)", "default": ".dataparade" },
          "all": { "type": "boolean", "description": "Include already-answered questions in the printed list" }
        },
        "additionalProperties": false
      },
      "flags": [
        { "name": "kb", "flag": "--kb <dir>", "type": "string", "required": false, "default": ".dataparade", "description": "…" },
        { "name": "all", "flag": "--all", "type": "boolean", "required": false, "description": "…" }
      ]
    }
  ]
}
```

- `name` is what a tool call passes as `command`. It is the command's path after `kb`, joined by
  spaces, so a nested command is named like `skills show`.
- `args_schema` is JSON Schema (draft 2020-12) for `args`. `flags` lists the same arguments in
  `--help` order, with the CLI spelling.
- `read_only` is true only for commands that never write. `kb brief` writes the brief snapshot
  it returns, so it is false.

## Adding a command

Add one `defineKbCommand({ path, description, readOnly, args, run })` to `KB_COMMANDS` in
`src/kb/commands.ts`, then run `pnpm run kb:manifest`. `run` gets the parsed flags, keyed by
flag name. It returns the result object, or throws a `KbError` for an `ok: false` result. The
command is then on the CLI (`dataparade kb <path…>`), behind `callKbTool`, in `kb commands`
and in the manifest, with no MCP-specific code.

```ts
const next = defineKbCommand({
  path: ["next"],
  description: "Suggest the next interview topics for a goal",
  readOnly: true,
  args: {
    kb: stringArg({ placeholder: "dir", description: "Knowledge base directory", default: DEFAULT_KB_DIR }),
    goal: stringArg({ placeholder: "goal", description: "Session goal", required: true }),
    rerank: booleanArg("Re-rank the top slots with a model"),
  },
  run(args) {
    return { ok: true, goal: args.goal, suggestions: [] };
  },
});
```

`tests/unit/kb/command-manifest.spec.ts` fails while the checked-in manifest is out of date, or
if it disagrees with the commander tree. `tests/unit/kb/kb-cli-tool-parity.spec.ts` checks that
the CLI and `callKbTool` give the same output, exit code and KB files for the same command and
args.
