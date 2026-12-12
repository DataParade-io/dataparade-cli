import fs from "fs";

import { readAnswers } from "../../../src/facts/io";
import type { FactsFile } from "../../../src/facts/schema";
import { writeKbBrief } from "../../../src/kb/brief";
import { landInterviewAnswer, landReviewAnswer } from "../../../src/kb/land";
import {
  buildW3cProvDocument,
  factIri,
  scanRunIri,
  type JsonLdNode,
  type W3cProvJsonLdDocument,
} from "../../../src/provenance/build-w3c-prov-document";
import { writeKnowledgeBaseProvenance } from "../../../src/provenance/write-w3c-prov-document";
import { makeKbDir, sampleFacts } from "../../helpers/facts-fixture";

const scanStamps = {
  scannerCommit: "798ba353eff174ae0210df166c55ea6aef351b97",
  cliVersion: "0.1.1",
  catalogHash: "sha256:e719c413f7c8a6d8",
  configHash: "sha256:5b56f41c03ad9c2e",
  aiInference: false,
  structureGraph: true,
  commitSha: "a7501de549034e2fbffbe8161493f81743d73f18",
  dirty: false,
  rootCommitSha: null,
  scanRoot: "",
};

function sampleFactsWithStampsAndInfrastructure(): { facts: FactsFile; files: ReturnType<typeof sampleFacts>["files"] } {
  const { facts, files } = sampleFacts();
  facts.scan.stamps = scanStamps;
  facts.scan.gitBranch = "main";
  facts.components.push({
    id: "cmp_bucket",
    identity: { kind: "component", key: "tf:aws_s3_bucket.uploads", parts: { scheme: "tf", terraformAddress: "aws_s3_bucket.uploads" } },
    name: "uploads",
    type: "asset",
    subType: "object_storage",
    confidence: 0.92,
    sourceLocations: [{ filePath: "terraform/storage.tf", startLine: 4, endLine: 12 }],
    codeRefs: [],
  });
  facts.dataFlows[0] = {
    ...facts.dataFlows[0],
    dataCategories: ["pd:EmailAddress", "dpx:AccessToken", "pd:EmailAddress", "not a concept"],
    sourceLocations: [{ filePath: "backend/src/mail.ts", startLine: 10, endLine: 14 }],
    authentication: { status: "seen", kinds: ["api_key"], evidence: [{ kind: "api_key", filePath: "backend/src/mail.ts", line: 11 }] },
  };
  return { facts, files };
}

function nodeById(document: W3cProvJsonLdDocument, id: string): JsonLdNode {
  const node = document["@graph"].find((candidate) => candidate["@id"] === id);
  if (!node) throw new Error(`no node ${id}`);
  return node;
}

function typesOf(node: JsonLdNode): string[] {
  return Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
}

function referencedIds(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.map((reference) => (reference as { "@id": string })["@id"]);
}

