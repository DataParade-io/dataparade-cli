import fs from "fs";
import os from "os";
import path from "path";

import type { DataParadeGraph } from "@dataparade/scanner";

import type { OrchestratorScanResult } from "../../../src/core/pipeline/orchestrator-result";
import { buildFacts } from "../../../src/facts/build-facts";
import { readAnswers, readDataItemFiles, readFacts, writeFactsOutput, appendAnswers } from "../../../src/facts/io";
import { layoutForDir } from "../../../src/facts/layout";
import { dataFlowFactSchema, dataItemFileSchema, factsFileSchema } from "../../../src/facts/schema";

const ROOT = "/Users/dev/projects/shop";

function scanResult(): OrchestratorScanResult {
  return {
    scanResult: {
      components: [
        { id: "cmp_api", name: "api", type: "asset", subType: "service", confidence: 0.9, detectedFrom: [], sourceLocations: [{ filePath: `${ROOT}/src/api.ts`, startLine: 1, endLine: 2 }], properties: {} },
        { id: "cmp_mail", name: "Sendgrid", type: "third_party", confidence: 0.8, detectedFrom: [], sourceLocations: [], properties: {} },
      ],
      dataFlows: [
        { id: "flow_mail", sourceComponentId: "cmp_api", targetComponentId: "cmp_mail", type: "api_call", confidence: 0.9, sourceLocations: [{ filePath: "src/api.ts", startLine: 5, endLine: 5 }] },
      ],
    },
    files: [],
    findings: [],
    occurrences: [
      { id: "occurrence:pd:EmailAddress:src/api.ts:4", filePath: "src/api.ts", startLine: 4, endLine: 4, code: "const email", labels: ["pd:EmailAddress"], group: "pd:EmailAddress:customer", groupBasis: "column", declaration: { line: 3, kind: "const" } },
      { id: "occurrence:pd:EmailAddress:src/api.ts:3", filePath: "src/api.ts", startLine: 3, endLine: 3, labels: [], group: "pd:EmailAddress:customer", groupBasis: "column" },
      { id: `occurrence:pd:EmailAddress:${ROOT}/src/abs.ts:9`, filePath: `${ROOT}/src/abs.ts`, startLine: 9, endLine: 9, labels: [] },
      { id: "occurrence:Credit Card:src/pay.ts:2", filePath: "src/pay.ts", startLine: 2, endLine: 2, labels: [], location: "comment" },
    ],
    dataItems: [
      { id: "data_item:pd:EmailAddress", labels: ["pd:EmailAddress"], occurrenceIds: ["occurrence:pd:EmailAddress:src/api.ts:4", "occurrence:pd:EmailAddress:src/api.ts:3", `occurrence:pd:EmailAddress:${ROOT}/src/abs.ts:9`], groups: [{ id: "pd:EmailAddress:customer", occurrenceIds: ["occurrence:pd:EmailAddress:src/api.ts:4", "occurrence:pd:EmailAddress:src/api.ts:3"] }] },
      { id: "data_item:Credit Card", labels: [], occurrenceIds: ["occurrence:Credit Card:src/pay.ts:2"] },
    ],
  } as unknown as OrchestratorScanResult;
}

