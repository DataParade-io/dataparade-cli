/** Ontology pin: DataParade-io/ontology v0.5.0 (provenance as W3C PROV-O, DATAP-952; DataCategory as W3C DPV concepts since 0.4.0, DATAP-961; OCSF Architecture Discovery extension since 0.3.0, DATAP-696). */
export const PINNED_ONTOLOGY_VERSION = "0.5.0";
export const PINNED_ONTOLOGY_TAG = "v0.5.0";
export const PINNED_ONTOLOGY_SHA = "c1ab338f47489490f766104184b758d17a145379";

/** Ontology versions whose Discovery records still load, so older KB folders can be read and migrated. */
export const READABLE_ONTOLOGY_VERSIONS = ["0.3.0", "0.4.0", PINNED_ONTOLOGY_VERSION] as const;
