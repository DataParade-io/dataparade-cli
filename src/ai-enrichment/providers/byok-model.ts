import type { AiProviderId } from "../types";
import { getProviderPreset } from "./presets";

/**
 * Model name `createDefaultScanConfiguration()` (in `@dataparade/scanner`) puts in every
 * config. It only means something for the `mock` provider; for a real provider it means
 * "no model configured".
 */
export const SCANNER_PLACEHOLDER_MODEL = "heuristic";

/**
 * The model a BYOK scan sends to its provider: the one the user configured, or the
 * provider preset's default when none was set. The scanner's `heuristic` placeholder
 * counts as unset for every provider except `mock`.
 */
export function resolveByokModel(
  provider: AiProviderId,
  configuredModel: string | undefined,
): string {
  const model = configuredModel?.trim();
  if (model && (model !== SCANNER_PLACEHOLDER_MODEL || provider === "mock")) {
    return model;
  }
  return getProviderPreset(provider).defaultModel;
}
