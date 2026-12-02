import {
  describeModelNotFound,
  parseClaudeModelVersion,
  parseGeminiModelVersion,
  pickClosestSuccessor,
  pickClosestClaudeSuccessor,
  preflightProviderModel,
} from "../../../../src/ai-enrichment/providers/model-preflight";

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("parseClaudeModelVersion", () => {
  it("splits family and version", () => {
    expect(parseClaudeModelVersion("claude-haiku-5-5")).toEqual({
      family: "claude-haiku-",
      version: [5, 5],
    });
    expect(parseClaudeModelVersion("claude-sonnet-5")).toEqual({
      family: "claude-sonnet-",
      version: [5],
    });
  });

  it("rejects date snapshots and other shapes", () => {
    expect(parseClaudeModelVersion("claude-3-5-haiku-20241022")).toBeNull();
    expect(parseClaudeModelVersion("claude-haiku-4-5-20251001")).toBeNull();
    expect(parseClaudeModelVersion("gpt-4o-mini")).toBeNull();
  });
});

describe("pickClosestClaudeSuccessor", () => {
  const available = [
    "claude-haiku-4-5",
    "claude-haiku-5-5",
    "claude-haiku-6",
    "claude-haiku-7-1",
    "claude-sonnet-5-5",
    "claude-haiku-6-20270101",
  ];

  it("picks the next version in the same family, not the newest", () => {
    expect(pickClosestClaudeSuccessor("claude-haiku-5-5", available)).toBe("claude-haiku-6");
    expect(pickClosestClaudeSuccessor("claude-haiku-5", available)).toBe("claude-haiku-5-5");
  });

  it("never switches family", () => {
    expect(pickClosestClaudeSuccessor("claude-sonnet-5", ["claude-haiku-6"])).toBeNull();
  });

  it("returns null when nothing newer exists", () => {
    expect(pickClosestClaudeSuccessor("claude-haiku-9", available)).toBeNull();
  });
});

describe("Gemini successors", () => {
  it("parses stable ids by tier", () => {
    expect(parseGeminiModelVersion("gemini-3.5-flash-lite")).toEqual({
      family: "gemini-*-flash-lite",
      version: [3, 5],
    });
    expect(parseGeminiModelVersion("gemini-1.5-flash")).toEqual({
      family: "gemini-*-flash",
      version: [1, 5],
    });
  });

  it("ignores previews, dated and latest aliases", () => {
    expect(parseGeminiModelVersion("gemini-3-flash-preview")).toBeNull();
    expect(parseGeminiModelVersion("gemini-2.5-flash-preview-05-20")).toBeNull();
    expect(parseGeminiModelVersion("gemini-flash-latest")).toBeNull();
  });

  it("keeps Flash-Lite as Flash-Lite and picks the closest version", () => {
    const available = [
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-4-flash-lite",
      "gemini-3-flash-preview",
    ];
    expect(pickClosestSuccessor(parseGeminiModelVersion, "gemini-2.5-flash-lite", available)).toBe(
      "gemini-3.5-flash-lite",
    );
    expect(pickClosestSuccessor(parseGeminiModelVersion, "gemini-1.5-flash", available)).toBe(
      "gemini-3.6-flash",
    );
  });
});

