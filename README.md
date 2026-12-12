# dataPARADE CLI

The **dataPARADE CLI** (`@dataparade/cli`) scans a codebase and produces a **`dataflow.json`** file you can import into the DataParade web app. It runs a structural pipeline (ingest → analyzers → classifier → data-flow detector → graph mapping) and writes a JSON wrapper containing a `DiagramGraphJson` plus scan metadata.

- **Primary command**: `scan <path>`
- **Supported languages**: TypeScript, JavaScript, Python, Go, Java, Kotlin, C++, C#/.NET, Terraform
- **License**: Apache-2.0 — see [`LICENSE`](./LICENSE). Source: [DataParade-io/dataparade-cli](https://github.com/DataParade-io/dataparade-cli)

**Full documentation:** [app.dataparade.io/docs/cli-import-and-zip](https://app.dataparade.io/docs/cli-import-and-zip)

---

## Quick start

Install the CLI and check that it runs:

```bash
npm install -g @dataparade/cli
dataparade --help
```

Then scan your project from its root folder:

```bash
dataparade scan .
```

A scan reads the source and config files under the folder (skipping dependencies, build output and anything in `.gitignore`) and writes the result to `.dataparade/`. It uploads nothing unless a workspace key is set or you pass `--upload`, and source code is never uploaded. AI inference, which sends source files to a model, is off unless you pass `--ai-inference`.

**What to expect:**

- In a TTY: brand header, staged progress (spinner → checkmarks), a short **What we found** summary (routes, databases, outbound services), and a clear next-step note.
- In CI / non-TTY (or with `NO_COLOR`): the same content as plain logs — no spinners or ANSI.
- On success: `[scan] dataflow.json written to /absolute/path/to/dataflow.json` (always printed for scripts/tests).
- With `--ai-inference`, if AI enrichment cannot start (no network, anonymous per-IP limit, server error), the CLI prints `AI enrichment unavailable (<reason>); continuing with a structural scan.` and still writes the output.
- When the scan uploads: `[scan] Preview ready: <URL>` (plus a friendly next-step note with the same URL). When it does not, the next-step note prints the `dataparade upload` command.
- By default, the output goes to a **`.dataparade/`** folder in the current working directory (override the path of `dataflow.json` with `-o` / `--output`; the other files sit next to it).

```bash
dataparade scan path/to/your/project --output scan-my-project-dataflow.json
```

List commands and options: `dataparade --help` and `dataparade scan --help`.

## Sensitive information scans

`dataparade scan <path>` runs LeftBlock alongside the data-flow scan. Install
[Gitleaks](https://github.com/gitleaks/gitleaks#installing) and a
[LeftBlock](https://github.com/DataParade-io/LeftBlock) version with
`leftblock scan --format report` on your `PATH`. To use a separate Python
environment, set `DATAPARADE_LEFTBLOCK` to its LeftBlock executable.

The integration was tested with Gitleaks 8.30.1. For a development build,
install the tested LeftBlock revision in a separate environment so it does
not replace the LeftBlock executable used by Git hooks:

```sh
python3 -m venv ~/.local/share/dataparade/leftblock
~/.local/share/dataparade/leftblock/bin/pip install \
  'leftblock @ git+https://github.com/DataParade-io/LeftBlock.git@1b87eeb0f3a2cc142cac25046a3fb0ddd57808cc'
export DATAPARADE_LEFTBLOCK="$HOME/.local/share/dataparade/leftblock/bin/leftblock"
```

The local `sensitive-findings.json` file reports findings and the status of
each pass. DataParade does not upload this file. The scan does not sanitize the
existing data-flow artifacts. Findings do not change the project scan's exit
code. If the rule scan cannot run, DataParade warns and continues.

LeftBlock scans UTF-8 project files within the scan path, including supported
source, configuration, and documentation files. The project scan honors
`--exclude`, the scan configuration, and repository ignore rules. It skips
symbolic links, hidden directories, generated files, dependencies, output files,
and the scanner's default exclusions, including `.env` files. The report records
the 1 MiB file and 64 MiB scan limits if they affect coverage.

Both sensitive information scans try Privacy Filter only when its files and
dependencies are available locally. Follow LeftBlock's model setup instructions
to prepare it. If the model cannot run, DataParade warns and keeps the rule
findings. Use `--privacy-filter off` for a rules-only scan. Use
`--no-sensitive-scan` on the project command to skip both passes.

Install a [BotSpy](https://github.com/DataParade-io/BotSpy) version with
`botspy privacy-audit` to scan coding sessions. DataParade uses `botspy` from
`PATH`, or the executable set in `DATAPARADE_BOTSPY`.

```sh
dataparade sessions scan                                  # this project, last 7 days
dataparade sessions scan ./service --source claude_code --since 24h
dataparade sessions scan --source codex --session SESSION_ID
dataparade sessions scan --all --since 24h --format json --fail-on-findings
```

The session scan reads local agent histories. It does not create a transcript
index or send session data to a remote service. It reports source coverage and
finding locations without matched values. Output goes to stdout and warnings go
to stderr. A completed audit exits 0, or 1 with `--fail-on-findings` when it finds
sensitive information. An incomplete audit exits 2. An unavailable model alone
does not change the exit code.

---

## Upload to dashboard

With a workspace API key, a scan uploads `dataflow.json` and the Facts next to it when it finishes. Without a key, it uploads only with `--upload` or a later `dataparade upload`. Uploads keep file paths and line numbers but no source lines. This creates an **import preview draft** in the web app — not a finished assessment.

- **With a workspace API key** (`DATAPARADE_WORKSPACE_API_KEY` from **Workspace → Access keys**): prints a dashboard link (`?importDraft=`) for that workspace.
- **Without a workspace key**: prints a sign-up link (`/preview/cli/<token>`). Create an account to open **Preview & Edit** on your dashboard.
- With a key, opt out: `--skip-auto-upload` or `DATAPARADE_SKIP_AUTO_UPLOAD=true`
- With a workspace API key, an upload does **not** use scan quota.
- Without a key, uploads count toward a small per-IP limit on anonymous scans. A scan with `--ai-inference` counts once, when its AI session starts, and its upload does not count again. A scan with `--upload`, or a separate `dataparade upload`, counts once when it uploads. When the limit is reached, the scan still writes `.dataparade/`; set `DATAPARADE_WORKSPACE_API_KEY` and run `dataparade upload .dataparade/dataflow.json`.
- If the upload fails, the scan output stays on disk and the CLI prints the `dataparade upload` command to retry.

```bash
npx @dataparade/cli upload .dataparade/dataflow.json --project-name "My service"
```

**Full guide:** [Upload to dashboard](https://app.dataparade.io/docs/cli-import-and-zip/upload)

---

## Output: `.dataparade/`

By default, a scan writes these files to `./.dataparade/`:

| File | What it is |
| --- | --- |
| `dataflow.json` | The diagram the web app imports: a wrapper with `schemaVersion`, `graph` (`DiagramGraphJson`: nodes, edges, viewport) and `metadata` (files scanned, duration, C4 `hierarchy`, etc.). |
| `facts.json` | What the latest scan found: components, data flows, data items (with groups) and the links between them. Replaced on every scan. |
| `threat-model.json` | STRIDE threat categories for each component and data flow, with the status the scan's rules give and a separate status a person can set. A rescan keeps the person-set status. |
| `provenance.jsonld` | Where every Fact and answer came from, as a [W3C PROV-O](https://www.w3.org/TR/prov-o/) graph in JSON-LD: the scan, the commit, the lines of code each Fact was derived from, and who gave each answer. Rebuilt from the other files. |
| `data-items/<name>.json` | One file per data item, with every place it occurs in the code. |
| `graphify.json` | The code-structure graph from [Graphify](https://github.com/Graphify-Labs/graphify), when it is installed. |
| `answers.json` | People's decisions (interview answers, reviews). A scan never writes or changes it. |

`-o` / `--output` is the path of `dataflow.json`; the other files go in the same folder. Scans skip this folder, so rescanning does not read old output. Committing `.dataparade/` is optional: DataParade keeps uploaded scans and answers by commit. The scan files can be regenerated; `answers.json` holds people's decisions, so keep it if you do not upload.

Graphify's cache lives outside the output, in `~/.cache/dataparade/graphify/` (set `DATAPARADE_CACHE_DIR` to move it).

Interview and review commands work on this folder:

```bash
npx @dataparade/cli kb brief                 # open interview questions
npx @dataparade/cli kb land ...              # save a confirmed answer to answers.json
npx @dataparade/cli kb migrate               # import answers from an old ocsf-discoveries/ folder
npx @dataparade/cli export ocsf --out ocsf   # write OCSF records from facts + answers
```

List the STRIDE threats of the latest scan without scanning again:

```bash
npx @dataparade/cli threats                          # text, grouped by element, counts first
npx @dataparade/cli threats --status open,unknown    # only these statuses
npx @dataparade/cli threats --category S,Tampering   # by category id or name
npx @dataparade/cli threats --json                   # or --markdown
npx @dataparade/cli export threats --out threats.csv  # one row per threat, CSV or JSON (by extension or --format)
```

The path argument (default: the current folder) can be the output folder, a file in it, or a repository with a `.dataparade/` folder.

Formats, and how answers apply: [docs/cli/scan-output.md](../docs/cli/scan-output.md).

- The `graph` section of `dataflow.json` is compatible with the DataParade import flow
- Most node properties are emitted with `null` defaults; only a subset are filled from code patterns — complete the rest in Preview & Edit

**Full guide:** [Output and results](https://app.dataparade.io/docs/cli-import-and-zip/output)

---

## Troubleshooting

**The scan stops with `FATAL ERROR: ... JavaScript heap out of memory`.** Node ran out of memory on a very large tree. At the start of each scan the CLI prints how many files it will read and, for a large tree, names the biggest folders. Skip folders that hold no application code, and if needed give Node more memory:

```bash
dataparade scan . --exclude 'public/**' 'generated/**'
NODE_OPTIONS=--max-old-space-size=8192 dataparade scan .
```

Dependencies, build output and anything in `.gitignore` are skipped already.

---

## Documentation

| Topic                    | Link                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| CLI hub (all topics)     | [CLI Run and Export](https://app.dataparade.io/docs/cli-import-and-zip)                          |
| Scan arguments & flags   | [Scan arguments](https://app.dataparade.io/docs/cli-import-and-zip/scan-arguments)               |
| `dataparade.config.json` | [Config file](https://app.dataparade.io/docs/cli-import-and-zip/config-file)                     |
| Environment variables    | [Environment variables](https://app.dataparade.io/docs/cli-import-and-zip/environment-variables) |
| AI inference             | [AI inference](https://app.dataparade.io/docs/cli-import-and-zip/ai-inference)                   |
| Scan patterns (YAML)     | [Scan patterns](https://app.dataparade.io/docs/cli-import-and-zip/scan-patterns)                 |

---

## License

Apache-2.0 · Source: [github.com/DataParade-io/dataparade-cli](https://github.com/DataParade-io/dataparade-cli)
