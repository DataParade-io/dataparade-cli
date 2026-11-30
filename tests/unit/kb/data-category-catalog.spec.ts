import fs from "fs";
import path from "path";
import { parse as parseYaml } from "yaml";

import {
  DATA_CATEGORY_CONCEPTS,
  DATA_CATEGORY_SCANNER_TAXONOMY_VERSION,
  findDataCategoryConcept,
  isSensitiveDataCategory,
  resolveCatalogDataCategoryValue,
} from "../../../src/kb/data-category-catalog.generated";

interface ScannerTaxonomyDocument {
  version: string;
  concepts: Array<{ id: string; broader: string }>;
}

function readPinnedScannerTaxonomy(): ScannerTaxonomyDocument {
  let scannerPackageDirectory = path.dirname(require.resolve("@dataparade/scanner"));
  while (!fs.existsSync(path.join(scannerPackageDirectory, "patterns", "personal-data-taxonomy.yaml"))) {
    const parentDirectory = path.dirname(scannerPackageDirectory);
    if (parentDirectory === scannerPackageDirectory) throw new Error("Scanner personal-data taxonomy not found");
    scannerPackageDirectory = parentDirectory;
  }
  const taxonomyPath = path.join(scannerPackageDirectory, "patterns", "personal-data-taxonomy.yaml");
  return parseYaml(fs.readFileSync(taxonomyPath, "utf8")) as ScannerTaxonomyDocument;
}

describe("data category catalog (DATAP-961)", () => {
  const scannerTaxonomy = readPinnedScannerTaxonomy();

  it("was generated from the pinned scanner's taxonomy", () => {
    expect(DATA_CATEGORY_SCANNER_TAXONOMY_VERSION).toBe(String(scannerTaxonomy.version));
  });

  it("lists every concept the pinned scanner can put on a data flow, under the same parent", () => {
    for (const scannerConcept of scannerTaxonomy.concepts) {
      const catalogConcept = findDataCategoryConcept(scannerConcept.id);
      expect(catalogConcept).toBeDefined();
      expect(catalogConcept?.parent).toBe(scannerConcept.broader);
    }
  });

  it("names every concept as a DPV, DPV-PD or dpx compact IRI with a label", () => {
    for (const concept of DATA_CATEGORY_CONCEPTS) {
      expect(concept.value).toMatch(/^(dpv|pd|dpx):[A-Z][A-Za-z0-9]*$/);
      expect(concept.label.length).toBeGreaterThan(0);
    }
  });

  it("maps the ontology v0.3.0 interview categories to DPV concepts", () => {
    const interviewCategories = [
      "personal",
      "identifiers",
      "contact",
      "demographic",
      "credentials",
      "financial",
      "health",
      "location",
      "communications",
      "commercial",
      "other",
    ];
    for (const interviewCategory of interviewCategories) {
      expect(resolveCatalogDataCategoryValue(interviewCategory)).toMatch(/^(dpv|pd):/);
    }
    expect(resolveCatalogDataCategoryValue("credentials")).toBe("pd:Authenticating");
  });

  it("marks authentication, health and financial data as sensitive", () => {
    expect(isSensitiveDataCategory("pd:Password")).toBe(true);
    expect(isSensitiveDataCategory("dpx:AccessToken")).toBe(true);
    expect(isSensitiveDataCategory("pd:MedicalHealth")).toBe(true);
    expect(isSensitiveDataCategory("pd:PaymentCardNumber")).toBe(true);
    expect(isSensitiveDataCategory("pd:EmailAddress")).toBe(false);
  });
});
