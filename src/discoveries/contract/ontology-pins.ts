/** Ontology pin: DataParade-io/ontology v0.4.0 (DataCategory as W3C DPV concepts, DATAP-961; OCSF Architecture Discovery extension since 0.3.0, DATAP-696). */
export const PINNED_ONTOLOGY_VERSION = "0.4.0";
export const PINNED_ONTOLOGY_TAG = "v0.4.0";
export const PINNED_ONTOLOGY_SHA = "5b13b7224c8ea6e53a1b3e90ce14140db040530e";

/** Ontology versions whose Discovery records still load, so older KB folders can be read and migrated. */
export const READABLE_ONTOLOGY_VERSIONS = ["0.3.0", PINNED_ONTOLOGY_VERSION] as const;