function graph(): DataParadeGraph {
  const base = { confidence: "EXTRACTED", confidence_score: 1, source_file: null, source_location: null } as const;
  return {
    directed: true,
    multigraph: false,
    graph: { schema: "dataparade-graph/1" },
    nodes: [],
    links: [
      { ...base, source: "dp::occurrence:pd:EmailAddress:src/api.ts:4", target: "src_api_ts_handler", relation: "occurs_in", target_kind: "function", target_file: "src/api.ts", target_line: 3 },
      { ...base, source: "dp::cmp_api", target: `${ROOT}/src/api.ts`, relation: "defined_in", target_kind: "file", target_file: `${ROOT}/src/api.ts`, target_line: 1 },
      { ...base, source: "dp::flow_mail", target: "src_api_ts_send", relation: "observed_in", target_kind: "function", target_file: "src/api.ts", target_line: 5 },
      { ...base, source: "dp::occurrence:pd:EmailAddress:src/api.ts:4", target: "dp::occurrence:pd:EmailAddress:src/api.ts:3", relation: "declared_by", declaration_kind: "const" },
      { ...base, source: "dp::occurrence:pd:EmailAddress:src/api.ts:4", target: "dp::group:pd:EmailAddress:customer", relation: "occurrence_of" },
      { ...base, source: "dp::group:pd:EmailAddress:customer", target: "dp::data_item:pd:EmailAddress", relation: "part_of" },
      { ...base, source: "dp::group:pd:EmailAddress:customer", target: "dp::cmp_api", relation: "handled_by", confidence: "INFERRED", confidence_score: 0.65, basis: "same_file" },
      { ...base, source: "dp::group:pd:EmailAddress:customer", target: "dp::cmp_api", relation: "handled_by", confidence: "INFERRED", confidence_score: 0.65, basis: "same_file" },
      { ...base, source: "dp::cmp_api", target: "dp::flow_mail", relation: "sends" },
      { ...base, source: "dp::flow_mail", target: "dp::cmp_mail", relation: "delivers_to" },
    ],
  } as unknown as DataParadeGraph;
}

const meta = { scanRoot: ROOT, projectName: "shop", cliVersion: "0.0.27", scannerVersion: "abc", scannedAt: "2026-10-09T00:00:00.000Z" };

