import fs from 'fs';
import path from 'path';

import { buildRuleCatalog, collectRuleIds } from '@dataparade/scanner';

import type { DiagramGraphJsonSchema } from '../core/schema';
import {
  type DataflowMetadataSchema,
  type DataflowWrapperSchema,
  type GitContextSchema,
  validateDataflowJson,
} from '../core/schema/dataflow-wrapper.schema';
import type { ScanResult } from '../core/types';
import type { ScanRedFlag } from '../ai-enrichment/red-flags';
import type { DataflowHierarchy } from './c4-hierarchy';
import { removeSourceCodeFromScanOutput } from './remove-source-code-from-scan-output';

export interface BuildDataflowWrapperOptions {
  /**
   * Optional schema version to embed in the wrapper.
   *
   * Defaults to `"1.0"` which matches the current DataParade import contract.
   * Callers should only override this when coordinating with a newer
   * dataflow.json schema version.
   */
  schemaVersion?: string;
  /** Assessment / project name shown in the dashboard import preview. */
  projectName?: string;
  /**
   * Connectivity RED flags from the CLI soft gate (after repair).
   * Written under `metadata.redFlags` (passthrough metadata schema).
   */
  redFlags?: ScanRedFlag[];
  /**
   * Git repository context for evidence linking.
   * When provided, enables converting evidence file paths to clickable GitHub/GitLab URLs.
   */
  gitContext?: GitContextSchema;
  /**
   * C4 container/component hierarchy, written under `metadata.hierarchy`.
   * Component ids must equal `graph` node ids (see `buildDataflowHierarchy`).
   */
  hierarchy?: DataflowHierarchy;
  /** CLI version, written under `metadata.cliVersion`. */
  cliVersion?: string;
  /** Scanner version (commit), written under `metadata.scannerVersion`. */
  scannerVersion?: string;
}

/**
 * Assemble the top-level `dataflow.json` wrapper object from a scan result and graph.
 *
 * This function is intentionally free of I/O and validation side effects; it
 * just constructs a value that can then be validated and written by callers.
 */
export function buildDataflowWrapper(
  scanResult: ScanResult,
  graph: DiagramGraphJsonSchema,
  options: BuildDataflowWrapperOptions = {}
): DataflowWrapperSchema {
  const schemaVersion = options.schemaVersion ?? '1.0';
  const projectName = options.projectName?.trim();

  const metadata: DataflowMetadataSchema = {
    componentsCount: scanResult.components.length,
    dataFlowsCount: scanResult.dataFlows.length,
    filesScanned: scanResult.filesScanned,
    scanDurationMs: scanResult.scanDurationMs,
    ...(projectName ? { projectName } : {}),
    ...(options.cliVersion ? { cliVersion: options.cliVersion } : {}),
    ...(options.scannerVersion
      ? { scannerVersion: options.scannerVersion }
      : {}),
  };

  if (scanResult.aiInferenceSummary) {
    (metadata as Record<string, unknown>).aiInference =
      scanResult.aiInferenceSummary;
  }

  if (scanResult.terraformScanSummary) {
    (metadata as Record<string, unknown>).terraform =
      scanResult.terraformScanSummary;
  }

  if (options.redFlags && options.redFlags.length > 0) {
    (metadata as Record<string, unknown>).redFlags = options.redFlags;
  }

  if (options.gitContext) {
    (metadata as Record<string, unknown>).gitContext = options.gitContext;
  }

  if (options.hierarchy) {
    (metadata as Record<string, unknown>).hierarchy = options.hierarchy;
  }

  // The rules that `producedByRules` names anywhere in the graph (data actions on nodes, edges),
  // each once, so the diagram can say which rule gave a label (DATAP-1006). facts.json lists only
  // the rules its own Facts name, and a data action is not a Fact there.
  const { rules } = buildRuleCatalog(collectRuleIds(graph));
  if (rules.length > 0) {
    metadata.rules = rules;
  }

  return removeSourceCodeFromScanOutput({
    schemaVersion,
    graph,
    metadata,
  });
}

export interface WriteDataflowJsonOptions {
  /**
   * Validated structural scan result produced by the orchestrator.
   */
  scanResult: ScanResult;
  /**
   * Diagram graph built from the scan result via `buildDiagramGraphFromScanResult`.
   */
  graph: DiagramGraphJsonSchema;
  /**
   * Absolute or relative file path where the wrapper JSON should be written.
   */
  outputPath: string;
  /**
   * Optional schema version to pass through to `buildDataflowWrapper`.
   */
  schemaVersion?: string;
  /** Assessment / project name stored in wrapper metadata for upload and preview. */
  projectName?: string;
  /** Optional connectivity RED flags for `metadata.redFlags`. */
  redFlags?: ScanRedFlag[];
  /** Git repository context for evidence linking. */
  gitContext?: GitContextSchema;
  /** C4 hierarchy for `metadata.hierarchy`. */
  hierarchy?: DataflowHierarchy;
  /** CLI version for `metadata.cliVersion`. */
  cliVersion?: string;
  /** Scanner version for `metadata.scannerVersion`. */
  scannerVersion?: string;
}

/**
 * Validate and write a `dataflow.json` wrapper to disk.
 *
 * Responsibilities:
 * - Construct a wrapper object using `buildDataflowWrapper`.
 * - Validate the wrapper against `DataflowWrapperSchema` and throw a
 *   descriptive error if it is invalid.
 * - Synchronously write the pretty-printed JSON file to `outputPath`.
 *
 * CLI callers rely on this function throwing for fatal output errors so they
 * can emit a non-zero exit code.
 */
export function writeDataflowJson(options: WriteDataflowJsonOptions): void {
  const {
    scanResult,
    graph,
    outputPath,
    schemaVersion,
    projectName,
    redFlags,
    gitContext,
    hierarchy,
    cliVersion,
    scannerVersion,
  } = options;

  const wrapper = buildDataflowWrapper(scanResult, graph, {
    schemaVersion,
    projectName,
    redFlags,
    gitContext,
    hierarchy,
    cliVersion,
    scannerVersion,
  });

  const validation = validateDataflowJson(wrapper);
  if (!validation.ok) {
    const messages = validation.errors.join('; ');
    throw new Error(`Invalid dataflow.json wrapper: ${messages}`);
  }

  const json = JSON.stringify(validation.value, null, 2);

  // `-o <kb>/dataflow.json` names a knowledge base folder that may not exist yet.
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  fs.writeFileSync(outputPath, json, 'utf8');
}
