/** Ontology pin: DataParade-io/ontology v0.8.0 (Threat and ControlEvidence records, ThreatStatus taxonomy since 0.8.0, DATAP-1010; Rule class and ScanFact.produced_by_rules since 0.7.0, DATAP-1005; generated StrideCategory, DataAction, Dfd3Shape and BoundaryKind vocabularies, Boundary node and inside edge since 0.6.0; provenance as W3C PROV-O since 0.5.0, DATAP-952; DataCategory as W3C DPV concepts since 0.4.0, DATAP-961; OCSF Architecture Discovery extension since 0.3.0, DATAP-696). */
export const PINNED_ONTOLOGY_VERSION = "0.8.0";
export const PINNED_ONTOLOGY_TAG = "v0.8.0";
export const PINNED_ONTOLOGY_SHA = "f4997895c064206a06eb771a1d820f612c707a06";

/** Ontology versions whose Discovery records still load, so older KB folders can be read and migrated. These are the versions the CLI has pinned; 0.6.0 was never pinned, so no KB folder carries it. */
export const READABLE_ONTOLOGY_VERSIONS = ["0.3.0", "0.4.0", "0.5.0", "0.7.0", PINNED_ONTOLOGY_VERSION] as const;
