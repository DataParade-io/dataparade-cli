import { AI_PROVIDER_PRESETS } from "../../../src/ai-enrichment/providers/presets";

describe("provider preset default models", () => {
  it.each(Object.entries(AI_PROVIDER_PRESETS).filter(([id]) => id !== "mock"))(
    "%s has a real default model, not the scanner's heuristic placeholder",
    (_id, preset) => {
      expect(preset.defaultModel.trim()).not.toBe("");
      expect(preset.defaultModel).not.toBe("heuristic");
    },
  );
});
