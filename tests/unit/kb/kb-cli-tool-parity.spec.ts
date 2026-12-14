import fs from "fs";
import os from "os";
import path from "path";

import { run } from "../../../src/cli";
import { writeKbBrief } from "../../../src/kb/brief";
import { landInterviewAnswer } from "../../../src/kb/land";
import { callKbTool, formatKbResult } from "../../../src/kb";
import { makeKbDir } from "../../helpers/facts-fixture";

const SKILL_SHA = "f".repeat(40);
const REVIEWER = "dev@example.com";
const EVIDENCE = "evidence/2026-10-09-session.md";

/** A KB with a scan, an evidence transcript, one answered question and a brief, all synthetic. */
function makeTemplateKb(): { dir: string; briefSha: string } {
  const paths = makeKbDir();
  fs.mkdirSync(paths.evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(paths.dir, EVIDENCE), "Q: What goes to Sendgrid?\nA: Customer email addresses, to send receipts.\n");
  const first = writeKbBrief(paths).sha;
  landInterviewAnswer(paths, {
    briefSha: first,
    target: "dp:a0/system",
    slot: "in_scope",
    value: "The shop's web app and API",
    reviewer: REVIEWER,
    evidence: EVIDENCE,
    skillSha: SKILL_SHA,
  });
  return { dir: paths.dir, briefSha: writeKbBrief(paths).sha };
}

function copyKb(template: string, name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kb-parity-${name}-`));
  fs.cpSync(template, dir, { recursive: true });
  return dir;
}

/** Leaves out what differs between two runs on equal KBs: the KB folder, answer ids and clock times. */
function normalize(text: string, kbDir: string): string {
  return text
    .split(kbDir)
    .join("<kb>")
    .replace(/ans_\d{8}T\d{6}_[0-9a-f]+/g, "ans_<id>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>");
}

/** `dataparade kb <argv>` in process: what it printed and its exit code. */
async function runCli(argv: string[]): Promise<{ text: string; exitCode: number }> {
  const log = jest.spyOn(console, "log").mockImplementation(() => {});
  const previous = process.exitCode;
  process.exitCode = undefined;
  try {
    await run(["node", "dataparade", "kb", ...argv]);
    return { text: log.mock.calls.map((call) => String(call[0])).join("\n"), exitCode: Number(process.exitCode ?? 0) };
  } finally {
    log.mockRestore();
    process.exitCode = previous;
  }
}

/** Tool-call args to CLI flags, the way a person would type them. */
function toArgv(command: string, args: Record<string, string | boolean>): string[] {
  const argv = command.split(" ");
  for (const [name, value] of Object.entries(args)) {
    if (value === true) argv.push(`--${name}`);
    else if (value !== false) argv.push(`--${name}`, value);
  }
  return argv;
}

describe("kb CLI and kb tool give the same output for the same command and args", () => {
  let template: { dir: string; briefSha: string };
  const made: string[] = [];
  beforeAll(() => {
    template = makeTemplateKb();
    made.push(template.dir);
  });
  afterAll(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  type Case = [string, string, (briefSha: string) => Record<string, string | boolean>];
  const interview = (briefSha: string) => ({
    brief: briefSha,
    target: "flow_mail",
    slot: "purpose",
    value: "service_provision",
    reviewer: REVIEWER,
    evidence: EVIDENCE,
    "skill-sha": SKILL_SHA,
  });
  const cases: Case[] = [
    ["brief", "brief", () => ({})],
    ["brief --all", "brief", () => ({ all: true })],
    ["land: interview answer", "land", (sha) => interview(sha)],
    ["land: interview answer, dry run", "land", (sha) => ({ ...interview(sha), "dry-run": true })],
    ["land: review set", "land", () => ({ source: "review", target: "cmp_user", property: "actor_kind", value: "customer", reviewer: REVIEWER })],
    ["land: unknown --source", "land", () => ({ source: "chat", target: "flow_mail", reviewer: REVIEWER })],
    ["land: interview answer without --brief", "land", (sha) => ({ ...interview(sha), brief: "" })],
    ["land: stale brief sha", "land", (sha) => ({ ...interview(sha), brief: "0".repeat(40) })],
    ["land: value outside the slot's vocabulary", "land", (sha) => ({ ...interview(sha), slot: "data_categories", value: "[1, 2]" })],
    ["migrate: nothing to migrate", "migrate", () => ({})],
    ["migrate --fingerprints --dry-run", "migrate", () => ({ fingerprints: true, "dry-run": true })],
    ["project", "project", () => ({})],
    ["project --project-name", "project", () => ({ "project-name": "Acme Shop" })],
    ["commands", "commands", () => ({})],
  ];

  it.each(cases)("%s", async (_label, command, argsFor) => {
    const args = Object.fromEntries(Object.entries(argsFor(template.briefSha)).filter(([, value]) => value !== ""));
    const cliKb = copyKb(template.dir, "cli");
    const toolKb = copyKb(template.dir, "tool");
    made.push(cliKb, toolKb);
    const withKb = (kb: string) => (command === "commands" ? args : { ...args, kb });

    const cli = await runCli(toArgv(command, withKb(cliKb)));
    const tool = await callKbTool({ command, args: withKb(toolKb) });

    expect(normalize(formatKbResult(tool.result), toolKb)).toBe(normalize(cli.text, cliKb));
    expect(tool.exitCode).toBe(cli.exitCode);
    expect(tool.exitCode).toBe(tool.result.ok ? 0 : 1);
    if (command !== "commands") {
      expect(normalize(fs.readdirSync(toolKb, { recursive: true }).sort().join("\n"), toolKb)).toBe(
        normalize(fs.readdirSync(cliKb, { recursive: true }).sort().join("\n"), cliKb),
      );
    }
  });

  it("covers both outcomes", async () => {
    const results = await Promise.all(
      cases.map(async ([, command, argsFor]) => {
        const kb = copyKb(template.dir, "outcome");
        made.push(kb);
        const args = Object.fromEntries(Object.entries(argsFor(template.briefSha)).filter(([, value]) => value !== ""));
        return (await callKbTool({ command, args: command === "commands" ? args : { ...args, kb } })).result.ok;
      }),
    );
    expect(results).toContain(true);
    expect(results).toContain(false);
  });
});

describe("kb tool input checks", () => {
  it("refuses an unknown command and names the known ones", async () => {
    const { result, exitCode } = await callKbTool({ command: "next" });
    expect(exitCode).toBe(1);
    expect(result).toMatchObject({ ok: false, code: "UNKNOWN_COMMAND" });
    expect(result.error).toContain("brief, land, migrate, project, commands");
  });

  it("refuses unknown args, wrong types and missing required args before running", async () => {
    for (const args of [{ kb: "/nonexistent", verbose: true }, { kb: 7 }, { reviewer: REVIEWER }]) {
      const command = "kb" in args ? "brief" : "land";
      const { result, exitCode } = await callKbTool({ command, args });
      expect(exitCode).toBe(1);
      expect(result).toMatchObject({ ok: false, code: "BAD_ARGS" });
    }
  });

  it("fills defaults the way the CLI does", async () => {
    const cwd = process.cwd();
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "kb-defaults-"));
    process.chdir(empty);
    try {
      const { result } = await callKbTool({ command: "brief" });
      expect(result).toMatchObject({ ok: false, code: "NO_KB" });
      expect(String(result.error)).toContain(path.join(fs.realpathSync(empty), ".dataparade"));
    } finally {
      process.chdir(cwd);
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