describe("preflightProviderModel", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("returns ok when the model exists", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse(200, { id: "claude-haiku-5-5" })) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      userChoseModel: false,
      apiKey: "sk-ant-test",
    });

    expect(result).toEqual({ status: "ok", model: "claude-haiku-5-5" });
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/models/claude-haiku-5-5");
    expect(init.headers).toMatchObject({ "x-api-key": "sk-ant-test" });
  });

  it("falls back to the default when the model the user chose does not exist", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(404, { type: "error", error: { type: "not_found_error", message: "model: claude-haiku-3-9" } }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { id: "claude-haiku-5-5" })) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-3-9",
      userChoseModel: true,
      apiKey: "sk-ant-test",
    });

    expect(result).toEqual({
      status: "fallback",
      model: "claude-haiku-5-5",
      requestedModel: "claude-haiku-3-9",
    });
    const [defaultUrl] = (global.fetch as jest.Mock).mock.calls[1] as [string];
    expect(defaultUrl).toBe("https://api.anthropic.com/v1/models/claude-haiku-5-5");
  });

  it("falls back to the default's successor when the default was retired too", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(
        jsonResponse(200, { data: [{ id: "claude-haiku-6" }], has_more: false }),
      ) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-3-9",
      userChoseModel: true,
      apiKey: "sk-ant-test",
    });

    expect(result).toEqual({
      status: "fallback",
      model: "claude-haiku-6",
      requestedModel: "claude-haiku-3-9",
      retiredDefault: "claude-haiku-5-5",
    });
  });

  it("reports not found when neither the chosen model nor any default is available", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(jsonResponse(200, { data: [], has_more: false })) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-3-9",
      userChoseModel: true,
      apiKey: "sk-ant-test",
    });

    expect(result).toEqual({
      status: "model_not_found",
      model: "claude-haiku-3-9",
      userChoseModel: true,
    });
    if (result.status === "model_not_found") {
      expect(describeModelNotFound("anthropic", result)).toBe(
        'the model "claude-haiku-3-9" does not exist on Anthropic or was retired',
      );
    }
  });

  it("swaps a retired default for its closest successor", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, { error: { message: "not found" } }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [{ id: "claude-haiku-7" }, { id: "claude-haiku-6" }, { id: "claude-sonnet-6" }],
          has_more: false,
          last_id: "claude-sonnet-6",
        }),
      ) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      userChoseModel: false,
      apiKey: "sk-ant-test",
    });

    expect(result).toEqual({
      status: "substituted",
      model: "claude-haiku-6",
      retiredModel: "claude-haiku-5-5",
    });
    const [listUrl] = (global.fetch as jest.Mock).mock.calls[1] as [string];
    expect(listUrl).toContain("https://api.anthropic.com/v1/models?");
  });

  it("follows model list pages", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(
        jsonResponse(200, { data: [{ id: "claude-sonnet-6" }], has_more: true, last_id: "claude-sonnet-6" }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { data: [{ id: "claude-haiku-6" }], has_more: false, last_id: "claude-haiku-6" }),
      ) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      userChoseModel: false,
      apiKey: "sk-ant-test",
    });

    expect(result).toMatchObject({ status: "substituted", model: "claude-haiku-6" });
    const [secondPage] = (global.fetch as jest.Mock).mock.calls[2] as [string];
    expect(secondPage).toContain("after_id=claude-sonnet-6");
  });

  it("reports a retired default with no successor as not found", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(jsonResponse(200, { data: [{ id: "claude-sonnet-6" }], has_more: false })) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      userChoseModel: false,
      apiKey: "sk-ant-test",
    });

    expect(result).toMatchObject({ status: "model_not_found", userChoseModel: false });
  });

  it("reports a rejected key with the provider's message", async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }),
    ) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      userChoseModel: false,
      apiKey: "sk-ant-bad",
    });

    expect(result).toEqual({
      status: "auth_failed",
      httpStatus: 401,
      providerMessage: "invalid x-api-key",
    });
  });

  it("does not block the scan on a network error", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND")) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "anthropic",
      model: "claude-haiku-5-5",
      userChoseModel: false,
      apiKey: "sk-ant-test",
    });

    expect(result).toMatchObject({ status: "skipped" });
  });

  it("skips custom endpoints and providers without a model lookup", async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;

    await expect(
      preflightProviderModel({
        provider: "anthropic",
        model: "claude-haiku-5-5",
        userChoseModel: false,
        apiKey: "sk-ant-test",
        endpoint: "https://proxy.example.com/v1/messages",
      }),
    ).resolves.toMatchObject({ status: "skipped" });
    await expect(
      preflightProviderModel({
        provider: "openrouter",
        model: "openai/gpt-4o-mini",
        userChoseModel: false,
        apiKey: "sk-or-test",
      }),
    ).resolves.toMatchObject({ status: "skipped" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("checks OpenAI models with a bearer key", async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(404, {})) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "openai",
      model: "gpt-old",
      userChoseModel: true,
      apiKey: "sk-test",
    });

    expect(result).toMatchObject({ status: "model_not_found", userChoseModel: true });
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/models/gpt-old");
    expect(init.headers).toMatchObject({ authorization: "Bearer sk-test" });
  });

  it("swaps a retired Gemini default for its closest successor", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, { error: { code: 404, message: "not found" } }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          models: [
            { name: "models/gemini-3.8-flash" },
            { name: "models/gemini-3.6-flash" },
            { name: "models/gemini-3.5-flash-lite" },
          ],
        }),
      ) as unknown as typeof fetch;

    const result = await preflightProviderModel({
      provider: "gemini",
      model: "gemini-1.5-flash",
      userChoseModel: false,
      apiKey: "gm-test",
    });

    expect(result).toEqual({
      status: "substituted",
      model: "gemini-3.6-flash",
      retiredModel: "gemini-1.5-flash",
    });
    const [listUrl] = (global.fetch as jest.Mock).mock.calls[1] as [string];
    expect(listUrl).toContain("https://generativelanguage.googleapis.com/v1beta/models?");
  });
});
