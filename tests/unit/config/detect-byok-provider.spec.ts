import { detectByokProviderFromKey } from "../../../src/config/detect-byok-provider";

describe("detectByokProviderFromKey", () => {
  it.each([
    ["sk-ant-api03-abc", "anthropic"],
    ["sk-or-v1-abc", "openrouter"],
    ["AIzaSyAbc", "gemini"],
    ["sk-proj-abc", "openai"],
    ["sk-svcacct-abc", "openai"],
    ["  sk-ant-api03-abc  ", "anthropic"],
  ])("detects %s as %s", (key, provider) => {
    expect(detectByokProviderFromKey(key)).toBe(provider);
  });

  it.each(["sk-abc123", "dp_live_abc", "", undefined])(
    "does not guess for %p",
    (key) => {
      expect(detectByokProviderFromKey(key)).toBeUndefined();
    },
  );
});
