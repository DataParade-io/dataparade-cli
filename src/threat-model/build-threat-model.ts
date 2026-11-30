/**
 * Builds the threat model file (DATAP-920) from Facts with the scanner's STRIDE rules.
 * It reads only Facts, so every evidence path is already relative to the scan root.
 */
import {
  loadStrideRules,
  strideComponentKind,
  strideThreatsForComponent,
  strideThreatsForFlow,
  type ElementThreat,
} from "@dataparade/scanner";

import type { ComponentFact, DataFlowFact, FactsFile } from "../facts/schema";
import {
  THREAT_MODEL_SCHEMA_VERSION,
  threatIdForElementAndCategory,
  type ThreatElementKind,
  type ThreatFramework,
  type ThreatModelFile,
  type ThreatModelThreat,
} from "./schema";

function groupDataFlowsByComponentId(dataFlows: DataFlowFact[]): Map<string, DataFlowFact[]> {
  const dataFlowsByComponentId = new Map<string, DataFlowFact[]>();
  const addDataFlowToComponent = (componentId: string, dataFlow: DataFlowFact) => {
    const existingDataFlows = dataFlowsByComponentId.get(componentId) ?? [];
    existingDataFlows.push(dataFlow);
    dataFlowsByComponentId.set(componentId, existingDataFlows);
  };
  for (const dataFlow of dataFlows) {
    addDataFlowToComponent(dataFlow.sourceComponentId, dataFlow);
    if (dataFlow.targetComponentId !== dataFlow.sourceComponentId) {
      addDataFlowToComponent(dataFlow.targetComponentId, dataFlow);
    }
  }
  return dataFlowsByComponentId;
}

function toThreatModelThreat(
  scannerThreat: ElementThreat,
  element: { id: string; identity?: { key: string } },
  elementKind: ThreatElementKind,
  frameworkElementKind: string,
): ThreatModelThreat {
  return {
    id: threatIdForElementAndCategory({
      elementId: element.id,
      framework: scannerThreat.framework,
      category: scannerThreat.category,
    }),
    elementId: element.id,
    elementKind,
    frameworkElementKind,
    ...(element.identity ? { elementIdentityKey: element.identity.key } : {}),
    framework: scannerThreat.framework,
    category: scannerThreat.category,
    ruleStatus: scannerThreat.status,
    ruleId: scannerThreat.ruleId,
    ...(scannerThreat.statusRuleId !== undefined ? { statusRuleId: scannerThreat.statusRuleId } : {}),
    evidence: scannerThreat.evidence ?? [],
  };
}

function buildComponentThreats(component: ComponentFact, dataFlowsOfComponent: DataFlowFact[]): ThreatModelThreat[] {
  const componentForRules = { type: component.type, subType: component.subType || undefined };
  const frameworkElementKind = strideComponentKind(componentForRules);
  if (frameworkElementKind === undefined) return [];
  return strideThreatsForComponent(componentForRules, dataFlowsOfComponent).map((scannerThreat) =>
    toThreatModelThreat(scannerThreat, component, "component", frameworkElementKind),
  );
}

function buildDataFlowThreats(dataFlow: DataFlowFact): ThreatModelThreat[] {
  return strideThreatsForFlow(dataFlow).map((scannerThreat) =>
    toThreatModelThreat(scannerThreat, dataFlow, "dataFlow", "data_flow"),
  );
}

export function buildThreatModel(facts: FactsFile): ThreatModelFile {
  const strideRules = loadStrideRules();
  const dataFlowsByComponentId = groupDataFlowsByComponentId(facts.dataFlows);
  const componentThreats = facts.components.flatMap((component) =>
    buildComponentThreats(component, dataFlowsByComponentId.get(component.id) ?? []),
  );
  const dataFlowThreats = facts.dataFlows.flatMap(buildDataFlowThreats);
  const strideFramework: ThreatFramework = {
    id: strideRules.framework,
    rulesVersion: strideRules.version,
    categories: strideRules.categories.map(({ id, name }) => ({ id, name })),
  };
  return {
    schemaVersion: THREAT_MODEL_SCHEMA_VERSION,
    scan: facts.scan,
    frameworks: [strideFramework],
    threats: [...componentThreats, ...dataFlowThreats],
    unmatchedPersonSetStatuses: [],
  };
}
