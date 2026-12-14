import fs from "fs";
import path from "path";

/**
 * The parts of a knowledge base (.dataparade/) the eval reads. The CLI writes these files; the
 * eval never writes facts.json or answers.json except to simulate a hand edit in a test.
 */
export interface FactIdentity {
  kind: string;
  key: string;
  parts: Record<string, string>;
  duplicateIndex?: number;
}

export interface ComponentFact {
  id: string;
  name: string;
  type: string;
  subType: string;
  identity?: FactIdentity;
}

export interface DataFlowFact {
  id: string;
  sourceComponentId: string;
  targetComponentId: string;
  type: string;
  identity?: FactIdentity;
}

export interface FactsFile {
  components: ComponentFact[];
  dataFlows: DataFlowFact[];
}

export interface StoredAnswer {
  id: string;
  factId: string;
  action: "set" | "remove";
  property?: string;
  value?: unknown;
  by: string;
  at: string;
  source: string;
  evidence?: string;
  briefSha?: string;
  skillSha?: string;
}

export interface DiagramEdge {
  id: string;
  source: string;
  target: string;
  data: {
    privacy: { dataCategories: string[] | null; purpose: string | null; slotStatus: string };
    properties?: { engineering?: { flowKind?: string } };
  };
}

export interface DiagramFile {
  graph: { nodes: Array<{ id: string }>; edges: DiagramEdge[] };
}

/** One node of provenance.jsonld's @graph (W3C PROV-O). */
export interface ProvNode {
  "@id": string;
  "@type"?: string | string[];
  "dp:fact_id"?: string;
  "prov:wasDerivedFrom"?: Array<{ "@id": string }>;
  "dp:produced_by_rules"?: Array<{ "@id": string }>;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export const kbFiles = {
  facts: (kbDir: string) => readJson<FactsFile>(path.join(kbDir, "facts.json")),
  answers: (kbDir: string): StoredAnswer[] => {
    const file = path.join(kbDir, "answers.json");
    return fs.existsSync(file) ? readJson<{ answers: StoredAnswer[] }>(file).answers : [];
  },
  diagram: (kbDir: string) => readJson<DiagramFile>(path.join(kbDir, "diagram.json")),
  provenance: (kbDir: string): ProvNode[] => {
    const file = path.join(kbDir, "provenance.jsonld");
    return fs.existsSync(file) ? (readJson<{ "@graph"?: ProvNode[] }>(file)["@graph"] ?? []) : [];
  },
  briefExists: (kbDir: string, sha: string) => fs.existsSync(path.join(kbDir, "briefs", `${sha}.json`)),
};

/** Identity keys by Fact id, for components and flows. */
export function identityKeys(facts: FactsFile): Map<string, string> {
  const keys = new Map<string, string>();
  for (const fact of [...facts.components, ...facts.dataFlows]) {
    if (fact.identity) keys.set(fact.id, fact.identity.key);
  }
  return keys;
}
