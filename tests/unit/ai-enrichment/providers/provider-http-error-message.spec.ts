import { describeProviderHttpError } from "../../../../src/ai-enrichment/providers/provider-runtime";

function describe400(status: number, message = "", count = 1): string {
  return describeProviderHttpError({ providerName: "Anthropic", status, message, count });
}

describe("describeProviderHttpError", () => {
  it("explains a rejected request with the provider's reason and no status code", () => {
    const text = describe400(400, "`temperature` is deprecated for this model.");
    expect(text).toBe(
      'Anthropic rejected the request. Anthropic said: "`temperature` is deprecated for this model."',
    );
    expect(text).not.toMatch(/\b400\b|HTTP/);
  });

  it("explains a bad key in plain words", () => {
    expect(describe400(401, "invalid x-api-key")).toBe(
      "Anthropic did not accept your API key. Check that it is correct and still active.",
    );
  });

  it("explains rate limits and outages", () => {
    expect(describe400(429)).toContain("is limiting your requests");
    expect(describe400(529, "Overloaded")).toBe("Anthropic had a temporary problem. Try again later.");
  });

  it("says how many requests failed the same way", () => {
    expect(describe400(400, "bad", 12)).toMatch(/\(12 requests\)$/);
  });
});
