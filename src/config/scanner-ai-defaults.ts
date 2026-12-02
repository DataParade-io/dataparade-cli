import type { ScanConfiguration } from "../core/types";

/**
 * `createDefaultScanConfiguration()` (in `@dataparade/scanner`) fills `aiModel: "heuristic"`
 * and `aiTemperature: 0.1` whether or not the user set them. Left in place, a BYOK scan
 * sends model "heuristic" to the provider, and Anthropic always receives a temperature.
 *
 * Clears both unless the resolved overrides (config file, env, flags) set them, so the
 * provider preset's default model applies and each provider family picks its own
 * temperature default. Returns warnings to show the user.
 */
export function clearUnsetScannerAiDefaults(
  config: ScanConfiguration,
  overrides: Partial<ScanConfiguration>,
): string[] {
  const warnings: string[] = [];
  if (!overrides.aiModel?.trim()) {
    config.aiModel = undefined;
  }
  if (typeof overrides.aiTemperature !== "number") {
    config.aiTemperature = undefined;
  } else if (config.aiProvider === "anthropic") {
    warnings.push(
      "ai-inference: the temperature setting is ignored for anthropic: current Claude models reject it.",
    );
  }
  return warnings;
}
