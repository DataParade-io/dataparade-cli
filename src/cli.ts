import './config/load-cli-env';
import pathModule from 'path';
import { Command, Option } from 'commander';
import { randomUUID } from 'crypto';

import pkg from '../package.json';

import type { DiagramGraphJsonSchema } from './core/schema';
import { buildDataflowWrapper, writeDataflowJson } from './output/json';
import { detectGitContext } from './output/git-context';
import {
  buildScanHierarchy,
  prepareScanKnowledge,
  writeScanFacts,
  writeScanProvenance,
  writeScanThreatModel,
} from './output/write-scan-knowledge';
import { DEFAULT_DATAFLOW_OUTPUT, resolveOutputLayout } from './facts/layout';
import { registerKbCommands } from './kb/register-kb-commands';
import { registerDiffCommand } from './diff/register-diff-command';
import { buildScanStamps, findCliPackageRoot, readGitBranch, readGitStamps, scannerBuildInfo } from './facts/scan-stamps';
import { registerExportCommands } from './export/register-export-commands';
import { registerThreatsCommand } from './threat-model/register-threats-command';
import { scanOutputExcludes } from './output/scan-output-excludes';
import {
  gitContextSchema,
  type GitContextSchema,
} from './core/schema/dataflow-wrapper.schema';
import { resolveSkipAutoUpload } from './config/upload-env';
import { collectScanUploadFiles } from './upload/collect-scan-sidecars';
import { AI_PROVIDER_IDS, type AiProviderId } from './ai-enrichment/types';
import type { CliConfigFlags } from './config/types';
import { parseAiInferenceScope } from './config/inference-scope';
import { redactScanConfigurationForDisplay } from './config/redact';
import { resolveScanConfiguration } from './config/resolve';
import { clearUnsetScannerAiDefaults } from './config/scanner-ai-defaults';
import { providerDisplayName } from './ai-enrichment/providers/presets';
import {
  detectByokProviderFromKey,
  MISSING_BYOK_PROVIDER_MESSAGE,
} from './config/detect-byok-provider';
import {
  resolveWorkspaceApiKey,
  setScanAiDebugSuppressed,
} from './config/scan-env';
import { resolveAiMode } from './config/validate-scan-ai';
import {
  reportScanCliError,
  reportScanCliErrorOncePerDay,
  type ScanCliAiMode,
} from './observability/scan-sentry';
import {
  describeThrownError,
  describeUnavailableReason,
} from './platform-api/fetch-failure';
import { reportCliUsageEvent } from './platform-api/telemetry-client';
import {
  summarizeScanErrors,
  truncateFailureMessage,
  type CliScanFailureReport,
} from './platform-api/cli-scan-failure-report';
import { validateScanConfiguration } from './core/schema/scan-config.schema';
import type { AiInferenceProposalDetail } from './core/types';
import { resolveScanFilesystemEntry } from '@dataparade/scanner';
import {
  installCliScanInterruptHandlers,
  type CliScanQuotaCompletionStatus,
} from './cli/scan-interrupt-handlers';
import {
  createScanProgressRenderer,
  type ScanProgressRenderer,
  type ScanUploadFailure,
} from './ui/scan-progress-renderer';
import { writeProjectSensitiveScan } from './sensitive-scan/project';
import type { ModelMode } from './sensitive-scan/report';
import { registerSessionScan } from './sensitive-scan/sessions';

/** The full scanner commit the CLI pins (devDependency `github:...#<sha>`). */
function scannerCommitFromPackage(): string {
  const scannerPackage = ['@dataparade', 'scanner'].join('/');
  const spec = (pkg.devDependencies as Record<string, string> | undefined)?.[scannerPackage];
  return spec?.split('#')[1] ?? 'unknown';
}

/** The scanner is vendored into the CLI; its version is the commit the CLI depends on. */
function scannerVersionFromPackage(): string {
  // Built from parts: the vendor step rewrites the scanner's package name in string literals.
  const scannerPackage = ['@dataparade', 'scanner'].join('/');
  const spec = (pkg.devDependencies as Record<string, string> | undefined)?.[
    scannerPackage
  ];
  if (!spec) return 'unknown';
  const ref = spec.split('#')[1];
  return ref ? ref.slice(0, 12) : spec;
}

function formatEvidence(detail: AiInferenceProposalDetail): string {
  const evidence = detail.evidence;
  if (!evidence || evidence.length === 0) {
    return 'none';
  }
  const head = evidence[0];
  const first =
    head != null
      ? `${head.filePath}:${head.startLine}-${head.endLine} (${head.reason})`
      : 'none';
  return evidence.length === 1
    ? first
    : `${first}; +${evidence.length - 1} more`;
}

function formatProposalTarget(detail: AiInferenceProposalDetail): string {
  if (detail.kind === 'component_patch' && detail.targetComponentId) {
    return `component:${detail.targetComponentId}`;
  }
  if (detail.targetFlowId) return `flow:${detail.targetFlowId}`;
  if (detail.sourceComponentId && detail.targetFlowComponentId) {
    return `flow:${detail.sourceComponentId}->${detail.targetFlowComponentId}`;
  }
  return 'unknown';
}

function formatAiInferenceVerbose(
  details: AiInferenceProposalDetail[]
): string[] {
  if (details.length === 0) {
    return ['[scan] ai-inference details: no proposals generated'];
  }

  const lines = ['[scan] ai-inference details:'];
  for (const detail of details) {
    const status =
      detail.status === 'applied'
        ? 'applied'
        : `rejected (${detail.rejectionReason})`;
    const confidence = detail.confidence.toFixed(2);
    lines.push(
      `[scan]   - ${detail.id}: ${status} | ${detail.source} | ${detail.kind} | target=${formatProposalTarget(detail)} | confidence=${confidence} (${detail.confidenceBand})`,
      `[scan]       candidate=${detail.candidateType} agent=${detail.agent} provider=${detail.provider}/${detail.model}`,
      `[scan]       evidence=${formatEvidence(detail)}`
    );
    if (
      detail.status === 'applied' &&
      detail.propertyChanges &&
      detail.propertyChanges.length
    ) {
      const formatted = detail.propertyChanges.map((change) => {
        const from = JSON.stringify(change.from);
        const to = JSON.stringify(change.to);
        return `${change.key}: ${from} -> ${to}`;
      });
      for (const line of formatted) {
        lines.push(`[scan]       changes=${line}`);
      }
    }
  }
  return lines;
}

