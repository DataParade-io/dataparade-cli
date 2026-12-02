import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as Sentry from "@sentry/node";

/** Same project as backend; override with SENTRY_DSN or disable with SCAN_SENTRY_ENABLED=false. */
const DEFAULT_SENTRY_DSN =
  "https://f0f0617fca41c8c537c50553fb9a8eac@o4510835264192512.ingest.us.sentry.io/4510835291455488";

export type ScanCliAiMode = "byok" | "platform" | "hosted_worker" | "none";

export type ReportScanCliErrorInput = {
  error: unknown;
  scanRoot?: string;
  jobId?: string;
  aiMode?: ScanCliAiMode;
  aiProvider?: string;
  failurePhase?: string;
  failureCode?: string;
  extra?: Record<string, unknown>;
};

let initialized = false;
let enabled = false;

function resolveDsn(): string | undefined {
  const explicitOff =
    process.env.SCAN_SENTRY_ENABLED?.trim().toLowerCase() === "false";
  if (explicitOff) return undefined;

  const fromEnv = process.env.SENTRY_DSN?.trim();
  if (fromEnv === "" || fromEnv?.toLowerCase() === "false") return undefined;
  if (fromEnv) return fromEnv;

  if (process.env.NODE_ENV === "test") return undefined;

  return DEFAULT_SENTRY_DSN;
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;

  const dsn = resolveDsn();
  if (!dsn) return;

  Sentry.init({
    dsn,
    environment:
      process.env.SENTRY_ENVIRONMENT?.trim() ||
      process.env.NODE_ENV ||
      "cli",
    tracesSampleRate: 0,
    sendDefaultPii: false,
  });
  enabled = true;
}

function toError(error: unknown, fallbackMessage: string): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string" && error.trim()) return new Error(error.trim());
  return new Error(fallbackMessage);
}

/**
 * Report a CLI scan failure to Sentry (BYOK, platform, or structural-only).
 * No-op when Sentry is disabled. Never throws.
 */
export async function reportScanCliError(
  input: ReportScanCliErrorInput,
): Promise<void> {
  try {
    ensureInitialized();
    if (!enabled) return;

    const err = toError(input.error, "CLI scan failed");

    Sentry.withScope((scope) => {
      scope.setTag("scan_process", "true");
      scope.setTag("scan_error_source", "cli");
      if (input.aiMode) scope.setTag("ai_mode", input.aiMode);
      if (input.aiProvider) scope.setTag("ai_provider", input.aiProvider);
      if (input.jobId) scope.setTag("scan_job_id", input.jobId);
      if (input.failurePhase) scope.setTag("failure_phase", input.failurePhase);
      if (input.failureCode) scope.setTag("failure_code", input.failureCode);
      if (input.scanRoot) scope.setExtra("scanRoot", input.scanRoot);
      if (input.extra) scope.setExtras(input.extra);
      Sentry.captureException(err);
    });

    await Sentry.flush(2000);
  } catch (reportErr) {
    const detail =
      reportErr instanceof Error ? reportErr.message : String(reportErr);
     
    console.warn(`[scan] failed to report error to Sentry: ${detail}`);
  }
}

const REPORT_ONCE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** @internal Exported for tests. */
export function reportOnceMarkerPath(key: string): string {
  const safeKey = key.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
  return path.join(os.tmpdir(), "dataparade-cli", `sentry-once-${safeKey}`);
}

/**
 * {@link reportScanCliError}, at most once per `key` per machine per 24 hours, so an
 * event that every scan would trigger (a retired default model) does not fill the
 * Sentry quota. Uses a marker file in the OS temp dir; if it cannot be read or
 * written, reports anyway. Never throws.
 */
export async function reportScanCliErrorOncePerDay(
  key: string,
  input: ReportScanCliErrorInput,
): Promise<void> {
  const marker = reportOnceMarkerPath(key);
  try {
    const stat = fs.statSync(marker);
    if (Date.now() - stat.mtimeMs < REPORT_ONCE_WINDOW_MS) return;
  } catch {
    // No marker yet (or unreadable): report.
  }
  await reportScanCliError(input);
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString());
  } catch {
    // Best effort: without a marker the next scan reports again.
  }
}

/** Flush pending Sentry events before process exit. */
export async function flushCliSentry(): Promise<void> {
  if (!enabled) return;
  try {
    await Sentry.flush(2000);
  } catch {
    // ignore
  }
}

/** @internal tests */
export function resetCliSentryForTests(): void {
  initialized = false;
  enabled = false;
}
