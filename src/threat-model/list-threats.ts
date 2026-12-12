/**
 * `dataparade threats` (DATAP-921): lists the threats in `.dataparade/threat-model.json`
 * without scanning again. A threat's status is the person-set status when there is one,
 * otherwise the rule status. Element names come from `facts.json` when it sits next to
 * the threat model; otherwise the element id stands in for the name.
 */
import fs from "fs";
import path from "path";

import { FactsError, readFacts } from "../facts/io";
import {
  DEFAULT_OUTPUT_DIRNAME,
  THREAT_MODEL_BASENAME,
  layoutForDir,
  type OutputLayout,
} from "../facts/layout";
import type { FactsFile } from "../facts/schema";
import { readThreatModel } from "./io";
import {
  effectiveThreatStatus,
  type EffectiveThreatStatus,
  type ThreatFramework,
  type ThreatModelFile,
  type ThreatModelThreat,
} from "./schema";

type ThreatFrameworkCategory = ThreatFramework["categories"][number];

/** Statuses in the order a listing shows them: what needs attention first. */
export const EFFECTIVE_THREAT_STATUSES: readonly EffectiveThreatStatus[] = [
  "open",
  "unknown",
  "mitigated",
  "accepted",
  "not_applicable",
];

export type ThreatListingFormat = "text" | "json" | "markdown";

export class ThreatListingError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ThreatListingError";
  }
}

export interface ThreatListingFilters {
  statuses?: EffectiveThreatStatus[];
  categoryIds?: string[];
}

export interface ListedThreat {
  threat: ThreatModelThreat;
  status: EffectiveThreatStatus;
  categoryName: string;
  elementName: string;
}

export interface ThreatListingElement {
  elementId: string;
  elementName: string;
  elementKind: ThreatModelThreat["elementKind"];
  frameworkElementKind: string;
  threats: ListedThreat[];
}

export interface ThreatCountsForCategory {
  categoryId: string;
  categoryName: string;
  countsByStatus: Record<EffectiveThreatStatus, number>;
  total: number;
}

export interface ThreatListing {
  threatModel: ThreatModelFile;
  filters: ThreatListingFilters;
  countsByCategory: ThreatCountsForCategory[];
  elements: ThreatListingElement[];
}

/**
 * The path may name the output folder, a file inside it, or a repository whose
 * `.dataparade/` folder holds the threat model.
 */
export function resolveThreatModelLayout(pathArgument: string): OutputLayout {
  const resolvedPath = path.resolve(pathArgument);
  const namesAFile = fs.existsSync(resolvedPath) ? fs.statSync(resolvedPath).isFile() : path.extname(resolvedPath) === ".json";
  if (namesAFile) {
    return layoutForDir(path.dirname(resolvedPath));
  }
  if (fs.existsSync(path.join(resolvedPath, THREAT_MODEL_BASENAME))) return layoutForDir(resolvedPath);
  const defaultOutputFolderInsideRepository = path.join(resolvedPath, DEFAULT_OUTPUT_DIRNAME);
  if (fs.existsSync(path.join(defaultOutputFolderInsideRepository, THREAT_MODEL_BASENAME))) {
    return layoutForDir(defaultOutputFolderInsideRepository);
  }
  return layoutForDir(resolvedPath);
}

function frameworkCategories(threatModel: ThreatModelFile): ThreatFrameworkCategory[] {
  return threatModel.frameworks.flatMap((framework) => framework.categories);
}