describe("W3C PROV provenance document", () => {
  it("models the scan as a prov:Activity run by the CLI under the pattern catalog plan", () => {
    const { facts, files } = sampleFactsWithStampsAndInfrastructure();
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });

    expect(document["@context"].prov).toBe("http://www.w3.org/ns/prov#");
    expect(document["@type"]).toBe("prov:Bundle");
    const scanRun = nodeById(document, scanRunIri(facts));
    expect(typesOf(scanRun)).toEqual(["prov:Activity", "dp:ScanRun"]);
    expect(scanRun["prov:endedAtTime"]).toEqual({ "@value": facts.scan.scannedAt, "@type": "xsd:dateTime" });
    expect(referencedIds(scanRun["prov:used"])).toEqual([
      `dp:source/git/${scanStamps.commitSha}`,
      "dp:scan/config/5b56f41c03ad9c2e",
    ]);
    expect(referencedIds(scanRun["prov:wasAssociatedWith"])).toEqual(["dp:agent/software/dataparade-cli/0.0.27"]);
    expect(scanRun["prov:qualifiedAssociation"]).toEqual({
      "@type": "prov:Association",
      "prov:agent": { "@id": "dp:agent/software/dataparade-cli/0.0.27" },
      "prov:hadPlan": { "@id": "dp:scanner/pattern-catalog/e719c413f7c8a6d8" },
    });
    expect(typesOf(nodeById(document, "dp:agent/software/dataparade-cli/0.0.27"))).toContain("prov:SoftwareAgent");
    expect(typesOf(nodeById(document, "dp:scanner/pattern-catalog/e719c413f7c8a6d8"))).toContain("prov:Plan");
    expect(nodeById(document, `dp:source/git/${scanStamps.commitSha}`)["dp:git_branch"]).toBe("main");
  });

  it("associates the AI inference agent only when the scan used AI inference", () => {
    const { facts, files } = sampleFactsWithStampsAndInfrastructure();
    facts.scan.stamps = { ...scanStamps, aiInference: true };
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });
    expect(referencedIds(nodeById(document, scanRunIri(facts))["prov:wasAssociatedWith"])).toContain(
      "dp:agent/software/dataparade-ai-inference",
    );
  });

  it("generates every Fact from the scan and derives it from its source regions", () => {
    const { facts, files } = sampleFactsWithStampsAndInfrastructure();
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });
    const revision = `dp:source/git/${scanStamps.commitSha}`;

    for (const factId of [...facts.components, ...facts.dataFlows, ...facts.dataItems].map((fact) => fact.id)) {
      const factNode = nodeById(document, factIri(factId));
      expect(typesOf(factNode)).toContain("prov:Entity");
      expect(factNode["prov:wasGeneratedBy"]).toEqual({ "@id": scanRunIri(facts) });
    }

    const api = nodeById(document, factIri("cmp_api"));
    expect(referencedIds(api["prov:wasDerivedFrom"])).toEqual([`${revision}/file/backend/src/main.ts/lines/1-1`]);
    const region = nodeById(document, `${revision}/file/backend/src/main.ts/lines/1-1`);
    expect(typesOf(region)).toEqual(["prov:Entity", "dp:SourceRegion"]);
    expect(region["dp:in_revision"]).toEqual({ "@id": revision });

    const email = nodeById(document, factIri("data_item:pd:EmailAddress"));
    expect(referencedIds(email["prov:wasDerivedFrom"])).toEqual([
      `${revision}/file/src/a.ts/lines/3-3`,
      `${revision}/file/src/b.ts/lines/9-9`,
      `${revision}/file/src/c.ts/lines/1-1`,
    ]);

    const mailFlow = nodeById(document, factIri("flow_mail"));
    expect(mailFlow["dp:source"]).toEqual({ "@id": factIri("cmp_api") });
    expect(mailFlow["dp:target"]).toEqual({ "@id": factIri("cmp_mail") });
    expect(referencedIds(mailFlow["prov:wasDerivedFrom"])).toEqual([
      `${revision}/file/backend/src/mail.ts/lines/10-14`,
      `${revision}/file/backend/src/mail.ts/lines/11-11`,
    ]);
  });

  it("names each rule as a prov:Plan and links the Facts' associations to their plans with prov:hadPlan (DATAP-1009)", () => {
    const { facts, files } = sampleFactsWithStampsAndInfrastructure();
    facts.rules = [
      { id: "db-clients/python-psycopg2-creation", reason: "Opens a Postgres connection.", pack: "db-clients", packVersion: "v1" },
      { id: "pii-signals/first-name", reason: "Names a first name.", pack: "pii-signals", packVersion: "v1" },
      { id: "unused/rule", reason: "No Fact names it.", pack: "unused", packVersion: "v1" },
    ];
    facts.components[0]!.producedByRules = ["db-clients/python-psycopg2-creation"];
    facts.dataFlows[0]!.producedByRules = ["db-clients/python-psycopg2-creation"];
    facts.dataItems[0]!.producedByRules = ["db-clients/python-psycopg2-creation", "pii-signals/first-name"];
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });

    const rule = nodeById(document, "dp:rule/db-clients/python-psycopg2-creation");
    expect(typesOf(rule)).toEqual(["prov:Entity", "prov:Plan", "dp:Rule"]);
    expect(rule).toMatchObject({ "dp:reason": "Opens a Postgres connection.", "dp:pack": "db-clients", "dp:pack_version": "v1" });
    const ruleIds = document["@graph"].filter((node) => typesOf(node).includes("dp:Rule")).map((node) => node["@id"]);
    expect(ruleIds).toEqual(["dp:rule/db-clients/python-psycopg2-creation", "dp:rule/pii-signals/first-name"]);

    const api = nodeById(document, factIri("cmp_api"));
    expect(referencedIds(api["dp:produced_by_rules"])).toEqual(["dp:rule/db-clients/python-psycopg2-creation"]);
    expect(document["@graph"].some((node) => "dp:generation_association" in node)).toBe(false);
    expect(nodeById(document, factIri("flow_mail"))["dp:produced_by_rules"]).toEqual(api["dp:produced_by_rules"]);

    const item = nodeById(document, factIri("data_item:pd:EmailAddress"));
    expect(referencedIds(item["dp:produced_by_rules"])).toEqual(["dp:rule/db-clients/python-psycopg2-creation", "dp:rule/pii-signals/first-name"]);
    expect(nodeById(document, factIri("cmp_mail"))).not.toHaveProperty("dp:produced_by_rules");

    // Each distinct rule set is one association of the scan run, with the rules as prov:hadPlan.
    const associationNodes = document["@graph"].filter((node) => node["@type"] === "prov:Association");
    expect(associationNodes.map((node) => referencedIds(node["prov:hadPlan"]))).toEqual(
      expect.arrayContaining([["dp:rule/db-clients/python-psycopg2-creation"], ["dp:rule/db-clients/python-psycopg2-creation", "dp:rule/pii-signals/first-name"]]),
    );
    expect(associationNodes).toHaveLength(2);

    // The scan run keeps the pattern catalog plan and adds the associations.
    const scanRun = nodeById(document, scanRunIri(facts));
    const associations = scanRun["prov:qualifiedAssociation"] as Array<Record<string, unknown>>;
    expect(associations[0]!["prov:hadPlan"]).toEqual({ "@id": "dp:scanner/pattern-catalog/e719c413f7c8a6d8" });
    expect(associations.slice(1).map((a) => a["@id"])).toEqual(associationNodes.map((node) => node["@id"]));
    expect(nodeById(document, "dp:scanner/pattern-catalog/e719c413f7c8a6d8")["dp:catalog_hash"]).toBe(scanStamps.catalogHash);
  });

  it("links the W3C DPV categories the scanner wrote with dpv:hasData", () => {
    const { facts, files } = sampleFactsWithStampsAndInfrastructure();
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });

    expect(document["@context"]).toMatchObject({
      dpv: "https://w3id.org/dpv#",
      pd: "https://w3id.org/dpv/pd#",
      dpx: "https://dataparade.io/ns/dpx#",
    });
    expect(nodeById(document, factIri("flow_mail"))["dpv:hasData"]).toEqual([
      { "@id": "pd:EmailAddress" },
      { "@id": "dpx:AccessToken" },
    ]);
    expect(nodeById(document, factIri("data_item:pd:EmailAddress"))["dpv:hasData"]).toEqual([{ "@id": "pd:EmailAddress" }]);
    expect(nodeById(document, factIri("flow_login"))["dpv:hasData"]).toBeUndefined();
  });

  it("marks Facts found in Terraform as infrastructure as code", () => {
    const { facts, files } = sampleFactsWithStampsAndInfrastructure();
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });
    expect(nodeById(document, factIri("cmp_bucket"))["dp:evidence_channel"]).toBe("infrastructure_as_code");
    expect(nodeById(document, factIri("cmp_api"))["dp:evidence_channel"]).toBe("code");
  });

  it("falls back to a working-copy revision for scans outside Git or without stamps", () => {
    const { facts, files } = sampleFacts();
    const document = buildW3cProvDocument({ facts, dataItemFiles: files, answers: [] });
    const scanRun = nodeById(document, scanRunIri(facts));
    const [revision] = referencedIds(scanRun["prov:used"]);
    expect(revision).toMatch(/^dp:source\/working-copy\/[0-9a-f]{16}$/);
    expect(scanRun["prov:qualifiedAssociation"]).toBeUndefined();
  });

  it("is the same document for the same knowledge base", () => {
    const first = sampleFactsWithStampsAndInfrastructure();
    const second = sampleFactsWithStampsAndInfrastructure();
    expect(JSON.stringify(buildW3cProvDocument({ facts: first.facts, dataItemFiles: first.files, answers: [] }))).toBe(
      JSON.stringify(buildW3cProvDocument({ facts: second.facts, dataItemFiles: second.files, answers: [] })),
    );
  });
});