describe("buildFacts", () => {
  const { facts, dataItemFiles } = buildFacts({ result: scanResult(), graph: graph(), ...meta });

  it("matches the schemas", () => {
    expect(() => factsFileSchema.parse(facts)).not.toThrow();
    for (const file of dataItemFiles.values()) expect(() => dataItemFileSchema.parse(file)).not.toThrow();
  });

  it("writes boundaries, one inside edge per component, and the flows that cross (DATAP-913)", () => {
    const boundaries = new Map(facts.boundaries!.map((b) => [b.id, b]));
    expect(facts.boundaries!.map((b) => b.kind).sort()).toEqual(["service", "system", "third_party"]);
    for (const c of facts.components) expect(facts.inside!.filter((e) => e.source === c.id)).toHaveLength(1);
    const mailEdge = facts.inside!.find((e) => e.source === "cmp_mail")!;
    expect(boundaries.get(mailEdge.target)).toMatchObject({ kind: "third_party", name: "Sendgrid" });
    expect(mailEdge.evidence.length).toBeGreaterThan(0);
    expect(facts.boundaryCrossings).toHaveLength(1);
    expect(facts.boundaryCrossings![0]).toMatchObject({ flowId: "flow_mail" });
    expect(facts.boundaryCrossings![0]!.crossed).toContain(mailEdge.target);
  });

  it("gives every component, flow and boundary one DFD3 shape (DATAP-1001)", () => {
    expect(facts.components.find((c) => c.id === "cmp_api")?.dfd3).toEqual({ kind: "process", label: "api" });
    expect(facts.components.find((c) => c.id === "cmp_mail")?.dfd3).toEqual({ kind: "external_entity", label: "Sendgrid" });
    expect(facts.dataFlows[0]!.dfd3).toMatchObject({ kind: "data_flow" });
    for (const b of facts.boundaries!) expect(b.dfd3).toMatchObject({ kind: "boundary", label: b.name });
    expect(facts.boundaries!.find((b) => b.kind === "third_party")!.dfd3!.box).toBe(false);
    expect(facts.boundaries!.find((b) => b.kind === "system")!.dfd3!.box).toBe(true);
  });

  it("does not name a boundary after the project or scan folder (DATAP-846)", () => {
    const other = buildFacts({ result: scanResult(), graph: graph(), ...meta, projectName: "another-folder-name" }).facts;
    expect(other.boundaries).toEqual(facts.boundaries);
    expect(other.inside).toEqual(facts.inside);
    expect(facts.boundaries!.find((b) => b.kind === "system")!.name).toBe("System");
  });

  it("writes components and flows with code refs, relative to the scan root", () => {
    expect(facts.scan).toEqual({ projectName: "shop", scannedAt: "2026-10-09T00:00:00.000Z", cliVersion: "0.0.27", scannerVersion: "abc" });
    const api = facts.components.find((c) => c.id === "cmp_api");
    expect(api?.sourceLocations).toEqual([{ filePath: "src/api.ts", startLine: 1, endLine: 2 }]);
    expect(api?.codeRefs).toEqual([{ nodeId: "src/api.ts", kind: "file", filePath: "src/api.ts", line: 1 }]);
    expect(facts.components.find((c) => c.id === "cmp_mail")).toMatchObject({ subType: "", codeRefs: [] });
    const flow = facts.dataFlows[0];
    expect(dataFlowFactSchema.parse(flow).codeRefs).toEqual([{ nodeId: "src_api_ts_send", kind: "function", filePath: "src/api.ts", line: 5 }]);
  });

  it("never contains the scan root, in any id or path", () => {
    const everything = JSON.stringify([facts, [...dataItemFiles.values()]]);
    expect(everything).not.toContain(ROOT);
    expect(everything).not.toContain("/Users/");
  });

  it("summarises data items with groups, and points to one file per item", () => {
    expect(facts.dataItems.map((i) => [i.id, i.file, i.occurrenceCount])).toEqual([
      ["data_item:Credit Card", "data-items/credit-card.json", 1],
      ["data_item:pd:EmailAddress", "data-items/pd-emailaddress.json", 3],
    ]);
    const email = facts.dataItems.find((i) => i.name === "pd:EmailAddress");
    expect(email?.groups).toEqual([
      {
        id: "group:pd:EmailAddress:customer",
        identity: { kind: "group", key: "pd:EmailAddress:customer", parts: { dataItem: "pd:EmailAddress", qualifier: "customer" } },
        label: "customer",
        basis: "column",
        occurrenceCount: 2,
        handledBy: ["cmp_api"],
      },
    ]);
    expect([...dataItemFiles.keys()].sort()).toEqual(["data-items/credit-card.json", "data-items/pd-emailaddress.json"]);
  });

  it("puts every occurrence once, in its data item file, with group, code refs and declaration, and without the source line", () => {
    const email = dataItemFiles.get("data-items/pd-emailaddress.json");
    expect(email?.groups).toEqual(facts.dataItems.find((i) => i.name === "pd:EmailAddress")?.groups);
    expect(email?.occurrences.map((o) => o.id)).toEqual([
      "occurrence:pd:EmailAddress:src/abs.ts:9",
      "occurrence:pd:EmailAddress:src/api.ts:3",
      "occurrence:pd:EmailAddress:src/api.ts:4",
    ]);
    const first = email?.occurrences.find((o) => o.id === "occurrence:pd:EmailAddress:src/api.ts:4");
    expect(first).toMatchObject({
      groupId: "group:pd:EmailAddress:customer",
      filePath: "src/api.ts",
      codeRefs: [{ nodeId: "src_api_ts_handler", kind: "function", filePath: "src/api.ts", line: 3 }],
      declaredBy: { id: "occurrence:pd:EmailAddress:src/api.ts:3", kind: "const" },
    });
    expect(email?.occurrences.every((occurrence) => !("code" in occurrence))).toBe(true);
    expect(email?.occurrences.find((o) => o.id.endsWith("abs.ts:9"))?.groupId).toBeNull();
    expect(dataItemFiles.get("data-items/credit-card.json")?.occurrences[0].location).toBe("comment");
    expect(JSON.stringify(facts)).not.toContain("occurrence:pd:EmailAddress:src/api.ts:4");
  });

  it("keeps the non-occurrence links as relations, once, without code or structure links", () => {
    expect(facts.relations.map((r) => `${r.type} ${r.source} ${r.target}`)).toEqual([
      "delivers_to flow_mail cmp_mail",
      "handled_by group:pd:EmailAddress:customer cmp_api",
      "sends cmp_api flow_mail",
    ]);
  });

  it("gives every component, flow, data item and group an identity", () => {
    expect(facts.components.find((c) => c.id === "cmp_api")?.identity).toEqual({
      kind: "component",
      key: "app:<unsectioned>|asset|service|src/api.ts|api",
      parts: { scheme: "app", section: "<unsectioned>", type: "asset", subType: "service", file: "src/api.ts", name: "api" },
    });
    expect(facts.dataFlows[0].identity).toMatchObject({ kind: "dataFlow", parts: { source: "app:<unsectioned>|asset|service|src/api.ts|api", file: "src/api.ts" } });
    const email = facts.dataItems.find((d) => d.name === "pd:EmailAddress");
    expect(email?.identity).toEqual({ kind: "dataItem", key: "pd:EmailAddress", parts: { name: "pd:EmailAddress" } });
    expect(email?.groups[0].identity).toEqual({ kind: "group", key: "pd:EmailAddress:customer", parts: { dataItem: "pd:EmailAddress", qualifier: "customer" } });
    expect(dataItemFiles.get(email!.file)?.identity).toEqual(email?.identity);
  });

  it("drops the line from a declaration-named group's key, and numbers groups that share a key", () => {
    const result = scanResult();
    const occurrences = [
      { id: "occurrence:pd:TelephoneNumber:src/a.ts:12", filePath: `${ROOT}/src/a.ts`, startLine: 12, endLine: 12, labels: [] },
      { id: "occurrence:pd:TelephoneNumber:src/a.ts:30", filePath: "src/a.ts", startLine: 30, endLine: 30, labels: [] },
      { id: "occurrence:pd:TelephoneNumber:src/a.ts:7", filePath: "src/a.ts", startLine: 7, endLine: 7, labels: [] },
    ];
    result.occurrences.push(...(occurrences as typeof result.occurrences));
    result.dataItems.push({
      id: "data_item:pd:TelephoneNumber",
      labels: [],
      occurrenceIds: occurrences.map((o) => o.id),
      groups: [
        { id: `pd:TelephoneNumber@${ROOT}/src/a.ts:12#phone`, occurrenceIds: [occurrences[0].id] },
        { id: "pd:TelephoneNumber@src/a.ts:30", occurrenceIds: [occurrences[1].id] },
        { id: "pd:TelephoneNumber@src/a.ts:7", occurrenceIds: [occurrences[2].id] },
      ],
    } as (typeof result.dataItems)[number]);
    const groups = buildFacts({ result, graph: graph(), ...meta }).facts.dataItems.find((i) => i.name === "pd:TelephoneNumber")!.groups;
    const byId = new Map(groups.map((g) => [g.id, g.identity]));
    expect(byId.get("group:pd:TelephoneNumber@src/a.ts:12#phone")).toEqual({
      kind: "group",
      key: "pd:TelephoneNumber@src/a.ts#phone",
      parts: { dataItem: "pd:TelephoneNumber", declarationFile: "src/a.ts", declarationName: "phone" },
    });
    // Two unnamed declarations in one file share a key; the earlier line keeps it.
    expect(byId.get("group:pd:TelephoneNumber@src/a.ts:7")).toEqual({ kind: "group", key: "pd:TelephoneNumber@src/a.ts", parts: { dataItem: "pd:TelephoneNumber", declarationFile: "src/a.ts" } });
    expect(byId.get("group:pd:TelephoneNumber@src/a.ts:30")).toMatchObject({ key: "pd:TelephoneNumber@src/a.ts#2", duplicateIndex: 2 });
  });

  it("writes scan stamps when given, and leaves them out otherwise (DATAP-876)", () => {
    expect(facts.scan).not.toHaveProperty("stamps");
    const stamps = {
      scannerCommit: "f".repeat(40),
      cliVersion: "0.0.32",
      catalogHash: "sha256:0123456789abcdef",
      configHash: "sha256:fedcba9876543210",
      aiInference: false,
      structureGraph: true,
      commitSha: "a".repeat(40),
      dirty: false,
      rootCommitSha: "b".repeat(40),
      scanRoot: "",
    };
    const stamped = buildFacts({ result: scanResult(), graph: graph(), ...meta, stamps }).facts;
    expect(stamped.scan.stamps).toEqual(stamps);
    expect(() => factsFileSchema.parse(stamped)).not.toThrow();
  });

  it("carries the data categories the scanner observed on each flow (DATAP-856)", () => {
    const result = scanResult();
    result.scanResult.dataFlows[0].dataCategories = ["pd:TelephoneNumber", "pd:EmailAddress"];
    result.scanResult.dataFlows.push({ id: "flow_ping", sourceComponentId: "cmp_api", targetComponentId: "cmp_mail", type: "webhook", confidence: 0.8, dataCategories: [] });
    result.scanResult.dataFlows.push({ id: "flow_unchecked", sourceComponentId: "cmp_mail", targetComponentId: "cmp_api", type: "webhook", confidence: 0.8 });
    const built = buildFacts({ result, graph: graph(), ...meta }).facts;
    const flow = (id: string) => built.dataFlows.find((f) => f.id === id);

    expect(flow("flow_mail")?.dataCategories).toEqual(["pd:EmailAddress", "pd:TelephoneNumber"]);
    expect(flow("flow_ping")?.dataCategories).toEqual([]);
    expect(flow("flow_unchecked")).not.toHaveProperty("dataCategories");
    expect(() => factsFileSchema.parse(built)).not.toThrow();
    expect(factsFileSchema.parse(built).dataFlows.find((f) => f.id === "flow_mail")?.dataCategories).toEqual(["pd:EmailAddress", "pd:TelephoneNumber"]);
  });

  it("copies flow controls with paths relative to the scan root (DATAP-915)", () => {
    const result = scanResult();
    result.scanResult.dataFlows[0]!.controls = [
      { control: "tls", effect: "mitigates", filePath: `${ROOT}/src/api.ts`, line: 2 },
      { control: "timeout", effect: "mitigates", filePath: `${ROOT}/src/api.ts`, line: 5 },
    ];
    const { facts } = buildFacts({ result, graph: graph(), ...meta });
    const flow = facts.dataFlows[0]!;
    expect(flow.controls).toEqual([
      { control: "tls", effect: "mitigates", filePath: "src/api.ts", line: 2 },
      { control: "timeout", effect: "mitigates", filePath: "src/api.ts", line: 5 },
    ]);
    expect(factsFileSchema.safeParse(facts).success).toBe(true);
  });

  it("records the Git branch in the scan block, and leaves it out when not given (DATAP-925)", () => {
    const withBranch = buildFacts({ result: scanResult(), graph: graph(), ...meta, gitBranch: "feature/threats" }).facts;
    expect(withBranch.scan.gitBranch).toBe("feature/threats");
    expect(factsFileSchema.parse(withBranch).scan.gitBranch).toBe("feature/threats");
    const detached = buildFacts({ result: scanResult(), graph: graph(), ...meta, gitBranch: null }).facts;
    expect(detached.scan.gitBranch).toBeNull();
    expect(factsFileSchema.safeParse(detached).success).toBe(true);
    const withoutBranch = buildFacts({ result: scanResult(), graph: graph(), ...meta }).facts;
    expect(withoutBranch.scan).not.toHaveProperty("gitBranch");
  });

  it("writes no threats in facts.json (DATAP-920)", () => {
    const result = scanResult();
    result.scanResult.dataFlows[0]!.controls = [{ control: "tls", effect: "mitigates", filePath: `${ROOT}/src/api.ts`, line: 2 }];
    const { facts } = buildFacts({ result, graph: graph(), ...meta });
    for (const component of facts.components) expect(component).not.toHaveProperty("threats");
    for (const dataFlow of facts.dataFlows) expect(dataFlow).not.toHaveProperty("threats");
    expect(JSON.stringify(facts)).not.toContain('"threats"');
  });

  it("copies flow authentication evidence with paths relative to the scan root (DATAP-912)", () => {
    const result = scanResult();
    result.scanResult.dataFlows[0]!.authentication = {
      status: "seen",
      kinds: ["api_key"],
      evidence: [{ kind: "api_key", filePath: `${ROOT}/src/mail.ts`, line: 12 }],
    };
    const { facts } = buildFacts({ result, graph: graph(), ...meta });
    expect(facts.dataFlows[0]!.authentication).toEqual({
      status: "seen",
      kinds: ["api_key"],
      evidence: [{ kind: "api_key", filePath: "src/mail.ts", line: 12 }],
    });
    expect(factsFileSchema.safeParse(facts).success).toBe(true);
  });

  it("copies the flow relationship, protocol, transport and channel", () => {
    const result = scanResult();
    Object.assign(result.scanResult.dataFlows[0]!, {
      relationship: "interacts",
      protocol: "mcp",
      transport: "http",
      channel: "mcp",
    });
    const { facts } = buildFacts({ result, graph: graph(), ...meta });
    expect(facts.dataFlows[0]).toMatchObject({
      relationship: "interacts",
      protocol: "mcp",
      transport: "http",
      channel: "mcp",
    });
    expect(factsFileSchema.safeParse(facts).success).toBe(true);
  });

  it("leaves authentication out when the scanner did not check the flow", () => {
    const { facts } = buildFacts({ result: scanResult(), graph: graph(), ...meta });
    expect(facts.dataFlows[0]!.authentication).toBeUndefined();
  });

  it("works without a knowledge graph", () => {
    const bare = buildFacts({ result: scanResult(), ...meta });
    expect(bare.facts.relations).toEqual([]);
    expect(bare.facts.components[0].codeRefs).toEqual([]);
    expect(bare.facts.dataItems.find((i) => i.name === "pd:EmailAddress")?.groups[0].handledBy).toEqual([]);
  });
});

