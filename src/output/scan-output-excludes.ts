import fs from "fs";
import path from "path";

import { shouldSkipDirectoryName } from "@dataparade/scanner";

/** Written by CLI 0.0.26 and earlier. */
const LEGACY_SCAN_OUTPUT_ENTRIES = [
  "dataparade.json",
  "dataparade-graph.json",
  "discoveries-diagram.json",
  "discoveries-diagram.d2",
  "ocsf-discoveries/**",
  "graphify-out/**",
];

/**
 * Everything a scan (and `dataparade kb`) writes next to dataflow.json, for when the
 * output folder is the scan root itself. Older versions' files are included so a folder
 * scanned by an earlier CLI is not read back in as source.
 */
const SCAN_OUTPUT_ENTRIES = [
  "dataflow.json",
  "facts.json",
  "threat-model.json",
  "threat-model.unreadable.json",
  "sensitive-findings.json",
  "data-items/**",
  "graphify.json",
  "answers.json",
  "diagram.json",
  "briefs/**",
  "evidence/**",
  ...LEGACY_SCAN_OUTPUT_ENTRIES,
];

const LEGACY_OUTPUT_DIRECTORY_NAMES = new Set(["ocsf-discoveries", "graphify-out"]);
const LEGACY_OUTPUT_MARKER_FILES = ["dataparade.json", "dataparade-graph.json", "discoveries-diagram.json"];
const KNOWLEDGE_BASE_COMPANION_ENTRIES = ["facts.json", "graphify.json", "data-items", "answers.json"];
const OCSF_ARCHITECTURE_DISCOVERY_MARKER = /"class_name"\s*:\s*"Architecture Discovery"/;
const OCSF_SNIFF_BYTES = 4096;
const MAXIMUM_SEARCH_DEPTH = 8;
const MAXIMUM_DIRECTORIES_SEARCHED = 20_000;

/**
 * Exclude globs that keep a scan from reading DataParade output as source: the output
 * folder of this scan, and output that an earlier scan or `export ocsf` left anywhere in
 * the repo (DATAP-781). Without this, a re-scan ingests its own Facts and OCSF records
 * and counts the personal data in them again.
 */
export function scanOutputExcludes(scanRoot: string, dataflowOutputPath: string): string[] {
  const root = path.resolve(scanRoot);
  const outputDir = path.dirname(path.resolve(dataflowOutputPath));
  const relative = path.relative(root, outputDir);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return earlierOutputFolderExcludes(root);
  }
  const prefix = relative ? `${relative.split(path.sep).join("/")}/` : "";
  const ownOutputExcludes = prefix
    ? [`${prefix}**`]
    : [...SCAN_OUTPUT_ENTRIES, path.basename(dataflowOutputPath)];
  return [...new Set([...ownOutputExcludes, ...earlierOutputFolderExcludes(root)])];
}

function earlierOutputFolderExcludes(root: string): string[] {
  const excludes: string[] = [];
  if (isDirectory(root)) {
    excludes.push(...LEGACY_SCAN_OUTPUT_ENTRIES.filter((entry) => fs.existsSync(path.join(root, entry.replace(/\/\*\*$/, "")))));
  }
  for (const folder of findEarlierOutputFolders(root)) {
    excludes.push(`${folder}/**`);
  }
  return excludes;
}

function findEarlierOutputFolders(root: string): string[] {
  const found: string[] = [];
  const pending: Array<{ absolutePath: string; depth: number }> = [{ absolutePath: root, depth: 0 }];
  let directoriesSearched = 0;
  while (pending.length > 0 && directoriesSearched < MAXIMUM_DIRECTORIES_SEARCHED) {
    const { absolutePath, depth } = pending.shift()!;
    directoriesSearched += 1;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absolutePath, { withFileTypes: true });
    } catch {
      continue;
    }
    if (absolutePath !== root && isDataParadeOutputFolder(absolutePath, entries)) {
      found.push(path.relative(root, absolutePath).split(path.sep).join("/"));
      continue;
    }
    if (depth >= MAXIMUM_SEARCH_DEPTH) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || shouldSkipDirectoryName(entry.name)) continue;
      pending.push({ absolutePath: path.join(absolutePath, entry.name), depth: depth + 1 });
    }
  }
  return found.sort();
}

function isDataParadeOutputFolder(absolutePath: string, entries: fs.Dirent[]): boolean {
  if (LEGACY_OUTPUT_DIRECTORY_NAMES.has(path.basename(absolutePath))) return true;
  const names = new Set(entries.map((entry) => entry.name));
  if (LEGACY_OUTPUT_MARKER_FILES.some((marker) => names.has(marker))) return true;
  if (names.has("dataflow.json") && KNOWLEDGE_BASE_COMPANION_ENTRIES.some((companion) => names.has(companion))) {
    return true;
  }
  return holdsOnlyOcsfArchitectureDiscoveryRecords(absolutePath, entries);
}

function holdsOnlyOcsfArchitectureDiscoveryRecords(absolutePath: string, entries: fs.Dirent[]): boolean {
  const files = entries.filter((entry) => entry.isFile());
  if (files.length === 0 || entries.some((entry) => entry.isDirectory())) return false;
  if (!files.every((file) => file.name.endsWith(".json"))) return false;
  return startsLikeOcsfArchitectureDiscoveryRecord(path.join(absolutePath, files[0].name));
}

function startsLikeOcsfArchitectureDiscoveryRecord(filePath: string): boolean {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(OCSF_SNIFF_BYTES);
    const bytesRead = fs.readSync(descriptor, buffer, 0, OCSF_SNIFF_BYTES, 0);
    return OCSF_ARCHITECTURE_DISCOVERY_MARKER.test(buffer.subarray(0, bytesRead).toString("utf8"));
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function isDirectory(candidatePath: string): boolean {
  try {
    return fs.statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
}
