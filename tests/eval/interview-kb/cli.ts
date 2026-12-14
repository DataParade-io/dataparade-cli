import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import path from "path";

import cliPin from "./cli-pin.json";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const PINNED_CLI_JS = path.join(REPO_ROOT, ".eval-cli", "node_modules", ...cliPin.package.split("/"), "dist", "bin", "cli.js");

/** The CLI the eval drives: DATAPARADE_CLI (a cli.js path), else the pinned install in .eval-cli/. */
export function resolveCliPath(): string {
  const override = process.env.DATAPARADE_CLI;
  if (override) {
    const resolved = path.resolve(override);
    if (!fs.existsSync(resolved)) throw new Error(`DATAPARADE_CLI points at ${resolved}, which does not exist`);
    return resolved;
  }
  return PINNED_CLI_JS;
}

/** Installs the pinned CLI unless DATAPARADE_CLI overrides it. */
export function ensureEvalCli(): string {
  const cliPath = resolveCliPath();
  if (!process.env.DATAPARADE_CLI) {
    execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts", "install-eval-cli.mjs")], { stdio: "inherit" });
  }
  if (!fs.existsSync(cliPath)) throw new Error(`CLI not found at ${cliPath}`);
  return cliPath;
}

export interface CliResult<T> {
  ok: boolean;
  json: T;
  stdout: string;
  stderr: string;
}

export class KbCli {
  readonly version: string;

  constructor(readonly cliPath: string) {
    this.version = this.raw(["--version"]).stdout.trim();
  }

  private raw(args: string[], cwd?: string) {
    const result = spawnSync(process.execPath, [this.cliPath, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, DATAPARADE_SKIP_AUTO_UPLOAD: "1", SCAN_AI_INFERENCE: "false" },
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  }

  /** `kb` commands print one JSON object; a refusal is `ok: false` with a code. */
  private kb<T>(args: string[]): CliResult<T> {
    const { stdout, stderr } = this.raw(["kb", ...args]);
    const start = stdout.indexOf("{");
    if (start === -1) throw new Error(`kb ${args[0]} printed no JSON.\nstdout: ${stdout}\nstderr: ${stderr}`);
    const json = JSON.parse(stdout.slice(start)) as T & { ok?: boolean };
    return { ok: json.ok === true, json, stdout, stderr };
  }

  /** A local, deterministic scan: no AI inference, no upload, no secret scan. */
  scan(projectDir: string, kbDir: string, projectName: string): void {
    const { status, stdout, stderr } = this.raw([
      "scan",
      projectDir,
      "--no-ai-inference",
      "--skip-auto-upload",
      "--no-sensitive-scan",
      "--project-name",
      projectName,
      "-o",
      path.join(kbDir, "dataflow.json"),
    ]);
    if (status !== 0 || !fs.existsSync(path.join(kbDir, "facts.json"))) {
      throw new Error(`scan failed (exit ${status}).\nstdout: ${stdout}\nstderr: ${stderr}`);
    }
  }

  brief(kbDir: string, all = false): CliResult<BriefOutput> {
    return this.kb<BriefOutput>(["brief", "--kb", kbDir, ...(all ? ["--all"] : [])]);
  }

  land(kbDir: string, input: LandInput): CliResult<LandOutput> {
    return this.kb<LandOutput>([
      "land",
      "--kb",
      kbDir,
      "--brief",
      input.briefSha,
      "--target",
      input.target,
      "--slot",
      input.slot,
      "--value",
      input.value,
      "--reviewer",
      input.reviewer,
      "--evidence",
      input.evidence,
      "--skill-sha",
      input.skillSha,
      ...(input.dryRun ? ["--dry-run"] : []),
    ]);
  }

  project(kbDir: string): CliResult<ProjectOutput> {
    return this.kb<ProjectOutput>(["project", "--kb", kbDir]);
  }
}

export interface BriefQuestion {
  asserts: string;
  slot: string;
  shape: string;
  status: "unknown" | "answered";
  about: string;
}

export interface BriefOutput {
  ok: boolean;
  brief_sha: string;
  brief_path: string;
  open_questions: number;
  answered: number;
  orphaned_answers: number;
  questions: BriefQuestion[];
  code?: string;
  error?: string;
}

export interface LandInput {
  briefSha: string;
  target: string;
  slot: string;
  value: string;
  reviewer: string;
  /** Relative to the KB dir. */
  evidence: string;
  skillSha: string;
  dryRun?: boolean;
}

export interface LandOutput {
  ok: boolean;
  id?: string;
  answer?: { value: unknown; factId: string; property?: string };
  supersedes?: string | null;
  code?: string;
  error?: string;
}

export interface ProjectOutput {
  ok: boolean;
  diagram_path: string;
  nodes: number;
  edges: number;
  code?: string;
  error?: string;
}
