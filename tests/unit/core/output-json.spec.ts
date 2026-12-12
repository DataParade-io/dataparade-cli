import fs from "fs";
import { runScanPipeline } from "../../../src/core/pipeline/scan-pipeline";
import os from "os";
import path from "path";

import { buildDiagramGraphFromScanResult } from "../../../src/core/pipeline/graph-mapping";
import {
  createDefaultScanConfiguration,
  } from "../../../src/core/pipeline/orchestrator";
import { validateDataflowJson } from "../../../src/core/schema/dataflow-wrapper.schema";
import { buildDataflowWrapper, writeDataflowJson } from "../../../src/output/json";

describe("output/json - DP-P0-CLI-403", () => {
  it("builds and writes a validated dataflow.json wrapper for a real ScanResult", async () => {
    const fixturesRoot = path.join(
      __dirname,
      "..",
      "..",
      "fixtures",
      "typescript-basic",
    );

    const config = createDefaultScanConfiguration({ enableAiInference: false });
    const { scanResult } = await runScanPipeline(fixturesRoot, config);

    const graph = buildDiagramGraphFromScanResult(scanResult);

    const wrapper = buildDataflowWrapper(scanResult, graph, {
      projectName: "typescript-basic",
    });

    const validation = validateDataflowJson(wrapper);
    expect(validation.ok).toBe(true);
    if (!validation.ok) {
      return;
    }

    expect(validation.value.metadata?.componentsCount).toBe(
      scanResult.components.length,
    );
    expect(validation.value.metadata?.dataFlowsCount).toBe(
      scanResult.dataFlows.length,
    );
    expect(validation.value.metadata?.filesScanned).toBe(
      scanResult.filesScanned,
    );
    expect(validation.value.metadata?.scanDurationMs).toBe(
      scanResult.scanDurationMs,
    );
    expect(validation.value.metadata?.projectName).toBe("typescript-basic");

    const outputPath = path.join(
      os.tmpdir(),
      `dataparade-dataflow-${Date.now()}.json`,
    );

    writeDataflowJson({
      scanResult,
      graph,
      outputPath,
    });

    const contents = fs.readFileSync(outputPath, "utf8");
    const parsed = JSON.parse(contents);
    const fileValidation = validateDataflowJson(parsed);

    expect(fileValidation.ok).toBe(true);

    fs.unlinkSync(outputPath);
  });

  it("records the CLI and scanner versions in metadata, and leaves them out when not given", async () => {
    const fixturesRoot = path.join(__dirname, "..", "..", "fixtures", "typescript-basic");
    const config = createDefaultScanConfiguration({ enableAiInference: false });
    const { scanResult } = await runScanPipeline(fixturesRoot, config);
    const graph = buildDiagramGraphFromScanResult(scanResult);

    const kbDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-versions-"));
    const outputPath = path.join(kbDir, "dataflow.json");
    try {
      writeDataflowJson({
        scanResult,
        graph,
        outputPath,
        cliVersion: "0.0.40",
        scannerVersion: "a1b2c3d4e5f6",
      });
      const written = JSON.parse(fs.readFileSync(outputPath, "utf8"));
      expect(validateDataflowJson(written).ok).toBe(true);
      expect(written.metadata.cliVersion).toBe("0.0.40");
      expect(written.metadata.scannerVersion).toBe("a1b2c3d4e5f6");
    } finally {
      fs.rmSync(kbDir, { recursive: true, force: true });
    }

    const withoutVersions = buildDataflowWrapper(scanResult, graph);
    expect(withoutVersions.metadata).not.toHaveProperty("cliVersion");
    expect(withoutVersions.metadata).not.toHaveProperty("scannerVersion");
  });

  it("creates a missing output folder (e.g. a new <repo>/.dataparade knowledge base)", async () => {
    const fixturesRoot = path.join(__dirname, "..", "..", "fixtures", "typescript-basic");
    const config = createDefaultScanConfiguration({ enableAiInference: false });
    const { scanResult } = await runScanPipeline(fixturesRoot, config);
    const graph = buildDiagramGraphFromScanResult(scanResult);
    const kbDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-kb-out-"));
    const outputPath = path.join(kbDir, "nested", ".dataparade", "dataflow.json");
    try {
      writeDataflowJson({ scanResult, graph, outputPath });
      expect(validateDataflowJson(JSON.parse(fs.readFileSync(outputPath, "utf8"))).ok).toBe(true);
    } finally {
      fs.rmSync(kbDir, { recursive: true, force: true });
    }
  });

  it("throws and does not write a file when validation fails", async () => {
    const fixturesRoot = path.join(
      __dirname,
      "..",
      "..",
      "fixtures",
      "typescript-basic",
    );

    const config = createDefaultScanConfiguration({ enableAiInference: false });
    const { scanResult } = await runScanPipeline(fixturesRoot, config);

    const graph = buildDiagramGraphFromScanResult(scanResult);

    // Create an intentionally invalid graph by clearing the first node id so
    // that validation fails when writing the wrapper.
    const invalidGraph = {
      ...graph,
      nodes: graph.nodes.map((node, index) =>
        index === 0
          ? {
              ...node,
              id: "",
            }
          : node,
      ),
    } as any;

    const outputPath = path.join(
      os.tmpdir(),
      `dataparade-dataflow-invalid-${Date.now()}.json`,
    );

    expect(() =>
      writeDataflowJson({
        scanResult,
        graph: invalidGraph,
        outputPath,
      }),
    ).toThrow(/Invalid dataflow\.json wrapper/);

    expect(fs.existsSync(outputPath)).toBe(false);
  });
});


