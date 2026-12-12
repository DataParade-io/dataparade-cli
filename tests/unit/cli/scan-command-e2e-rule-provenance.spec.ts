import fs from "fs";
import os from "os";
import path from "path";

import { run } from "../../../src/cli";
import { dataItemFileSchema, factsFileSchema } from "../../../src/facts/schema";

/** DATAP-1009: facts.json, the data item files and provenance.jsonld carry the scanner's rule provenance. */
describe("cli scan command - rule provenance e2e", () => {
  let outDir: string;

  beforeAll(async () => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "dataparade-scan-e2e-rules-"));
    await run([
      "node",
      "cli",
      "scan",
      path.join(__dirname, "..", "..", "fixtures", "python-basic"),
      "--output",
      path.join(outDir, "dataflow.json"),
      "--no-ai-inference",
      "--skip-auto-upload",
    ]);
  }, 60000);

  afterAll(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  it("writes producedByRules on facts and a rules list in which every id resolves", () => {
    const facts = factsFileSchema.parse(JSON.parse(fs.readFileSync(path.join(outDir, "facts.json"), "utf8")));
    const rules = facts.rules ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule.id).toMatch(/^[^/]+\/.+/);
      expect(rule.reason.length).toBeGreaterThan(0);
      expect(rule.pack).toBe(rule.id.split("/")[0]);
      expect(rule.packVersion).toMatch(/^v\d+$/);
    }
    expect(rules.map((rule) => rule.id)).toEqual([...new Set(rules.map((rule) => rule.id))].sort());

    const named = new Set<string>();
    const facted = [...facts.components, ...facts.dataFlows, ...facts.dataItems];
    for (const fact of facted) for (const id of fact.producedByRules ?? []) named.add(id);
    expect(facted.some((fact) => (fact.producedByRules ?? []).length > 0)).toBe(true);

    const itemFiles = facts.dataItems.map((item) => dataItemFileSchema.parse(JSON.parse(fs.readFileSync(path.join(outDir, item.file), "utf8"))));
    for (const file of itemFiles) {
      const ids = new Set(file.rules?.map((rule) => rule.id));
      for (const id of [...(file.producedByRules ?? []), ...file.occurrences.flatMap((o) => o.producedByRules ?? [])]) {
        named.add(id);
        expect(ids.has(id)).toBe(true);
      }
    }

    const listed = new Set(rules.map((rule) => rule.id));
    for (const id of named) expect(listed.has(id)).toBe(true);
    // Only rules that a written Fact names are listed.
    for (const id of listed) expect(named.has(id)).toBe(true);
  });

  it("writes each rule as a prov:Plan that the facts' associations name", () => {
    const facts = factsFileSchema.parse(JSON.parse(fs.readFileSync(path.join(outDir, "facts.json"), "utf8")));
    const prov = JSON.parse(fs.readFileSync(path.join(outDir, "provenance.jsonld"), "utf8"));
    const graph: Array<Record<string, unknown> & { "@id": string; "@type": string | string[] }> = prov["@graph"];
    const plans = graph.filter((node) => [node["@type"]].flat().includes("dp:Rule"));
    expect(plans.map((node) => node["rdfs:label"]).sort()).toEqual((facts.rules ?? []).map((rule) => rule.id));
    const planIds = new Set(plans.map((node) => node["@id"]));
    const associations = graph.filter((node) => node["@type"] === "prov:Association");
    expect(associations.length).toBeGreaterThan(0);
    for (const association of associations) {
      for (const plan of association["prov:hadPlan"] as Array<{ "@id": string }>) expect(planIds.has(plan["@id"])).toBe(true);
    }
  });
});
