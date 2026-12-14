# A0 discoveries helpers (DATAP-699)

This folder held the A0 diagram projector, an eval script that drew a scan's diagram as D2 source and an inline SVG (`project-a0-diagram`). That prototype was removed; the app draws diagrams now.

What remains is still used:

- `a0-discoveries-document.schema.ts` validates the discoveries document. The scan imports it at run time through `src/discoveries/project-ocsf-to-discoveries-document.ts` and `src/discoveries/project-collected-diagram.ts` (`dataparade scan` → `src/output/write-scan-discoveries.ts`). Do not move or delete it without updating those imports.
- The other modules are eval helpers. Some re-export code from `src/discoveries/`; `brief-graph-input.ts`, `build-a0-discoveries-document.ts`, `load-discovery-seed.ts` and `fixtures/` were used by the projector and are now unused.