describe("output/json - metadata.rules (DATAP-1006)", () => {
  const scanResult = {
    components: [],
    dataFlows: [],
    filesScanned: 0,
    scanDurationMs: 0,
  } as never;

  const graphWith = (ruleIds: { node?: string[]; edge?: string[] }) =>
    ({
      nodes: [
        {
          id: "cmp_1",
          type: "asset",
          position: { x: 0, y: 0 },
          data: {
            label: "Pg",
            privacy: {
              dataActions: [
                {
                  action: "collect",
                  source: "deterministic",
                  confidence: 1,
                  evidence: [],
                  ...(ruleIds.node ? { producedByRules: ruleIds.node } : {}),
                },
              ],
            },
          },
        },
      ],
      edges: [
        {
          id: "flow_1",
          source: "cmp_1",
          target: "cmp_1",
          data: ruleIds.edge ? { producedByRules: ruleIds.edge } : {},
        },
      ],
    }) as never;

  it("lists each rule named by a data action or an edge once, sorted by id", () => {
    const wrapper = buildDataflowWrapper(
      scanResult,
      graphWith({
        node: ["data-action/collect-form-express"],
        edge: ["flow-protocol/sql-engine", "data-action/collect-form-express"],
      }),
    );

    expect(wrapper.metadata?.rules?.map((rule) => rule.id)).toEqual([
      "data-action/collect-form-express",
      "flow-protocol/sql-engine",
    ]);
    const rule = wrapper.metadata?.rules?.[0];
    expect(rule?.reason).toEqual(expect.any(String));
    expect(rule?.pack).toBe("data-action");
    expect(rule?.packVersion).toMatch(/^v\d+$/);
    expect(validateDataflowJson(wrapper).ok).toBe(true);
  });

  it("leaves out an id that is not a loaded rule, and omits rules when none resolves", () => {
    const wrapper = buildDataflowWrapper(
      scanResult,
      graphWith({ node: ["no-such-pack/no-such-rule"] }),
    );

    expect(wrapper.metadata?.rules).toBeUndefined();
  });

  it("omits rules when no element names one", () => {
    const wrapper = buildDataflowWrapper(scanResult, graphWith({}));

    expect(wrapper.metadata).not.toHaveProperty("rules");
  });
});