describe("W3C PROV provenance of answers", () => {
  let paths: ReturnType<typeof makeKbDir>;
  beforeEach(() => {
    paths = makeKbDir();
  });
  afterEach(() => {
    fs.rmSync(paths.dir, { recursive: true, force: true });
  });

  it("attributes each answer to its person and revises the earlier answer for the same Fact and property", () => {
    fs.mkdirSync(paths.evidenceDir, { recursive: true });
    fs.writeFileSync(`${paths.dir}/evidence/s.md`, "Q/A");
    const { sha } = writeKbBrief(paths);
    const land = (value: string, now: Date) =>
      landInterviewAnswer(paths, { briefSha: sha, target: "flow_mail", slot: "purpose", value, reviewer: "dev@example.com", evidence: "evidence/s.md", skillSha: "f".repeat(40), now });
    const first = land("marketing", new Date("2026-10-10T10:00:00.000Z"));
    const second = land("service_provision", new Date("2026-10-10T11:00:00.000Z"));
    landReviewAnswer(paths, { target: "cmp_mail", action: "set", property: "name", value: "SendGrid Inc", reviewer: "lead@example.com" });

    writeKnowledgeBaseProvenance(paths);
    const document = JSON.parse(fs.readFileSync(paths.provenancePath, "utf8")) as W3cProvJsonLdDocument;

    const secondAnswer = nodeById(document, `dp:answer/${second.id}`);
    expect(typesOf(secondAnswer)).toEqual(["prov:Entity", "dp:Answer"]);
    expect(secondAnswer["dp:asserts"]).toEqual({ "@id": factIri("flow_mail") });
    expect(secondAnswer["dp:asserted_slot"]).toBe("purpose");
    expect(secondAnswer["dp:asserted_value"]).toBe("service_provision");
    expect(secondAnswer["dp:raw_evidence_ref"]).toBe("evidence/s.md");
    expect(secondAnswer["prov:wasAttributedTo"]).toEqual({ "@id": "dp:agent/person/dev%40example.com" });
    expect(secondAnswer["prov:wasRevisionOf"]).toEqual({ "@id": `dp:answer/${first.id}` });
    expect(nodeById(document, `dp:answer/${first.id}`)["prov:wasRevisionOf"]).toBeUndefined();

    const interviewSession = nodeById(document, `dp:answer/${second.id}/activity`);
    expect(typesOf(interviewSession)).toEqual(["prov:Activity", "dp:InterviewSession"]);
    expect(interviewSession["prov:used"]).toEqual({ "@id": `dp:kb/brief/${sha}` });
    expect(interviewSession["prov:qualifiedAssociation"]).toMatchObject({ "prov:hadPlan": { "@id": `dp:interview/skill/${"f".repeat(40)}` } });

    const reviewAnswerId = readAnswers(paths).answers.find((answer) => answer.source === "review")!.id;
    expect(typesOf(nodeById(document, `dp:answer/${reviewAnswerId}/activity`))).toContain("dp:ReviewSession");
    expect(typesOf(nodeById(document, "dp:agent/person/lead%40example.com"))).toEqual(["prov:Agent", "prov:Person"]);
  });

  it("refreshes provenance.jsonld when an answer lands and the scan wrote one", () => {
    writeKnowledgeBaseProvenance(paths);
    const landed = landReviewAnswer(paths, { target: "cmp_mail", action: "set", property: "name", value: "SendGrid Inc", reviewer: "lead@example.com" });
    const document = JSON.parse(fs.readFileSync(paths.provenancePath, "utf8")) as W3cProvJsonLdDocument;
    expect(nodeById(document, `dp:answer/${landed.id}`)["dp:asserted_value"]).toBe("SendGrid Inc");
  });

  it("does not create provenance.jsonld on a land when the scan did not write one", () => {
    landReviewAnswer(paths, { target: "cmp_mail", action: "set", property: "name", value: "SendGrid Inc", reviewer: "lead@example.com" });
    expect(fs.existsSync(paths.provenancePath)).toBe(false);
  });
});