function splitCommaSeparatedValues(commaSeparatedValues: string | undefined): string[] {
  if (commaSeparatedValues === undefined) return [];
  return commaSeparatedValues
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function parseStatusFilter(commaSeparatedStatuses: string | undefined): EffectiveThreatStatus[] | undefined {
  const requestedStatuses = splitCommaSeparatedValues(commaSeparatedStatuses).map((status) => status.toLowerCase());
  if (requestedStatuses.length === 0) return undefined;
  const unknownStatuses = requestedStatuses.filter(
    (status) => !(EFFECTIVE_THREAT_STATUSES as readonly string[]).includes(status),
  );
  if (unknownStatuses.length > 0) {
    throw new ThreatListingError(
      "UNKNOWN_STATUS",
      `Unknown status ${unknownStatuses.join(", ")}. Use one or more of: ${EFFECTIVE_THREAT_STATUSES.join(", ")}`,
    );
  }
  return requestedStatuses as EffectiveThreatStatus[];
}

/** A category is named by its id (`S`) or its name (`Spoofing`), in any letter case. */
export function parseCategoryFilter(
  commaSeparatedCategories: string | undefined,
  threatModel: ThreatModelFile,
): string[] | undefined {
  const requestedCategories = splitCommaSeparatedValues(commaSeparatedCategories);
  if (requestedCategories.length === 0) return undefined;
  const categories = frameworkCategories(threatModel);
  const categoryIdForRequestedCategory = (requestedCategory: string): string | undefined =>
    categories.find(
      (category) =>
        category.id.toLowerCase() === requestedCategory.toLowerCase() ||
        category.name.toLowerCase() === requestedCategory.toLowerCase(),
    )?.id;
  const unknownCategories = requestedCategories.filter((category) => categoryIdForRequestedCategory(category) === undefined);
  if (unknownCategories.length > 0) {
    const knownCategories = categories.map((category) => `${category.id} (${category.name})`).join(", ");
    throw new ThreatListingError(
      "UNKNOWN_CATEGORY",
      `Unknown category ${unknownCategories.join(", ")}. Use one or more of: ${knownCategories}`,
    );
  }
  return [...new Set(requestedCategories.map((category) => categoryIdForRequestedCategory(category)!))];
}

export function elementNamesFromFacts(facts: FactsFile | undefined): Map<string, string> {
  const elementNamesById = new Map<string, string>();
  if (!facts) return elementNamesById;
  for (const component of facts.components) elementNamesById.set(component.id, component.name);
  for (const dataFlow of facts.dataFlows) {
    const sourceName = elementNamesById.get(dataFlow.sourceComponentId) ?? dataFlow.sourceComponentId;
    const targetName = elementNamesById.get(dataFlow.targetComponentId) ?? dataFlow.targetComponentId;
    elementNamesById.set(dataFlow.id, `${sourceName} → ${targetName}`);
  }
  return elementNamesById;
}

function readFactsBesideThreatModel(layout: OutputLayout, threatModel: ThreatModelFile): FactsFile | undefined {
  try {
    const facts = readFacts(layout);
    return facts.scan.scannedAt === threatModel.scan.scannedAt ? facts : undefined;
  } catch (error) {
    if (error instanceof FactsError || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function emptyCountsByStatus(): Record<EffectiveThreatStatus, number> {
  return Object.fromEntries(EFFECTIVE_THREAT_STATUSES.map((status) => [status, 0])) as Record<
    EffectiveThreatStatus,
    number
  >;
}

export function buildThreatListing(
  threatModel: ThreatModelFile,
  facts: FactsFile | undefined,
  filters: ThreatListingFilters,
): ThreatListing {
  const elementNamesById = elementNamesFromFacts(facts);
  const categories = frameworkCategories(threatModel);
  const categoryNamesById = new Map(categories.map((category) => [category.id, category.name]));

  const listedThreats: ListedThreat[] = threatModel.threats
    .map((threat) => ({
      threat,
      status: effectiveThreatStatus(threat),
      categoryName: categoryNamesById.get(threat.category) ?? threat.category,
      elementName: elementNamesById.get(threat.elementId) ?? threat.elementId,
    }))
    .filter((listedThreat) => !filters.statuses || filters.statuses.includes(listedThreat.status))
    .filter((listedThreat) => !filters.categoryIds || filters.categoryIds.includes(listedThreat.threat.category));

  const countsByCategory: ThreatCountsForCategory[] = categories
    .filter((category) => !filters.categoryIds || filters.categoryIds.includes(category.id))
    .map((category) => {
      const countsByStatus = emptyCountsByStatus();
      let total = 0;
      for (const listedThreat of listedThreats) {
        if (listedThreat.threat.category !== category.id) continue;
        countsByStatus[listedThreat.status] += 1;
        total += 1;
      }
      return { categoryId: category.id, categoryName: category.name, countsByStatus, total };
    });

  const elementsById = new Map<string, ThreatListingElement>();
  for (const listedThreat of listedThreats) {
    const { threat } = listedThreat;
    let element = elementsById.get(threat.elementId);
    if (!element) {
      element = {
        elementId: threat.elementId,
        elementName: listedThreat.elementName,
        elementKind: threat.elementKind,
        frameworkElementKind: threat.frameworkElementKind,
        threats: [],
      };
      elementsById.set(threat.elementId, element);
    }
    element.threats.push(listedThreat);
  }

  return { threatModel, filters, countsByCategory, elements: [...elementsById.values()] };
}

export function listThreats(
  pathArgument: string,
  options: { status?: string; category?: string },
): ThreatListing {
  const layout = resolveThreatModelLayout(pathArgument);
  const threatModel = readThreatModel(layout);
  const filters: ThreatListingFilters = {
    statuses: parseStatusFilter(options.status),
    categoryIds: parseCategoryFilter(options.category, threatModel),
  };
  return buildThreatListing(threatModel, readFactsBesideThreatModel(layout, threatModel), filters);
}

function describeElementKind(element: ThreatListingElement): string {
  const elementKindLabel = element.elementKind === "dataFlow" ? "data flow" : "component";
  return element.frameworkElementKind === "data_flow"
    ? elementKindLabel
    : `${elementKindLabel}, ${element.frameworkElementKind.replace(/_/g, " ")}`;
}

function describeStatus(listedThreat: ListedThreat): string {
  const { personSetStatus, ruleStatus } = listedThreat.threat;
  if (!personSetStatus) return listedThreat.status;
  const personSetDetails = [personSetStatus.by, personSetStatus.note].filter(Boolean).join(": ");
  const ruleStatusNote = personSetStatus.status === ruleStatus ? "" : `, rule says ${ruleStatus}`;
  return `${listedThreat.status} (set by a person${personSetDetails ? `, ${personSetDetails}` : ""}${ruleStatusNote})`;
}

function describeCounts(countsForCategory: ThreatCountsForCategory): string {
  const nonZeroCounts = EFFECTIVE_THREAT_STATUSES.filter((status) => countsForCategory.countsByStatus[status] > 0).map(
    (status) => `${countsForCategory.countsByStatus[status]} ${status}`,
  );
  return nonZeroCounts.length > 0 ? nonZeroCounts.join(", ") : "none";
}

function describeScan(threatModel: ThreatModelFile): string {
  const rulesVersions = threatModel.frameworks.map((framework) => `${framework.id} rules v${framework.rulesVersion}`);
  return `${threatModel.scan.projectName}, scanned ${threatModel.scan.scannedAt}, ${rulesVersions.join(", ")}`;
}

export function renderThreatListingAsText(listing: ThreatListing): string {
  const outputLines: string[] = [`Threats in ${describeScan(listing.threatModel)}`, ""];
  for (const countsForCategory of listing.countsByCategory) {
    outputLines.push(`${countsForCategory.categoryId} ${countsForCategory.categoryName}: ${describeCounts(countsForCategory)}`);
  }
  if (listing.elements.length === 0) {
    outputLines.push("", "No threats match.");
    return `${outputLines.join("\n")}\n`;
  }
  for (const element of listing.elements) {
    outputLines.push("", `${element.elementName} (${describeElementKind(element)})`);
    for (const listedThreat of element.threats) {
      outputLines.push(`  ${listedThreat.threat.category} ${listedThreat.categoryName}: ${describeStatus(listedThreat)}`);
      for (const evidence of listedThreat.threat.evidence) {
        outputLines.push(`    ${evidence.control} at ${evidence.filePath}:${evidence.line}`);
      }
    }
  }
  return `${outputLines.join("\n")}\n`;
}

function escapeMarkdownTableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function renderThreatListingAsMarkdown(listing: ThreatListing): string {
  const statusColumns = EFFECTIVE_THREAT_STATUSES;
  const outputLines: string[] = [
    `# Threats in ${listing.threatModel.scan.projectName}`,
    "",
    `Scanned ${listing.threatModel.scan.scannedAt}. ${listing.threatModel.frameworks
      .map((framework) => `${framework.id} rules v${framework.rulesVersion}`)
      .join(", ")}.`,
    "",
    `| Category | ${statusColumns.join(" | ")} | Total |`,
    `| --- | ${statusColumns.map(() => "---:").join(" | ")} | ---: |`,
  ];
  for (const countsForCategory of listing.countsByCategory) {
    const statusCounts = statusColumns.map((status) => String(countsForCategory.countsByStatus[status]));
    outputLines.push(
      `| ${countsForCategory.categoryId} ${countsForCategory.categoryName} | ${statusCounts.join(" | ")} | ${countsForCategory.total} |`,
    );
  }
  if (listing.elements.length === 0) {
    outputLines.push("", "No threats match.");
    return `${outputLines.join("\n")}\n`;
  }
  for (const element of listing.elements) {
    outputLines.push(
      "",
      `## ${escapeMarkdownTableCell(element.elementName)} (${describeElementKind(element)})`,
      "",
      "| Category | Status | Evidence |",
      "| --- | --- | --- |",
    );
    for (const listedThreat of element.threats) {
      const evidence = listedThreat.threat.evidence
        .map((evidenceLine) => `${evidenceLine.control} at \`${evidenceLine.filePath}:${evidenceLine.line}\``)
        .join("<br>");
      outputLines.push(
        `| ${listedThreat.threat.category} ${listedThreat.categoryName} | ${escapeMarkdownTableCell(describeStatus(listedThreat))} | ${evidence} |`,
      );
    }
  }
  return `${outputLines.join("\n")}\n`;
}

export function renderThreatListingAsJson(listing: ThreatListing): string {
  const jsonListing = {
    scan: listing.threatModel.scan,
    frameworks: listing.threatModel.frameworks,
    filters: listing.filters,
    countsByCategory: listing.countsByCategory,
    elements: listing.elements.map((element) => ({
      elementId: element.elementId,
      elementName: element.elementName,
      elementKind: element.elementKind,
      frameworkElementKind: element.frameworkElementKind,
      threats: element.threats.map((listedThreat) => ({
        ...listedThreat.threat,
        status: listedThreat.status,
        categoryName: listedThreat.categoryName,
      })),
    })),
  };
  return `${JSON.stringify(jsonListing, null, 2)}\n`;
}

export function renderThreatListing(listing: ThreatListing, format: ThreatListingFormat): string {
  if (format === "json") return renderThreatListingAsJson(listing);
  if (format === "markdown") return renderThreatListingAsMarkdown(listing);
  return renderThreatListingAsText(listing);
}