describe("writing and reading Facts", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-facts-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("writes facts.json and one file per data item, and reads them back", () => {
    const layout = layoutForDir(dir);
    const built = buildFacts({ result: scanResult(), graph: graph(), ...meta });
    writeFactsOutput(layout, built.facts, built.dataItemFiles);
    expect(fs.readdirSync(dir).sort()).toEqual(["data-items", "facts.json"]);
    expect(fs.readdirSync(layout.dataItemsDir).sort()).toEqual(["credit-card.json", "pd-emailaddress.json"]);
    const facts = readFacts(layout);
    expect(facts).toEqual(built.facts);
    expect(readDataItemFiles(layout, facts).map((f) => f.name)).toEqual(["Credit Card", "pd:EmailAddress"]);
  });

  it("reads a facts.json from an unreleased build that still has threats, without them (DATAP-920)", () => {
    const layout = layoutForDir(dir);
    const built = buildFacts({ result: scanResult(), ...meta });
    writeFactsOutput(layout, built.facts, built.dataItemFiles);
    const legacyThreats = [{ framework: "stride", category: "S", status: "unknown", ruleId: "stride/v2/process" }];
    const onDisk = JSON.parse(fs.readFileSync(layout.factsPath, "utf8"));
    onDisk.components[0].threats = legacyThreats;
    onDisk.dataFlows[0].threats = legacyThreats;
    fs.writeFileSync(layout.factsPath, JSON.stringify(onDisk));
    const facts = readFacts(layout);
    for (const component of facts.components) expect(component).not.toHaveProperty("threats");
    for (const dataFlow of facts.dataFlows) expect(dataFlow).not.toHaveProperty("threats");
  });

  it("replaces facts.json and removes stale data item files on a rescan, but keeps answers.json", () => {
    const layout = layoutForDir(dir);
    const first = buildFacts({ result: scanResult(), ...meta });
    writeFactsOutput(layout, first.facts, first.dataItemFiles);
    appendAnswers(layout, [{ id: "ans_1", factId: "cmp_api", action: "set", property: "name", value: "API", by: "dev@example.com", at: "2026-10-10T00:00:00.000Z", source: "review" }]);
    const answersBefore = fs.readFileSync(layout.answersPath, "utf8");

    const next = scanResult();
    next.dataItems = next.dataItems.slice(0, 1);
    const second = buildFacts({ result: next, ...meta, scannedAt: "2026-10-11T00:00:00.000Z" });
    writeFactsOutput(layout, second.facts, second.dataItemFiles);

    expect(fs.readdirSync(layout.dataItemsDir)).toEqual(["pd-emailaddress.json"]);
    expect(readFacts(layout).scan.scannedAt).toBe("2026-10-11T00:00:00.000Z");
    expect(fs.readFileSync(layout.answersPath, "utf8")).toBe(answersBefore);
    expect(readAnswers(layout).answers).toHaveLength(1);
  });

  it("reads an empty answers list when answers.json does not exist", () => {
    expect(readAnswers(layoutForDir(dir))).toEqual({ schemaVersion: 1, answers: [] });
  });
});

