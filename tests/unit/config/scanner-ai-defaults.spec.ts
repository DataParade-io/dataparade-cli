import { clearUnsetScannerAiDefaults } from "../../../src/config/scanner-ai-defaults";
import { createDefaultScanConfiguration } from "../../../src/core/pipeline/orchestrator";
import type { ScanConfiguration } from "../../../src/core/types";

describe("clearUnsetScannerAiDefaults", () => {
  it("drops the scanner's heuristic model and 0.1 temperature when the user set neither", () => {
    const overrides: Partial<ScanConfiguration> = { aiProvider: "anthropic", aiApiKey: "sk-ant" };
    const config = createDefaultScanConfiguration(overrides);
    expect(config.aiModel).toBe("heuristic");

    const warnings = clearUnsetScannerAiDefaults(config, overrides);

    expect(config.aiModel).toBeUndefined();
    expect(config.aiTemperature).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("keeps a model and temperature the user set", () => {
    const overrides: Partial<ScanConfiguration> = {
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      aiTemperature: 0.3,
    };
    const config = createDefaultScanConfiguration(overrides);

    expect(clearUnsetScannerAiDefaults(config, overrides)).toEqual([]);
    expect(config.aiModel).toBe("gpt-4o-mini");
    expect(config.aiTemperature).toBe(0.3);
  });

  it("warns that a temperature is ignored for anthropic", () => {
    const overrides: Partial<ScanConfiguration> = { aiProvider: "anthropic", aiTemperature: 0.3 };
    const config = createDefaultScanConfiguration(overrides);

    const warnings = clearUnsetScannerAiDefaults(config, overrides);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("ignored for anthropic");
  });
});