/** Retry command and advice shown when the scan's auto-upload fails. */
export function describeAutoUploadFailure(
  uploadError: unknown,
  dataflowOutputPath: string,
  hasWorkspaceApiKey: boolean
): ScanUploadFailure {
  const status =
    uploadError && typeof uploadError === 'object' && 'status' in uploadError
      ? (uploadError as { status?: unknown }).status
      : undefined;
  const message = uploadError instanceof Error ? uploadError.message : '';
  const rateLimited =
    status === 429 || /too many anonymous cli scans/i.test(message);
  return {
    reason: describeUnavailableReason(uploadError),
    retryCommand: formatUploadCommandForDataflowPath(dataflowOutputPath),
    hint:
      rateLimited && !hasWorkspaceApiKey
        ? 'Anonymous uploads are limited per IP address. To avoid the limit, set DATAPARADE_WORKSPACE_API_KEY (from Workspace → Access keys in DataParade) and run the upload again.'
        : undefined,
  };
}

export function formatUploadCommandForDataflowPath(dataflowOutputPath: string): string {
  const relative = pathModule.relative(process.cwd(), dataflowOutputPath);
  const target =
    relative && !relative.startsWith('..') ? relative : dataflowOutputPath;
  const quoted = /\s/.test(target) ? `"${target}"` : target;
  return `dataparade upload ${quoted}`;
}

export function shouldUploadAfterScan(uploadDecisionInputs: {
  hasWorkspaceApiKey: boolean;
  uploadRequestedByFlag: boolean;
  skipAutoUploadRequested: boolean;
}): boolean {
  if (uploadDecisionInputs.skipAutoUploadRequested) return false;
  return uploadDecisionInputs.hasWorkspaceApiKey || uploadDecisionInputs.uploadRequestedByFlag;
}

function formatUsd(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'n/a';
  return `$${value.toFixed(6)}`;
}

