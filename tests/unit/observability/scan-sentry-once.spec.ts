import fs from "node:fs";
import * as Sentry from "@sentry/node";
import {
  reportOnceMarkerPath,
  reportScanCliErrorOncePerDay,
  resetCliSentryForTests,
} from "../../../src/observability/scan-sentry";

jest.mock("@sentry/node", () => ({
  init: jest.fn(),
  withScope: jest.fn((fn: (scope: unknown) => void) =>
    fn({ setTag: jest.fn(), setExtra: jest.fn(), setExtras: jest.fn() }),
  ),
  captureException: jest.fn(),
  flush: jest.fn().mockResolvedValue(true),
}));

describe("reportScanCliErrorOncePerDay", () => {
  const key = `test-${process.pid}-${Date.now()}`;
  const previousDsn = process.env.SENTRY_DSN;

  beforeEach(() => {
    process.env.SENTRY_DSN = "https://public@example.ingest.sentry.io/1";
    resetCliSentryForTests();
    (Sentry.captureException as jest.Mock).mockClear();
    fs.rmSync(reportOnceMarkerPath(key), { force: true });
  });

  afterAll(() => {
    fs.rmSync(reportOnceMarkerPath(key), { force: true });
    if (previousDsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = previousDsn;
  });

  it("reports the first time and skips repeats within a day", async () => {
    await reportScanCliErrorOncePerDay(key, { error: "default model retired" });
    await reportScanCliErrorOncePerDay(key, { error: "default model retired" });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it("reports again once the marker is older than a day", async () => {
    await reportScanCliErrorOncePerDay(key, { error: "default model retired" });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    fs.utimesSync(reportOnceMarkerPath(key), old, old);
    await reportScanCliErrorOncePerDay(key, { error: "default model retired" });
    expect(Sentry.captureException).toHaveBeenCalledTimes(2);
  });
});