describe("buildFacts rule provenance (DATAP-1009)", () => {
  const RULES = {
    "db-clients/python-psycopg2-creation": { id: "db-clients/python-psycopg2-creation", reason: "A connect() call from psycopg2 or psycopg opens a Postgres connection.", pack: "db-clients", packVersion: "v1" },
    "pii-signals/first-name": { id: "pii-signals/first-name", reason: "A first, given or forename identifier names a person's first name.", pack: "pii-signals", packVersion: "v1" },
    "interaction-channel/fastapi": { id: "interaction-channel/fastapi", reason: "unused", pack: "interaction-channel", packVersion: "v1" },
  };

  function withRules(): OrchestratorScanResult {
    const result = scanResult() as any;
    result.scanResult.components[0].producedByRules = ["db-clients/python-psycopg2-creation"];
    result.scanResult.dataFlows[0].producedByRules = ["db-clients/python-psycopg2-creation", "not/a-loaded-rule"];
    result.occurrences[0].producedByRules = ["pii-signals/first-name"];
    result.dataItems[0].producedByRules = ["pii-signals/first-name", "db-clients/python-psycopg2-creation"];
    // Listed by the scanner, but no Fact written here names it.
    result.scanResult.rules = Object.values(RULES);
    return result;
  }

  const { facts, dataItemFiles } = buildFacts({ result: withRules(), graph: graph(), ...meta });

  it("copies producedByRules onto components, flows, data items and occurrences", () => {
    expect(facts.components.find((c) => c.id === "cmp_api")?.producedByRules).toEqual(["db-clients/python-psycopg2-creation"]);
    expect(facts.components.find((c) => c.id === "cmp_mail")).not.toHaveProperty("producedByRules");
    expect(facts.dataItems.find((i) => i.name === "pd:EmailAddress")?.producedByRules).toEqual([
      "db-clients/python-psycopg2-creation",
      "pii-signals/first-name",
    ]);
    const file = dataItemFiles.get("data-items/pd-emailaddress.json")!;
    expect(file.producedByRules).toEqual(["db-clients/python-psycopg2-creation", "pii-signals/first-name"]);
    expect(file.occurrences.find((o) => o.id === "occurrence:pd:EmailAddress:src/api.ts:4")?.producedByRules).toEqual(["pii-signals/first-name"]);
    expect(file.occurrences.find((o) => o.id === "occurrence:pd:EmailAddress:src/api.ts:3")).not.toHaveProperty("producedByRules");
    expect(() => factsFileSchema.parse(facts)).not.toThrow();
    for (const f of dataItemFiles.values()) expect(() => dataItemFileSchema.parse(f)).not.toThrow();
  });

  it("lists only the rules that written Facts name, once each, so every id resolves", () => {
    expect(facts.rules?.map((r) => r.id)).toEqual(["db-clients/python-psycopg2-creation", "pii-signals/first-name"]);
    expect(facts.rules?.[1]).toEqual(RULES["pii-signals/first-name"]);
    const listed = new Set(facts.rules?.map((r) => r.id));
    const named = [
      ...facts.components.flatMap((c) => c.producedByRules ?? []),
      ...facts.dataFlows.flatMap((f) => f.producedByRules ?? []),
      ...facts.dataItems.flatMap((i) => i.producedByRules ?? []),
    ];
    expect(named.length).toBeGreaterThan(0);
    for (const id of named) expect(listed.has(id)).toBe(true);
  });

  it("leaves out a rule id that resolves to no rule", () => {
    expect(facts.dataFlows[0]!.producedByRules).toEqual(["db-clients/python-psycopg2-creation"]);
  });

  it("gives each data item file the rules of its own Facts", () => {
    const email = dataItemFiles.get("data-items/pd-emailaddress.json")!;
    expect(email.rules?.map((r) => r.id)).toEqual(["db-clients/python-psycopg2-creation", "pii-signals/first-name"]);
    expect(dataItemFiles.get("data-items/credit-card.json")).not.toHaveProperty("rules");
  });

  it("writes no rules or producedByRules when the scanner named none", () => {
    const plain = buildFacts({ result: scanResult(), graph: graph(), ...meta });
    expect(plain.facts).not.toHaveProperty("rules");
    expect(JSON.stringify([plain.facts, [...plain.dataItemFiles.values()]])).not.toContain("producedByRules");
  });
});
