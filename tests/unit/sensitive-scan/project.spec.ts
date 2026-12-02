import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLocalScanner } from '../../../src/sensitive-scan/process';
import { writeProjectSensitiveScan } from '../../../src/sensitive-scan/project';
import { scanOutputExcludes } from '../../../src/output/scan-output-excludes';

jest.mock('../../../src/sensitive-scan/process');

it('preserves a data-flow output named sensitive-findings.json', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'dataparade-sensitive-scan-')
  );
  try {
    const output = path.join(root, 'sensitive-findings.json');
    await fs.writeFile(output, 'existing data-flow artifact');
    await writeProjectSensitiveScan(
      output,
      {
        root,
        target: root,
        excludes: [],
        modelMode: 'off',
        enabled: false,
      },
      jest.fn()
    );
    expect(await fs.readFile(output, 'utf8')).toBe(
      'existing data-flow artifact'
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('keeps rule locations when the model is unavailable and scopes the input files', async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), 'dataparade-sensitive-scan-')
  );
  try {
    const output = path.join(root, '.dataparade');
    await fs.mkdir(output);
    await fs.writeFile(path.join(output, 'sensitive-findings.json'), '{}');
    await fs.writeFile(path.join(root, 'notes.txt'), 'synthetic test value');
    await fs.writeFile(path.join(root, 'exclude.txt'), 'excluded');
    await fs.writeFile(path.join(root, 'ignored.txt'), 'ignored');
    await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
    if (process.platform !== 'win32') {
      await fs.symlink(
        path.join(root, 'exclude.txt'),
        path.join(root, 'link.txt')
      );
    }
    const ids: string[] = [];
    jest
      .mocked(runLocalScanner)
      .mockImplementationOnce(async (_executable, _args, input) => {
        for await (const record of input!) ids.push(JSON.parse(record).id);
        return {
          code: 1,
          output: JSON.stringify({
            schemaVersion: 1,
            rules: { status: 'completed', findingCount: 1 },
            privacyFilter: {
              status: 'unavailable',
              reason: 'missing-dependencies',
            },
            findings: [
              {
                id: 'notes.txt',
                line: 1,
                start: 0,
                end: 20,
                rule: 'example-rule',
                kind: 'secret',
                finding_id: 'synthetic',
                value: 'synthetic test value',
              },
            ],
          }),
        };
      });
    const warn = jest.fn();
    await writeProjectSensitiveScan(
      path.join(output, 'dataflow.json'),
      {
        root,
        target: root,
        enabled: true,
        modelMode: 'auto',
        excludes: [
          ...scanOutputExcludes(root, path.join(output, 'dataflow.json')),
          'exclude.txt',
        ],
      },
      warn
    );
    expect(ids).toEqual(['.gitignore', 'notes.txt']);
    const outputText = await fs.readFile(
      path.join(output, 'sensitive-findings.json'),
      'utf8'
    );
    expect(outputText).not.toContain('synthetic test value');
    const report = JSON.parse(outputText);
    expect(report.findings).toEqual([
      expect.objectContaining({ file: 'notes.txt', line: 1 }),
    ]);
    expect(report.privacyFilter.status).toBe('unavailable');
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

describe('says why the sensitive scan did not run (DATAP-970)', () => {
  async function runSensitiveScanInEmptyProject(): Promise<{
    reasonsReported: string[];
    writtenReport: { reason?: string; rules: { status: string } };
  }> {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dataparade-sensitive-scan-'));
    try {
      const outputDirectory = path.join(projectRoot, '.dataparade');
      await fs.mkdir(outputDirectory);
      const reasonsReported: string[] = [];
      await writeProjectSensitiveScan(
        path.join(outputDirectory, 'dataflow.json'),
        { root: projectRoot, target: projectRoot, excludes: [], modelMode: 'off', enabled: true },
        jest.fn(),
        (reasonForPerson) => reasonsReported.push(reasonForPerson)
      );
      const writtenReport = JSON.parse(
        await fs.readFile(path.join(outputDirectory, 'sensitive-findings.json'), 'utf8')
      );
      return { reasonsReported, writtenReport };
    } finally {
      await fs.rm(projectRoot, { recursive: true, force: true });
    }
  }

  it('reports that LeftBlock is not installed when it cannot be started', async () => {
    jest
      .mocked(runLocalScanner)
      .mockRejectedValueOnce(Object.assign(new Error('spawn leftblock ENOENT'), { code: 'ENOENT' }));

    const { reasonsReported, writtenReport } = await runSensitiveScanInEmptyProject();

    expect(reasonsReported).toEqual(['LeftBlock was not found on your PATH (or at DATAPARADE_LEFTBLOCK).']);
    expect(writtenReport.reason).toBe(reasonsReported[0]);
    expect(writtenReport.rules.status).toBe('error');
  });

  it('points at Gitleaks when LeftBlock runs but its rules are unavailable', async () => {
    jest.mocked(runLocalScanner).mockResolvedValueOnce({
      code: 0,
      output: JSON.stringify({
        schemaVersion: 1,
        rules: { status: 'unavailable' },
        privacyFilter: { status: 'disabled' },
        findings: [],
      }),
    });

    const { reasonsReported } = await runSensitiveScanInEmptyProject();

    expect(reasonsReported).toEqual([
      'LeftBlock ran, but its secret rules could not run. Check that Gitleaks is installed.',
    ]);
  });

  it('reports nothing when the sensitive scan completes', async () => {
    jest.mocked(runLocalScanner).mockResolvedValueOnce({
      code: 0,
      output: JSON.stringify({
        schemaVersion: 1,
        rules: { status: 'completed', findingCount: 0 },
        privacyFilter: { status: 'disabled' },
        findings: [],
      }),
    });

    const { reasonsReported, writtenReport } = await runSensitiveScanInEmptyProject();

    expect(reasonsReported).toEqual([]);
    expect(writtenReport.reason).toBeUndefined();
  });
});
