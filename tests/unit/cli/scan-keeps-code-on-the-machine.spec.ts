import fs from 'fs';
import os from 'os';
import path from 'path';
import { run } from '../../../src/cli';

const DISTINCTIVE_SOURCE_LINE =
  "const customerEmailAddress = request.body.customerEmailAddress;";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function isTelemetryRequest(requestUrl: string): boolean {
  return requestUrl.includes('/telemetry') || requestUrl.includes('/usage');
}

function listFilesRecursively(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFilesRecursively(entryPath) : [entryPath];
  });
}

describe('a scan keeps source code on the machine (DATAP-964, DATAP-965)', () => {
  let temporaryRoot: string;
  let projectDirectory: string;
  let outputDirectory: string;
  let dataflowOutputPath: string;
  let fetchMock: jest.Mock;
  let consoleSpies: jest.SpyInstance[];

  const printedOutput = (): string =>
    consoleSpies
      .flatMap((spy) => spy.mock.calls.map((call) => call.join(' ')))
      .join('\n');

  const nonTelemetryRequestUrls = (): string[] =>
    fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((requestUrl) => !isTelemetryRequest(requestUrl));

  beforeEach(() => {
    temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-scan-code-stays-local-'));
    projectDirectory = path.join(temporaryRoot, 'project');
    fs.mkdirSync(projectDirectory);
    fs.writeFileSync(
      path.join(projectDirectory, 'signup.ts'),
      [
        "import sendgrid from '@sendgrid/mail';",
        'export async function handler(request: { body: { customerEmailAddress: string } }) {',
        `  ${DISTINCTIVE_SOURCE_LINE}`,
        "  await sendgrid.send({ to: customerEmailAddress, from: 'team@example.com', subject: 'Welcome' });",
        "  return fetch('https://api.stripe.com/v1/customers', { method: 'POST', body: customerEmailAddress });",
        '}',
        '',
      ].join('\n')
    );
    outputDirectory = path.join(temporaryRoot, 'out');
    dataflowOutputPath = path.join(outputDirectory, 'dataflow.json');
    fetchMock = jest.fn(async (requestUrl: string) => {
      if (String(requestUrl).includes('/api/scans/cli/preview/files')) {
        return jsonResponse({ ok: true });
      }
      if (String(requestUrl).includes('/api/scans/cli/preview')) {
        return jsonResponse({ claimToken: 'claim-token', draftId: 'draft-id', appUrl: 'https://app.example.test' });
      }
      return jsonResponse({});
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    consoleSpies = [
      jest.spyOn(console, 'log').mockImplementation(() => {}),
      jest.spyOn(console, 'warn').mockImplementation(() => {}),
      jest.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    delete process.env.DATAPARADE_WORKSPACE_API_KEY;
    delete process.env.DATAPARADE_SKIP_AUTO_UPLOAD;
    delete process.env.SCAN_AI_INFERENCE;
    delete process.env.SCAN_HOSTED_INFER_PROXY_URL;
    process.exitCode = 0;
  });

  afterEach(() => {
    for (const spy of consoleSpies) spy.mockRestore();
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
    process.exitCode = 0;
  });

  it('with no flags and no key, runs no AI, uploads nothing and says how to upload', async () => {
    await run(['node', 'cli', 'scan', projectDirectory, '--output', dataflowOutputPath]);

    expect(process.exitCode ?? 0).toBe(0);
    expect(nonTelemetryRequestUrls()).toEqual([]);
    const output = printedOutput();
    expect(output).toContain('Nothing was uploaded.');
    expect(output).toContain('dataparade upload ');
    expect(output).toContain('Source code is never uploaded.');
  });

  it('writes no source line into dataflow.json, facts.json or data-items', async () => {
    await run(['node', 'cli', 'scan', projectDirectory, '--output', dataflowOutputPath]);

    const writtenScanFiles = listFilesRecursively(outputDirectory).filter((filePath) =>
      filePath.endsWith('.json')
    );
    expect(writtenScanFiles.some((filePath) => filePath.includes('data-items'))).toBe(true);
    for (const writtenScanFile of writtenScanFiles) {
      expect(fs.readFileSync(writtenScanFile, 'utf8')).not.toContain(DISTINCTIVE_SOURCE_LINE);
    }
  });

  it('with --upload, uploads an anonymous preview that carries no source line', async () => {
    await run(['node', 'cli', 'scan', projectDirectory, '--upload', '--output', dataflowOutputPath]);

    expect(process.exitCode ?? 0).toBe(0);
    const uploadRequests = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes('/api/scans/cli/preview')
    );
    expect(uploadRequests.length).toBeGreaterThan(0);
    for (const uploadRequest of uploadRequests) {
      const requestBody = String((uploadRequest[1] as { body?: unknown } | undefined)?.body ?? '');
      expect(requestBody).not.toContain(DISTINCTIVE_SOURCE_LINE);
      expect(requestBody).not.toContain('customerEmailAddress = request');
    }
    expect(nonTelemetryRequestUrls().some((requestUrl) => requestUrl.includes('/ai/'))).toBe(false);
  });
});
