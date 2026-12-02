import { buildAgentOrchestratorOptions } from "../../../src/core/pipeline/ai-orchestrator-options";
import type { ScanConfiguration } from "../../../src/core/types";

function baseConfig(overrides: Partial<ScanConfiguration> = {}): ScanConfiguration {
  return {
    enableAPIDetection: true,
    enableDatabaseDetection: true,
    enableDataFlowDetection: true,
    minimumConfidence: 0.5,
    enableAiInference: true,
    ...overrides,
  };
}

describe("buildAgentOrchestratorOptions platform anon", () => {
  it("wires platformProxy with anon session token as bearer", () => {
    const options = buildAgentOrchestratorOptions(
      baseConfig({
        anonSessionToken: "dp_anon_session_token",
        cliQuotaJobId: "job-1",
        platformApiBaseUrl: "http://localhost:3000",
      }),
      { llmEnabled: true, skipStructuralHeuristics: false },
    );

    expect(options.platformProxy).toEqual({
      apiBaseUrl: "http://localhost:3000",
      workspaceApiKey: "dp_anon_session_token",
      jobId: "job-1",
    });
    expect(options.apiKey).toBeUndefined();
    expect(options.providerConcurrency).toBe(1);
  });
});

describe("buildAgentOrchestratorOptions BYOK model", () => {
  const byok = { aiApiKey: "sk-test" } as const;

  it("uses the provider preset default when no model is configured", () => {
    const options = buildAgentOrchestratorOptions(
      baseConfig({ ...byok, aiProvider: "anthropic" }),
      { llmEnabled: true, skipStructuralHeuristics: true },
    );
    expect(options.provider).toBe("anthropic");
    expect(options.model).toBe("claude-haiku-5-5");
  });

  it("treats the scanner's heuristic placeholder as unset for real providers", () => {
    const options = buildAgentOrchestratorOptions(
      baseConfig({ ...byok, aiProvider: "anthropic", aiModel: "heuristic" }),
      { llmEnabled: true, skipStructuralHeuristics: true },
    );
    expect(options.model).toBe("claude-haiku-5-5");
  });

  it("keeps the model the user configured", () => {
    const options = buildAgentOrchestratorOptions(
      baseConfig({ ...byok, aiProvider: "anthropic", aiModel: "claude-sonnet-5-5" }),
      { llmEnabled: true, skipStructuralHeuristics: true },
    );
    expect(options.model).toBe("claude-sonnet-5-5");
  });

  it("keeps heuristic for the mock provider", () => {
    const options = buildAgentOrchestratorOptions(
      baseConfig({ aiProvider: "mock", aiModel: "heuristic", enableAiInference: false }),
      { llmEnabled: false, skipStructuralHeuristics: false },
    );
    expect(options.model).toBe("heuristic");
  });
});
