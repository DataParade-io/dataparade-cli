import type { ComponentFact, FactsFile } from "./kb-files";

/**
 * Questions CLI PR #38 asked that `kb brief` does not: the system boundary and duplicate-name
 * groups. Both are about Facts the scan owns, so their answers are notes for a human reviewer and
 * never land. They live here, computed from facts.json, until kb brief grows them.
 */
export const SYSTEM_TARGET = "dp:a0/system";

export interface DuplicateNameGroup {
  /** Lower-cased shared name. */
  name: string;
  componentIds: string[];
  names: string[];
}

export interface SupplementQuestion {
  slot: "system_boundary" | "duplicate_name_group";
  target: string;
  about: string;
}

export interface BriefSupplement {
  /** Sections components were found in (identity.parts.section). */
  sections: string[];
  /** Flows whose two endpoints sit in different sections. */
  crossSectionFlows: string[];
  duplicateNameGroups: DuplicateNameGroup[];
  questions: SupplementQuestion[];
}

const sectionOf = (component: ComponentFact | undefined): string | undefined => component?.identity?.parts.section || undefined;

export function duplicateGroupTarget(name: string): string {
  return `duplicate_name:${name}`;
}

export function buildSupplement(facts: FactsFile): BriefSupplement {
  const components = new Map(facts.components.map((c) => [c.id, c]));
  const sections = [...new Set(facts.components.map(sectionOf).filter((s): s is string => Boolean(s)))].sort();
  const crossSectionFlows = facts.dataFlows
    .filter((flow) => {
      const from = sectionOf(components.get(flow.sourceComponentId));
      const to = sectionOf(components.get(flow.targetComponentId));
      return Boolean(from && to && from !== to);
    })
    .map((flow) => flow.id)
    .sort();

  const byName = new Map<string, ComponentFact[]>();
  for (const component of facts.components) {
    const key = component.name.trim().toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), component]);
  }
  const duplicateNameGroups = [...byName.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([name, group]) => ({
      name,
      componentIds: group.map((c) => c.id).sort(),
      names: group.map((c) => c.name).sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const questions: SupplementQuestion[] = [];
  if (sections.length >= 2 && crossSectionFlows.length === 0) {
    questions.push({
      slot: "system_boundary",
      target: SYSTEM_TARGET,
      about: `The scan found ${sections.join(", ")} and no data flow between them. Are they all inside one system?`,
    });
  }
  for (const group of duplicateNameGroups) {
    questions.push({
      slot: "duplicate_name_group",
      target: duplicateGroupTarget(group.name),
      about: `The scan has ${group.names.map((n) => `"${n}"`).join(" and ")} (${group.componentIds.join(", ")}). Are they the same thing?`,
    });
  }
  return { sections, crossSectionFlows, duplicateNameGroups, questions };
}
