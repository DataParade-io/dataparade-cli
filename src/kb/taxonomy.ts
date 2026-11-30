import { DATA_CATEGORY_CONCEPTS } from "./data-category-catalog.generated";

/**
 * Controlled vocabularies used by interview write-back.
 *
 * Data categories are W3C DPV, DPV-PD and dpx: concepts (DATAP-961), the same concepts the
 * scanner puts on data flows, so interview answers and scan results use one vocabulary. The
 * catalog is generated from the scanner taxonomy by scripts/data-categories/. Purposes and actor
 * kinds come from DataParade-io/ontology (taxonomy/purpose.yaml, actor_kind.yaml); update them
 * together with PINNED_ONTOLOGY_*.
 */
export const DATA_CATEGORIES: readonly string[] = DATA_CATEGORY_CONCEPTS.map((concept) => concept.value);

/** The value an interview answer uses when no more specific data category fits. */
export const UNCATEGORISED_DATA_CATEGORY = "dpv:UncategorisedData";

/** `unspecified` is a Purpose only; a data category gap is dpv:UncategorisedData. */
export const PURPOSES = [
  "service_provision",
  "analytics",
  "marketing",
  "security",
  "legal_obligation",
  "research",
  "debugging",
  "unspecified",
] as const;

export const ACTOR_KINDS = ["person", "role", "persona"] as const;

export type DataCategory = string;
export type Purpose = (typeof PURPOSES)[number];
export type ActorKind = (typeof ACTOR_KINDS)[number];