function createProgram(): Command {
  const program = new Command();

  program
    .name('dataparade')
    .description('DataParade CLI - scan codebases for data flow components')
    .version(pkg.version);

  program
    .command('scan <path>')
    .description(
      'Scan a directory (or a single supported source file) for data flow components'
    )
    .option(
      '-o, --output <file>',
      `Write dataflow.json to the given file; facts.json, data-items/ and graphify.json go next to it (default: ./${DEFAULT_DATAFLOW_OUTPUT})`
    )
    .option(
      '--exclude <pattern...>',
      'One or more glob patterns to exclude from scanning'
    )
    .option('--no-sensitive-scan', 'Skip the local LeftBlock rules and Privacy Filter')
    .addOption(new Option('--privacy-filter <mode>', 'Use the local Privacy Filter when available')
      .choices(['auto', 'off']).default('auto'))
    .option(
      '--minimum-confidence <number>',
      'Minimum confidence (0-1) for including detections'
    )
    .option(
      '--language <language...>',
      'Limit scanning to specific languages (e.g. typescript, javascript, python, go, java, kotlin, cpp, csharp, terraform)'
    )
    .option(
      '--project-name <name>',
      'Override the inferred project name used for the application asset'
    )
    .option(
      '--deep-analysis',
      'Enable deeper, potentially slower structural analysis where supported'
    )
    .option(
      '--terraform-json <path>',
      'Merge resource addresses from a saved `terraform show -json` file (absolute or relative to scan root)'
    )
    .option(
      '--terraform-plan <path>',
      'Merge addresses by running `terraform show -json <path>` from the scan root (path relative to scan root; requires terraform on PATH)'
    )
    .option(
      '--terraform-stack-section-path-depth <n>',
      'Register Terraform stack directories as service sections when their path has exactly N segments (e.g. 4 for packages/foo/k8s/terraform)'
    )
    .option(
      '--no-terraform-stack-section-auto',
      'Do not infer terraformStackSectionPathDepth from .tf layout when depth is unset'
    )
    .option(
      '--monorepo-package-section-path-depth <n>',
      'Workspace package section depth (max 3): primary packages and rollup use N POSIX path segments (e.g. 3 for packages/twenty-apps/hello)'
    )
    .option(
      '--no-monorepo-package-section-auto',
      'Do not infer monorepoPackageSectionPathDepth from package.json layout when depth is unset'
    )
    .option(
      '--ai-inference',
      'Send files to an AI model to fill in more properties (default: off; SCAN_AI_INFERENCE=true also enables)'
    )
    .option('--no-ai-inference', 'Do not run AI inference (the default)')
    .option(
      '--ai-provider <provider>',
      `AI provider: ${AI_PROVIDER_IDS.join('|')}`
    )
    .option('--ai-model <model>', 'Model name for AI inference')
    .option('--ai-endpoint <url>', 'Override provider endpoint URL')
    .option('--ai-temperature <number>', 'Sampling temperature for model calls')
    .option('--ai-max-tokens <number>', 'Max tokens per inference call')
    .option('--ai-max-calls <number>', 'Max model calls for a scan')
    .option('--ai-budget-tokens <number>', 'Total token budget for inference')
    .option(
      '--ai-max-candidates-per-agent <number>',
      'Max inference queue items per agent (0 = no cap; default from config: 25)'
    )
    .option(
      '--ai-inference-scope <scope>',
      'default | third_party_only — third_party_only runs AI enrichment only on every third-party node'
    )
    .option(
      '--ai-verbose',
      'Print per-proposal AI inference details (applied/rejected + evidence)'
    )
    .option(
      '--workspace-api-key <key>',
      'DataParade workspace API key (platform AI + quota; env: DATAPARADE_WORKSPACE_API_KEY)'
    )
    .option('--api-key <key>', '(deprecated) alias for --workspace-api-key')
    .option(
      '--byok-provider <provider>',
      `BYOK LLM provider when using your own API key: ${AI_PROVIDER_IDS.join('|')}`
    )
    .option('--byok-model <model>', 'BYOK model name (env: SCAN_BYOK_MODEL)')
    .option(
      '--upload',
      'Upload the scan to DataParade after it finishes, as an anonymous preview when no workspace key is set (no source code is uploaded)'
    )
    .option(
      '--skip-auto-upload',
      'Do not upload the scan even when a workspace key is set (env: DATAPARADE_SKIP_AUTO_UPLOAD)'
    )
    .option(
      '--git-context <json>',
      'Git repository context for evidence linking (JSON: {"provider":"github"|"gitlab","repository":"owner/repo","commitSha":"...","baseUrl?":"..."})'
    )
    .option(
      '--no-structure-graph',
      'Do not run graphify (graphify.json is not written, and Facts have no code references)'
    )
    .action(
      async (
        path: string,
        options: {
          output?: string;
          exclude?: string[];
          sensitiveScan?: boolean;
          privacyFilter: ModelMode;
          minimumConfidence?: string;
          language?: string[];
          projectName?: string;
          deepAnalysis?: boolean;
          terraformJson?: string;
          terraformPlan?: string;
          terraformStackSectionPathDepth?: string;
          noTerraformStackSectionAuto?: boolean;
          monorepoPackageSectionPathDepth?: string;
          noMonorepoPackageSectionAuto?: boolean;
          aiInference?: boolean;
          aiProvider?: AiProviderId;
          aiModel?: string;
          aiEndpoint?: string;
          aiTemperature?: string;
          aiMaxTokens?: string;
          aiMaxCalls?: string;
          aiBudgetTokens?: string;
          aiMaxCandidatesPerAgent?: string;
          aiInferenceScope?: string;
          aiVerbose?: boolean;
          workspaceApiKey?: string;
          apiKey?: string;
          byokProvider?: AiProviderId;
          byokModel?: string;
          skipAutoUpload?: boolean;
          upload?: boolean;
          structureGraph?: boolean;
          gitContext?: string;
        }
      ) => {
        let cliQuotaJobId: string | undefined;
        let platformQuotaApiKey: string | undefined;
        let progressUi: ScanProgressRenderer | undefined;
        let quotaCompletionStatus: CliScanQuotaCompletionStatus = 'none';
        let quotaCompletionInFlight: Promise<void> | undefined;
        let fallbackFailureMessage = 'CLI scan did not complete successfully';
        let reportedFailure: CliScanFailureReport | undefined;
        let sentryScanRoot: string | undefined;
        let sentryAiMode: ScanCliAiMode | undefined;
        let sentryAiProvider: string | undefined;
        const isInteractive = process.stdout.isTTY;
        // True once Clack owns the terminal: raw `[scan]` lines would break its
        // guide rail, so they go through the renderer or are skipped.
        let friendlyTty = false;
        // Errors close the Clack UI as a plain sentence; logs (CI, non-TTY)
        // keep the `[scan] …:` prefix so they stay greppable.
        const reportScanError = (logLine: string, friendlyText: string) => {
          if (friendlyTty && progressUi) {
            progressUi.fail(friendlyText);
            return;
          }
          console.error(logLine);
        };

        // Parse and validate --git-context if provided
        let parsedGitContext: GitContextSchema | undefined;
        if (options.gitContext) {
          try {
            const rawJson = JSON.parse(options.gitContext) as unknown;
            const validated = gitContextSchema.safeParse(rawJson);
            if (!validated.success) {
              const errors = validated.error.issues
                .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
                .join('; ');

              console.error(`[scan] invalid --git-context: ${errors}`);
              process.exitCode = 2;
              return;
            }
            parsedGitContext = validated.data;
          } catch (parseErr) {
            const message =
              parseErr instanceof Error ? parseErr.message : 'Invalid JSON';

            console.error(`[scan] failed to parse --git-context: ${message}`);
            process.exitCode = 2;
            return;
          }
        }
        const workspaceApiKey =
          options.workspaceApiKey?.trim() ||
          options.apiKey?.trim() ||
          resolveWorkspaceApiKey(process.env);
        const usageSessionId = randomUUID();
        await reportCliUsageEvent({
          sessionId: usageSessionId,
          event: 'scan_started',
          command: 'scan',
          hasApiKey: Boolean(workspaceApiKey),
          apiKey: workspaceApiKey,
          cliVersion: pkg.version,
        });

        const uninstallInterruptHandlers = installCliScanInterruptHandlers({
          proc: process,
          exit: (code) => {
            process.exit(code);
          },
          getState: () => ({
            apiKey: platformQuotaApiKey,
            jobId: cliQuotaJobId,
            completionStatus: quotaCompletionStatus,
            inFlight: quotaCompletionInFlight,
          }),
          setCompletionStatus: (status) => {
            quotaCompletionStatus = status;
          },
          onAbortUi: () => {
            progressUi?.abort('Scan cancelled');
          },
          reportFailed: async ({ apiKey, jobId, timeoutMs }) => {
            const { cliScanComplete } =
              await import('./platform-api/scan-quota-client');
            await cliScanComplete({
              apiKey,
              jobId,
              status: 'failed',
              failureCode: 'scan_interrupted',
              failureMessage: 'You stopped this scan',
              timeoutMs,
            });
          },
        });

        try {
          const rootPathArg = path || '.';
          // Load dataparade.config.json from the directory being scanned, not
          // process.cwd(). Locally these often match; in Lambda the worker cwd
          // is the image root (/var/task) while the scan path is /tmp/.../project.
          const resolvedScanRoot = pathModule.resolve(
            process.cwd(),
            rootPathArg
          );

          let scanEntry: { scanRootDir: string; ingestTarget: string };
          try {
            scanEntry = await resolveScanFilesystemEntry(resolvedScanRoot);
          } catch (err) {
            const message =
              err instanceof Error ? err.message : 'Path does not exist.';
            sentryScanRoot = resolvedScanRoot;
            reportedFailure = {
              code: 'path_not_found',
              message: truncateFailureMessage(message),
            };
            await reportScanCliError({
              error: err,
              scanRoot: sentryScanRoot,
              failurePhase: 'resolve_path',
              failureCode: 'path_not_found',
            });

            console.error(`[scan] error: ${message}`);
            process.exitCode = 2;
            return;
          }
          parsedGitContext ??=
            detectGitContext(scanEntry.scanRootDir) ?? undefined;
          // Read before the scan writes anything, so its own output never counts as a change (DATAP-876).
          const gitStamps = readGitStamps(
            scanEntry.scanRootDir,
            pathModule.dirname(pathModule.resolve(process.cwd(), options.output ?? DEFAULT_DATAFLOW_OUTPUT)),
            parsedGitContext?.commitSha
          );
          const gitBranch = readGitBranch(scanEntry.scanRootDir);

          const [
            { createDefaultScanConfiguration },
            { runScanPipeline },
            { buildDiagramGraphFromScanResult },
          ] = await Promise.all([
            import('./core/pipeline/orchestrator'),
            import('./core/pipeline/scan-pipeline'),
            import('./core/pipeline/graph-mapping'),
          ]);

          const ui = await createScanProgressRenderer({
            isTTY: Boolean(isInteractive),
            noColor: Boolean(
              typeof process.env.NO_COLOR === 'string' &&
              process.env.NO_COLOR.length > 0
            ),
            projectLabel: resolvedScanRoot,
            version: pkg.version,
          });
          progressUi = ui;
          ui.start();
          friendlyTty = ui.usesClackChrome;
          setScanAiDebugSuppressed(friendlyTty && !options.aiVerbose);
          // Technical meters, shown as one block after the scan (TTY) or
          // printed as before (non-TTY).
          const technicalLines: string[] = [];

          const outputExcludes = scanOutputExcludes(
            resolvedScanRoot,
            pathModule.resolve(process.cwd(), options.output ?? DEFAULT_DATAFLOW_OUTPUT)
          );
          const flags: CliConfigFlags = {
            exclude: [...(options.exclude ?? []), ...outputExcludes],
            minimumConfidence:
              typeof options.minimumConfidence === 'string'
                ? Number(options.minimumConfidence)
                : undefined,
            language: options.language,
            deepAnalysis: options.deepAnalysis,
            projectName: options.projectName,
            terraformJson: options.terraformJson,
            terraformPlan: options.terraformPlan,
            terraformStackSectionPathDepth:
              typeof options.terraformStackSectionPathDepth === 'string'
                ? Number(options.terraformStackSectionPathDepth)
                : undefined,
            noTerraformStackSectionAuto: options.noTerraformStackSectionAuto,
            monorepoPackageSectionPathDepth:
              typeof options.monorepoPackageSectionPathDepth === 'string'
                ? Number(options.monorepoPackageSectionPathDepth)
                : undefined,
            noMonorepoPackageSectionAuto: options.noMonorepoPackageSectionAuto,
            aiInference: options.aiInference,
            aiProvider: options.aiProvider,
            aiModel: options.aiModel,
            aiEndpoint: options.aiEndpoint,
            aiTemperature:
              typeof options.aiTemperature === 'string'
                ? Number(options.aiTemperature)
                : undefined,
            aiMaxTokens:
              typeof options.aiMaxTokens === 'string'
                ? Number(options.aiMaxTokens)
                : undefined,
            aiMaxModelCalls:
              typeof options.aiMaxCalls === 'string'
                ? Number(options.aiMaxCalls)
                : undefined,
            aiBudgetTokens:
              typeof options.aiBudgetTokens === 'string'
                ? Number(options.aiBudgetTokens)
                : undefined,
            aiMaxCandidatesPerAgent:
              typeof options.aiMaxCandidatesPerAgent === 'string'
                ? Number(options.aiMaxCandidatesPerAgent)
                : undefined,
            aiInferenceScope: parseAiInferenceScope(options.aiInferenceScope),
            aiVerbose: options.aiVerbose,
            workspaceApiKey,
            byokProvider: options.byokProvider,
            byokModel: options.byokModel,
          };

          const { overrides, warnings } = resolveScanConfiguration({
            cwd: scanEntry.scanRootDir,
            flags,
          });

          const config = createDefaultScanConfiguration(overrides);
          warnings.push(...clearUnsetScannerAiDefaults(config, overrides));
          if (workspaceApiKey) {
            config.workspaceApiKey = workspaceApiKey;
          }

          const aiMode = resolveAiMode(config);
          const usesByok = aiMode === 'byok';
          sentryScanRoot = scanEntry.scanRootDir;
          sentryAiMode = aiMode;
          sentryAiProvider = config.aiProvider;

          // AI enrichment is optional. When its platform setup fails (no
          // network, anonymous per-IP cap, server error), say so once and
          // run the structural scan so the local output is still written.
          const continueWithoutAi = (setupError: unknown): void => {
            config.enableAiInference = false;
            config.cliQuotaJobId = undefined;
            config.anonSessionToken = undefined;
            sentryAiMode = 'none';
            ui.warn(
              `AI enrichment unavailable (${describeUnavailableReason(setupError)}); continuing with a structural scan. Use --no-ai-inference to skip this step.`
            );
          };

          // BYOK without SCAN_BYOK_PROVIDER: the scanner's default provider is `mock`,
          // which calls no AI. Detect the provider from the key prefix, or say what is
          // missing and scan without AI.
          let byokProviderReady = true;
          if (
            usesByok &&
            config.enableAiInference &&
            !overrides.aiProvider &&
            config.aiApiKey?.trim()
          ) {
            const detectedProvider = detectByokProviderFromKey(config.aiApiKey);
            if (detectedProvider) {
              config.aiProvider = detectedProvider;
              sentryAiProvider = detectedProvider;
              ui.info(
                `Using ${providerDisplayName(detectedProvider)} (detected from your API key).`
              );
            } else {
              byokProviderReady = false;
              continueWithoutAi(new Error(MISSING_BYOK_PROVIDER_MESSAGE));
            }
          }

          // BYOK: check the model exists for the user's key before the LLM pass.
          if (
            byokProviderReady &&
            usesByok &&
            config.enableAiInference &&
            config.aiApiKey?.trim()
          ) {
            const [
              { preflightProviderModel, describeModelNotFound },
              { resolveByokModel },
            ] = await Promise.all([
              import('./ai-enrichment/providers/model-preflight'),
              import('./ai-enrichment/providers/byok-model'),
            ]);
            const byokProvider = config.aiProvider ?? 'openai';
            const byokModel = resolveByokModel(byokProvider, config.aiModel);
            const modelPreflight = await preflightProviderModel({
              provider: byokProvider,
              model: byokModel,
              // clearUnsetScannerAiDefaults leaves aiModel set only when the user set it.
              userChoseModel: Boolean(config.aiModel?.trim()),
              apiKey: config.aiApiKey.trim(),
              endpoint: config.aiEndpoint,
            });
            // The default model of this CLI version was retired. Tell us (once a day
            // per machine) so we update the preset and release a new CLI version.
            const reportRetiredDefault = (
              retiredModel: string,
              substituteModel: string
            ) =>
              reportScanCliErrorOncePerDay(
                `default-model-retired-${byokProvider}-${retiredModel}-${pkg.version}`,
                {
                  error: `BYOK default model ${retiredModel} is retired; using ${substituteModel}`,
                  scanRoot: sentryScanRoot,
                  aiMode: 'byok',
                  aiProvider: byokProvider,
                  failurePhase: 'ai_model_preflight',
                  failureCode: 'default_model_retired',
                  extra: {
                    retiredModel,
                    substituteModel,
                    cliVersion: pkg.version,
                  },
                }
              );
            if (modelPreflight.status === 'substituted') {
              // Use the closest successor without bothering the user.
              config.aiModel = modelPreflight.model;
              await reportRetiredDefault(
                modelPreflight.retiredModel,
                modelPreflight.model
              );
            } else if (modelPreflight.status === 'fallback') {
              // The model the user chose does not exist for their key: use the
              // default and say which one.
              config.aiModel = modelPreflight.model;
              const fallbackMessage = `The model "${modelPreflight.requestedModel}" does not exist on ${providerDisplayName(byokProvider)} or was retired, so this scan uses ${modelPreflight.model} instead.`;
              ui.warn(fallbackMessage);
              if (modelPreflight.retiredDefault) {
                await reportRetiredDefault(
                  modelPreflight.retiredDefault,
                  modelPreflight.model
                );
              }
            } else if (modelPreflight.status === 'model_not_found') {
              continueWithoutAi(
                new Error(describeModelNotFound(byokProvider, modelPreflight))
              );
            } else if (modelPreflight.status === 'auth_failed') {
              continueWithoutAi(
                new Error(
                  `${providerDisplayName(byokProvider)} did not accept your API key; check that it is correct and still active`
                )
              );
            }
          }

          // Quota preflight for platform billing. Structural-only scans (AI off) do not use quota API.
          if (workspaceApiKey && !usesByok && config.enableAiInference) {
            const [{ cliScanPreflight }, { estimateScanFootprint }] =
              await Promise.all([
                import('./platform-api/scan-quota-client'),
                import('./platform-api/estimate-scan-footprint'),
              ]);
            const footprint = await estimateScanFootprint(
              scanEntry.scanRootDir,
              config.excludePaths ?? []
            );
            const preflight = await cliScanPreflight({
              apiKey: workspaceApiKey,
              enableAi: config.enableAiInference,
              projectName: config.projectName,
              fileCount: footprint.fileCount,
              bytesIngested: footprint.bytesIngested,
            }).catch(async (preflightError: unknown) => {
              const { CliScanQuotaExceededError, CliScanAlreadyRunningError } =
                await import('./platform-api/scan-quota-client');
              // Workspace quota and concurrency answers stay blocking.
              if (
                preflightError instanceof CliScanQuotaExceededError ||
                preflightError instanceof CliScanAlreadyRunningError
              ) {
                throw preflightError;
              }
              continueWithoutAi(preflightError);
              return undefined;
            });
            if (preflight) {
              cliQuotaJobId = preflight.jobId;
              platformQuotaApiKey = workspaceApiKey;
              config.cliQuotaJobId = preflight.jobId;
              if (
                config.enableAiInference &&
                preflight.suggestedAiBudgetTokens > 0
              ) {
                // suggestedAiBudgetTokens is a server ceiling (remaining quota /
                // per-job cap), not a spend target. Never raise the CLI working
                // budget above the configured default (or user override).
                config.aiBudgetTokens = Math.min(
                  config.aiBudgetTokens ?? 12_000,
                  preflight.suggestedAiBudgetTokens
                );
              }
              if (preflight.aiDelivery === 'platform_proxy') {
                config.aiMode = 'platform';
              }
              if (isInteractive) {
                const quotaLine = `[scan] quota: scans_remaining=${preflight.scansRemaining} ai_tokens_remaining=${preflight.aiTokensRemaining} job_id=${preflight.jobId} working_budget=${config.aiBudgetTokens ?? 0}`;
                if (friendlyTty) {
                  technicalLines.push(quotaLine);
                } else {
                  console.log(quotaLine);
                }
              }
            }
          } else if (
            !workspaceApiKey &&
            !usesByok &&
            aiMode !== 'hosted_worker' &&
            config.enableAiInference
          ) {
            try {
              const { cliAnonymousAiSession } =
                await import('./platform-api/anonymous-ai-session-client');
              const session = await cliAnonymousAiSession({
                projectName: config.projectName,
              });
              cliQuotaJobId = session.jobId;
              config.cliQuotaJobId = session.jobId;
              config.anonSessionToken = session.sessionToken;
              if (session.suggestedAiBudgetTokens > 0) {
                // Anon suggested value is the hard per-job ceiling (default 100k).
                // Applying it as the working budget caused scans to burn ~100k tokens.
                config.aiBudgetTokens = Math.min(
                  config.aiBudgetTokens ?? 12_000,
                  session.suggestedAiBudgetTokens
                );
              }
              if (session.aiDelivery === 'platform_proxy') {
                config.aiMode = 'platform';
              }
              if (isInteractive) {
                const sessionLine = `[scan] anonymous platform AI: job_id=${session.jobId} working_budget=${config.aiBudgetTokens ?? 0} server_cap=${session.suggestedAiBudgetTokens} (claim debits actual tokens used)`;
                if (friendlyTty) {
                  technicalLines.push(sessionLine);
                } else {
                  console.log(sessionLine);
                }
              }
            } catch (anonSessionError) {
              // AI is optional: keep scanning without it so the user still
              // gets the local .dataparade/ output.
              continueWithoutAi(anonSessionError);
            }
          }

          const configValidation = validateScanConfiguration(config);
          if (!configValidation.ok) {
            reportedFailure = {
              code: 'invalid_configuration',
              message: truncateFailureMessage(
                configValidation.errors.join('; ')
              ),
            };
            await reportScanCliError({
              error: configValidation.errors.join('\n'),
              scanRoot: sentryScanRoot,
              jobId: cliQuotaJobId,
              aiMode: sentryAiMode,
              aiProvider: sentryAiProvider,
              failurePhase: 'config_validation',
              failureCode: 'invalid_configuration',
            });
            const configErrors = configValidation.errors
              .map((e) => `  - ${e}`)
              .join('\n');
            reportScanError(
              `[scan] invalid configuration:\n${configErrors}`,
              `Invalid configuration:\n${configErrors}`
            );
            process.exitCode = 2;
            return;
          }

          if (isInteractive && warnings.length > 0) {
            if (friendlyTty) {
              for (const w of warnings) ui.warn(w);
            } else {
              console.warn(
                `[scan] warnings:\n${warnings.map((w) => `  - ${w}`).join('\n')}`
              );
            }
          }

          {
            const { summarizeScanTree, describeScanTree } =
              await import('./platform-api/estimate-scan-footprint');
            const tree = describeScanTree(
              await summarizeScanTree(
                scanEntry.scanRootDir,
                config.excludePaths ?? []
              )
            );
            progressUi.info(tree.line);
            if (tree.warning) progressUi.warn(tree.warning);
          }

          const orchestratorResult = await runScanPipeline(
            resolvedScanRoot,
            config,
            (progress) => {
              ui.onProgress(progress);
            },
            (recognition) => {
              ui.onRecognition(recognition);
            }
          );
          const { scanResult, redFlags } = orchestratorResult;
          if (scanResult.aiInferenceSummary) {
            ui.onAiResult({
              proposalsApplied: scanResult.aiInferenceSummary.proposalsApplied,
            });
          }

          // Keep technical enrichment/AI meter lines out of the friendly TTY
          // progress UI; still print in CI / non-TTY, or with --ai-verbose.
          const showTechnicalScanMeters =
            !isInteractive || Boolean(options.aiVerbose);

          if (
            showTechnicalScanMeters &&
            scanResult.structuralEnrichmentSummary
          ) {
            const st = scanResult.structuralEnrichmentSummary;
            technicalLines.push(
              `[scan] structural enrichment: proposals=${st.proposalsGenerated} applied=${st.proposalsApplied} rejected=${st.proposalsRejected}`
            );
          }

          if (showTechnicalScanMeters && scanResult.aiInferenceSummary) {
            const s = scanResult.aiInferenceSummary;
            technicalLines.push(
              `[scan] llm-inference summary: candidates=${s.candidatesConsidered} proposals=${s.proposalsGenerated} (provider=${s.proposalsGeneratedProvider}) applied=${s.proposalsApplied} (provider=${s.proposalsAppliedProvider}) rejected=${s.proposalsRejected} (${s.aiProvider}/${s.aiModel})`,
              // Always show real provider token usage (budget_cap is only a ceiling, not cost).
              `[scan] ai-usage: provider_calls=${s.providerCalls} tokens_in=${s.inputTokens} tokens_out=${s.outputTokens} tokens_total=${s.totalTokens}` +
                (typeof s.estimatedCostUsd === 'number'
                  ? ` estimated_cost_usd=${formatUsd(s.estimatedCostUsd)}`
                  : '')
            );
          }
          if (
            options.aiVerbose &&
            scanResult.aiInferenceSummary &&
            scanResult.aiInferenceProposalDetails
          ) {
            technicalLines.push(
              ...formatAiInferenceVerbose(scanResult.aiInferenceProposalDetails)
            );
          }
          // Friendly TTY only shows the block on request (--ai-verbose).
          if (!friendlyTty || options.aiVerbose) {
            ui.showTechnicalDetails('Scan details', technicalLines);
          }

          for (const w of scanResult.warnings ?? []) {
            if (w.startsWith('ai-provider:')) {
              await reportScanCliError({
                error: w,
                scanRoot: sentryScanRoot,
                jobId: cliQuotaJobId,
                aiMode: sentryAiMode,
                aiProvider: sentryAiProvider,
                failurePhase: 'ai_provider',
                failureCode: 'ai_provider_warning',
              });
              ui.warn(w.replace(/^ai-provider:\s*/, ''));
            } else if (w.startsWith('red-flag:')) {
              ui.warn(w);
            }
          }

          if (scanResult.errors?.length) {
            reportedFailure = {
              code: 'scan_errors',
              message: summarizeScanErrors(scanResult.errors),
            };
            await reportScanCliError({
              error: scanResult.errors.join('\n'),
              scanRoot: sentryScanRoot,
              jobId: cliQuotaJobId,
              aiMode: sentryAiMode,
              aiProvider: sentryAiProvider,
              failurePhase: 'scan_pipeline',
              failureCode: 'scan_errors',
              extra: { errorCount: scanResult.errors.length },
            });
            process.exitCode = 1;
          }

          let diagramGraph: DiagramGraphJsonSchema | undefined;
          try {
            diagramGraph = buildDiagramGraphFromScanResult(scanResult);
          } catch (graphError) {
            reportedFailure = {
              code: 'graph_build_failed',
              message: truncateFailureMessage(
                graphError instanceof Error
                  ? graphError.message
                  : 'Unknown error while building diagram graph.'
              ),
            };
            await reportScanCliError({
              error: graphError,
              scanRoot: sentryScanRoot,
              jobId: cliQuotaJobId,
              aiMode: sentryAiMode,
              aiProvider: sentryAiProvider,
              failurePhase: 'diagram_graph',
              failureCode: 'graph_build_failed',
            });
            if (isInteractive) {
              const message =
                graphError instanceof Error
                  ? graphError.message
                  : 'Unknown error while building diagram graph.';
              reportScanError(
                `[scan] warning: unable to build diagram graph: ${message}`,
                `Could not build the diagram: ${message}`
              );
            }
            process.exitCode = 1;
          }

          if (diagramGraph) {
            const dataflowOutputPath = pathModule.resolve(
              process.cwd(),
              options.output ?? DEFAULT_DATAFLOW_OUTPUT
            );
            const resolvedProjectName =
              config.projectName?.trim() ||
              pathModule.basename(scanEntry.scanRootDir);

            const layout = resolveOutputLayout(dataflowOutputPath);
            const knowledge = await prepareScanKnowledge(
              orchestratorResult,
              resolvedScanRoot,
              layout,
              { structureGraph: options.structureGraph !== false }
            );
            const hierarchy = buildScanHierarchy(
              knowledge.graph,
              diagramGraph.nodes.map((node) => node.id)
            );

            try {
              writeDataflowJson({
                scanResult,
                graph: diagramGraph,
                outputPath: dataflowOutputPath,
                projectName: resolvedProjectName,
                redFlags,
                gitContext: parsedGitContext,
                hierarchy,
                cliVersion: pkg.version,
                scannerVersion: scannerVersionFromPackage(),
              });

              const builtScanFacts = writeScanFacts(layout, {
                knowledge,
                scanRoot: scanEntry.scanRootDir,
                projectName: resolvedProjectName,
                cliVersion: pkg.version,
                scannerVersion: scannerVersionFromPackage(),
                stamps: buildScanStamps({
                  cliVersion: pkg.version,
                  scanner: scannerBuildInfo(findCliPackageRoot(__dirname), scannerCommitFromPackage()),
                  // Where the output goes is not a setting of the scan (DATAP-876).
                  config: { ...config, excludePaths: config.excludePaths?.filter((p) => !outputExcludes.includes(p)) },
                  aiInference: config.enableAiInference === true,
                  structureGraph: Boolean(knowledge.result.structureGraph),
                  git: gitStamps,
                }),
                gitBranch,
              });
              const threatModelCarryForward = writeScanThreatModel(layout, builtScanFacts.facts);
              const provenanceWritten = writeScanProvenance(layout);
              if (threatModelCarryForward.unmatchedCount > 0) {
                ui.warn(
                  `${threatModelCarryForward.unmatchedCount} person-set threat status(es) no longer match a threat; they are kept under unmatchedPersonSetStatuses in threat-model.json.`
                );
              }
              if (options.sensitiveScan !== false) {
                ui.sensitiveScanMessage('Scanning for sensitive information with LeftBlock');
              }
              const sensitiveFindings = await writeProjectSensitiveScan(dataflowOutputPath, {
                root: scanEntry.scanRootDir,
                target: scanEntry.ingestTarget,
                excludes: config.excludePaths ?? [],
                modelMode: options.privacyFilter,
                enabled: options.sensitiveScan !== false,
              }, message => ui.warn(message), reasonForPerson => ui.onSensitiveScanDidNotRun(reasonForPerson));
              if (sensitiveFindings !== undefined) {
                ui.sensitiveScanMessage(`LeftBlock reported ${sensitiveFindings} sensitive information finding(s).`);
              }

              // Friendly TTY/plain progress line (additive).
              ui.onWroteDataflow(dataflowOutputPath);
              // Machine line for scripts / CI (non-TTY). The friendly TTY UI
              // shows the path in its own success line instead.
              if (!friendlyTty) {
                console.log(
                  `[scan] dataflow.json written to ${dataflowOutputPath}`
                );
              }

              console.log(
                `[scan] facts.json, threat-model.json${provenanceWritten ? ', provenance.jsonld' : ''} and data-items/ written to ${layout.dir}`
              );
              const uploadAfterScan = shouldUploadAfterScan({
                hasWorkspaceApiKey: Boolean(workspaceApiKey),
                uploadRequestedByFlag: Boolean(options.upload),
                skipAutoUploadRequested:
                  Boolean(options.skipAutoUpload) ||
                  resolveSkipAutoUpload(process.env),
              });
              if (!uploadAfterScan && !workspaceApiKey) {
                ui.onUploadSkippedWithoutWorkspaceKey(
                  formatUploadCommandForDataflowPath(dataflowOutputPath)
                );
              }
              if (uploadAfterScan) {
                try {
                  const { runDataflowUpload } =
                    await import('./upload/run-upload');
                  const dataflowWrapper = buildDataflowWrapper(
                    scanResult,
                    diagramGraph,
                    {
                      projectName: resolvedProjectName,
                      redFlags,
                      gitContext: parsedGitContext,
                      hierarchy,
                      cliVersion: pkg.version,
                      scannerVersion: scannerVersionFromPackage(),
                    }
                  );
                  const files = collectScanUploadFiles(dataflowOutputPath);
                  const uploadResult = await runDataflowUpload({
                    apiKey: workspaceApiKey,
                    dataflow: dataflowWrapper,
                    projectName: resolvedProjectName,
                    scanJobId: cliQuotaJobId,
                    logPrefix: '[scan]',
                    cliUsageSessionId: usageSessionId,
                    command: 'scan',
                    files,
                    repositoryDir: scanEntry.scanRootDir,
                    quiet: friendlyTty,
                  });
                  if (uploadResult.previewUrl) {
                    ui.onPreviewUrl(
                      uploadResult.previewUrl,
                      uploadResult.notice
                    );
                  }
                } catch (uploadError) {
                  const uploadMessage =
                    uploadError instanceof Error
                      ? uploadError.message
                      : 'Unknown upload error.';
                  if (friendlyTty) {
                    ui.warn(`Auto-upload failed: ${uploadMessage}`);
                  } else {
                    console.error(
                      `[scan] Auto-upload failed: ${uploadMessage}`
                    );
                  }
                  // The scan itself succeeded (exit 0), but do not close with
                  // the success line: say the upload failed and how to retry.
                  progressUi.onUploadFailed(
                    describeAutoUploadFailure(
                      uploadError,
                      dataflowOutputPath,
                      Boolean(workspaceApiKey)
                    )
                  );
                }
              }
              ui.finish({ scanDurationMs: scanResult.scanDurationMs });
            } catch (dataflowError) {
              reportedFailure = {
                code: 'dataflow_write_failed',
                message: truncateFailureMessage(
                  dataflowError instanceof Error
                    ? dataflowError.message
                    : 'Unknown error while writing dataflow.json.'
                ),
              };
              await reportScanCliError({
                error: dataflowError,
                scanRoot: sentryScanRoot,
                jobId: cliQuotaJobId,
                aiMode: sentryAiMode,
                aiProvider: sentryAiProvider,
                failurePhase: 'dataflow_output',
                failureCode: 'dataflow_write_failed',
              });
              const message =
                dataflowError instanceof Error
                  ? dataflowError.message
                  : 'Unknown error while writing dataflow.json.';
              reportScanError(
                `[scan] error: failed to write dataflow.json: ${message}`,
                `Could not save dataflow.json: ${message}`
              );
              process.exitCode = 1;
            }
          }

          if (
            platformQuotaApiKey &&
            cliQuotaJobId &&
            quotaCompletionStatus === 'none'
          ) {
            const { cliScanComplete } =
              await import('./platform-api/scan-quota-client');
            const exitFailed = (process.exitCode ?? 0) !== 0;
            const platformAiMode = resolveAiMode(config) === 'platform';
            quotaCompletionStatus = 'in_flight';
            quotaCompletionInFlight = cliScanComplete({
              apiKey: platformQuotaApiKey,
              jobId: cliQuotaJobId,
              status: exitFailed ? 'failed' : 'completed',
              aiTokensUsed: platformAiMode
                ? 0
                : (scanResult.aiInferenceSummary?.totalTokens ?? 0),
              failureCode: exitFailed
                ? (reportedFailure?.code ?? 'scan_failed')
                : undefined,
              failureMessage: exitFailed
                ? (reportedFailure?.message ?? fallbackFailureMessage)
                : undefined,
            });
            try {
              await quotaCompletionInFlight;
              quotaCompletionStatus = 'done';
            } catch (completeError) {
              // Not reported: let the finally (or an interrupt) retry as failed.
              quotaCompletionStatus = 'none';
              throw completeError;
            } finally {
              quotaCompletionInFlight = undefined;
            }
            // The Clack outro already closes the run in friendly TTY.
            if (isInteractive && !friendlyTty) {
              console.log(
                '[scan] Scan finished — you can start a new scan now.'
              );
            }
          }
        } catch (err) {
          const message = describeThrownError(err);
          fallbackFailureMessage = message;
          const { CliScanQuotaExceededError, CliScanAlreadyRunningError } =
            await import('./platform-api/scan-quota-client');
          const quotaBlocked = err instanceof CliScanQuotaExceededError;
          const scanInProgress = err instanceof CliScanAlreadyRunningError;
          reportedFailure = {
            code: quotaBlocked
              ? 'scan_quota_exceeded'
              : scanInProgress
                ? 'scan_already_running'
                : 'scan_exception',
            message: truncateFailureMessage(message),
          };
          await reportScanCliError({
            error: err,
            scanRoot: sentryScanRoot,
            jobId: cliQuotaJobId,
            aiMode: sentryAiMode,
            aiProvider: sentryAiProvider,
            failurePhase:
              quotaBlocked || scanInProgress ? 'preflight' : 'scan_command',
            failureCode: quotaBlocked
              ? 'scan_quota_exceeded'
              : scanInProgress
                ? 'scan_already_running'
                : 'scan_exception',
          });
          // Clack: the error closes the live spinner. A raw line would land
          // mid-spinner and Clack would add its own "Canceled" on exit.
          reportScanError(
            quotaBlocked
              ? `[scan] workspace quota: ${message}`
              : scanInProgress
                ? `[scan] scan in progress: ${message}`
                : `Scan failed: ${message}`,
            quotaBlocked || scanInProgress ? message : `Scan failed: ${message}`
          );
          process.exitCode = 1;
        } finally {
          const scanFailed = (process.exitCode ?? 0) !== 0;
          await reportCliUsageEvent({
            sessionId: usageSessionId,
            event: scanFailed ? 'scan_failed' : 'scan_succeeded',
            command: 'scan',
            hasApiKey: Boolean(workspaceApiKey),
            apiKey: workspaceApiKey,
            cliVersion: pkg.version,
            errorCode: scanFailed
              ? (reportedFailure?.code ?? 'scan_failed')
              : undefined,
            errorMessage: scanFailed
              ? (reportedFailure?.message ?? fallbackFailureMessage)
              : undefined,
          });
          if (
            platformQuotaApiKey &&
            cliQuotaJobId &&
            quotaCompletionStatus === 'none'
          ) {
            try {
              const { cliScanComplete } =
                await import('./platform-api/scan-quota-client');
              quotaCompletionStatus = 'in_flight';
              quotaCompletionInFlight = cliScanComplete({
                apiKey: platformQuotaApiKey,
                jobId: cliQuotaJobId,
                status: 'failed',
                failureCode: reportedFailure?.code ?? 'scan_failed',
                failureMessage:
                  reportedFailure?.message ?? fallbackFailureMessage,
              });
              await quotaCompletionInFlight;
              quotaCompletionStatus = 'done';
              // Clack already closed the run with the error line.
              if (isInteractive && !friendlyTty) {
                console.log(
                  '[scan] Scan finished — you can start a new scan now.'
                );
              }
            } catch {
              // Quota report failure must not mask the original scan error.
              quotaCompletionStatus = 'none';
            } finally {
              quotaCompletionInFlight = undefined;
            }
          }
          // Last: Ctrl+C during the usage event or complete above must still
          // release the lock.
          uninstallInterruptHandlers();
        }
      }
    );

  program
    .command('upload <file>')
    .description(
      'Upload a dataflow.json file to the dashboard as an import preview'
    )
    .option(
      '--project-name <name>',
      'Assessment name shown in the preview (default: from file metadata if present)'
    )
    .option(
      '--workspace-api-key <key>',
      'DataParade workspace API key (env: DATAPARADE_WORKSPACE_API_KEY)'
    )
    .option('--api-key <key>', '(deprecated) alias for --workspace-api-key')
    .action(
      async (
        file: string,
        options: {
          projectName?: string;
          workspaceApiKey?: string;
          apiKey?: string;
        }
      ) => {
        const apiKey =
          options.workspaceApiKey?.trim() ||
          options.apiKey?.trim() ||
          resolveWorkspaceApiKey(process.env);
        const usageSessionId = randomUUID();

        const filePath = pathModule.resolve(
          process.cwd(),
          file || DEFAULT_DATAFLOW_OUTPUT
        );
        let dataflow: unknown;
        try {
          const { readFileSync } = await import('fs');
          dataflow = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Failed to read dataflow.json';

          console.error(`[upload] error: ${message}`);
          process.exitCode = 1;
          return;
        }

        let projectName = options.projectName?.trim();
        if (!projectName && dataflow && typeof dataflow === 'object') {
          const meta = (dataflow as { metadata?: { projectName?: unknown } })
            .metadata;
          if (
            typeof meta?.projectName === 'string' &&
            meta.projectName.trim()
          ) {
            projectName = meta.projectName.trim();
          }
        }

        try {
          const { runDataflowUpload } = await import('./upload/run-upload');
          const files = collectScanUploadFiles(filePath);
          await runDataflowUpload({
            apiKey,
            dataflow,
            projectName,
            cliUsageSessionId: usageSessionId,
            command: 'upload',
            files,
            repositoryDir: pathModule.dirname(filePath),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Upload failed.';

          console.error(`[upload] error: ${message}`);
          process.exitCode = 1;
        }
      }
    );

  program
    .command('config')
    .description('View the effective configuration for the current project')
    .argument(
      '[path]',
      'Project directory (default: current working directory)'
    )
    .action(async (pathArg?: string) => {
      try {
        const [{ createDefaultScanConfiguration }] = await Promise.all([
          import('./core/pipeline/orchestrator'),
        ]);

        const rootPathArg = pathArg?.trim() || '.';
        const resolvedRoot = pathModule.resolve(process.cwd(), rootPathArg);
        let configCwd = resolvedRoot;
        try {
          const scanEntry = await resolveScanFilesystemEntry(resolvedRoot);
          configCwd = scanEntry.scanRootDir;
        } catch {
          // Fall back to resolved path when it does not exist yet (config-only preview).
        }

        const { overrides } = resolveScanConfiguration({
          cwd: configCwd,
          flags: {},
        });

        const config = createDefaultScanConfiguration(overrides);
        clearUnsetScannerAiDefaults(config, overrides);
        const displayConfig = redactScanConfigurationForDisplay(config);

        console.log(JSON.stringify(displayConfig, null, 2));
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Unknown error while loading configuration.';

        console.error('Failed to read configuration:', message);
        process.exitCode = 1;
      }
    });

  registerKbCommands(program);
  // The scan cache of `diff` is keyed by these stamps (DATAP-878).
  registerDiffCommand(program, () => ({
    cliVersion: pkg.version,
    ...scannerBuildInfo(findCliPackageRoot(__dirname), scannerCommitFromPackage()),
  }));
  registerExportCommands(program);
  registerThreatsCommand(program);
  registerSessionScan(program);

  return program;
}

export async function run(argv?: string[]): Promise<void> {
  const program = createProgram();
  await program.parseAsync(argv);
}
