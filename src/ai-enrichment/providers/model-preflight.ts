import type { AiProviderId } from "../types";
import { fetchWithTimeout } from "./fetch-with-timeout";
import { getProviderPreset, providerDisplayName } from "./presets";
import { extractProviderErrorMessage } from "./provider-runtime";

/**
 * BYOK model preflight: before the LLM pass, one request that spends no tokens checks
 * that the model exists for the user's key. It turns a retired or mistyped model, or a
 * bad key, into one clear message instead of a scan whose every provider call fails.
 *
 * Runs only against a preset's default endpoint for providers with a model lookup:
 * `anthropic`, `openai` and `gemini`. Anything else, or any network or unexpected
 * failure, returns `skipped` and the scan goes on as before.
 */

const ANTHROPIC_VERSION = "2023-06-01";
const PREFLIGHT_TIMEOUT_MS = 10_000;
const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models";
const OPENAI_MODELS_URL = "https://api.openai.com/v1/models";
const GEMINI_MODELS_URL =
  "https://generativelanguage.googleapis.com/v1beta/models";
const MAX_MODEL_LIST_PAGES = 5;

export type ModelPreflightInput = {
  provider: AiProviderId;
  /** The model the scan will send (configured or preset default). */
  model: string;
  /** True when the user set the model; false when it is the preset default. */
  userChoseModel: boolean;
  apiKey: string;
  /** User endpoint override; any value other than the preset default skips the check. */
  endpoint?: string;
};

export type ModelPreflightResult =
  | { status: "ok"; model: string }
  /** The default model was retired; `model` is its closest available successor. */
  | { status: "substituted"; model: string; retiredModel: string }
  /**
   * The model the user chose does not exist for their key; `model` is the one used
   * instead: the preset default, or its successor when the default was retired too
   * (`retiredDefault` is then set).
   */
  | {
      status: "fallback";
      model: string;
      requestedModel: string;
      retiredDefault?: string;
    }
  | {
      status: "model_not_found";
      model: string;
      userChoseModel: boolean;
    }
  | { status: "auth_failed"; httpStatus: number; providerMessage: string }
  | { status: "skipped"; reason: string };

type LookupOutcome =
  | { kind: "found" }
  | { kind: "not_found" }
  | { kind: "auth_failed"; httpStatus: number; providerMessage: string }
  | { kind: "unknown"; reason: string };

function isDefaultEndpoint(
  provider: AiProviderId,
  endpoint: string | undefined,
): boolean {
  const trimmed = endpoint?.trim();
  if (!trimmed) return true;
  return (
    trimmed.replace(/\/+$/, "") ===
    getProviderPreset(provider).defaultEndpoint.replace(/\/+$/, "")
  );
}

async function classifyResponse(
  response: Response,
  provider: AiProviderId,
): Promise<LookupOutcome> {
  if (response.ok) return { kind: "found" };
  const providerMessage = extractProviderErrorMessage(
    await response.text().catch(() => ""),
  );
  if (response.status === 404) return { kind: "not_found" };
  if (response.status === 401 || response.status === 403) {
    return {
      kind: "auth_failed",
      httpStatus: response.status,
      providerMessage,
    };
  }
  // Gemini answers a bad key with HTTP 400 ("API key not valid").
  if (
    provider === "gemini" &&
    response.status === 400 &&
    /api key/i.test(providerMessage)
  ) {
    return {
      kind: "auth_failed",
      httpStatus: response.status,
      providerMessage,
    };
  }
  return { kind: "unknown", reason: `HTTP ${response.status}` };
}

function anthropicHeaders(apiKey: string): Record<string, string> {
  return { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION };
}

async function lookupModel(
  provider: AiProviderId,
  model: string,
  apiKey: string,
): Promise<LookupOutcome> {
  const id = encodeURIComponent(model);
  let response: Response;
  switch (provider) {
    case "anthropic":
      response = await fetchWithTimeout(
        `${ANTHROPIC_MODELS_URL}/${id}`,
        { method: "GET", headers: anthropicHeaders(apiKey) },
        PREFLIGHT_TIMEOUT_MS,
      );
      break;
    case "openai":
      response = await fetchWithTimeout(
        `${OPENAI_MODELS_URL}/${id}`,
        { method: "GET", headers: { authorization: `Bearer ${apiKey}` } },
        PREFLIGHT_TIMEOUT_MS,
      );
      break;
    case "gemini":
      response = await fetchWithTimeout(
        `${GEMINI_MODELS_URL}/${id}?key=${encodeURIComponent(apiKey)}`,
        { method: "GET" },
        PREFLIGHT_TIMEOUT_MS,
      );
      break;
    default:
      return {
        kind: "unknown",
        reason: `no model lookup for provider ${provider}`,
      };
  }
  return classifyResponse(response, provider);
}

/**
 * Splits a Claude model id into its family prefix and numeric version:
 * `claude-haiku-5-5` → `{ family: "claude-haiku-", version: [5, 5] }`.
 * Ids with a date snapshot (`claude-3-5-haiku-20241022`) or other suffixes return null.
 */
export function parseClaudeModelVersion(
  id: string,
): { family: string; version: number[] } | null {
  const match = /^(claude-[a-z]+-)(\d+(?:-\d+)*)$/.exec(id.trim());
  if (!match) return null;
  const version = match[2].split("-").map(Number);
  // Two-digit parts at most: anything longer is a date snapshot, not a version.
  if (version.some((part) => !Number.isInteger(part) || part >= 100))
    return null;
  return { family: match[1], version };
}

function compareVersions(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Splits a stable Gemini model id into its tier family and numeric version:
 * `gemini-3.5-flash-lite` → `{ family: "gemini-*-flash-lite", version: [3, 5] }`.
 * Previews, experimental, dated and `-latest` ids return null: a retired default is
 * only ever replaced by a stable model of the same tier.
 */
export function parseGeminiModelVersion(
  id: string,
): { family: string; version: number[] } | null {
  const match = /^gemini-(\d+(?:\.\d+)?)-(flash-lite|flash|pro)$/.exec(
    id.trim(),
  );
  if (!match) return null;
  return {
    family: `gemini-*-${match[2]}`,
    version: match[1].split(".").map(Number),
  };
}

type VersionParser = (
  id: string,
) => { family: string; version: number[] } | null;

const SUCCESSOR_PARSERS: Partial<Record<AiProviderId, VersionParser>> = {
  anthropic: parseClaudeModelVersion,
  gemini: parseGeminiModelVersion,
};

/**
 * The closest successor of a retired model among `availableIds`: same family (Haiku
 * stays Haiku, Flash-Lite stays Flash-Lite), the lowest version above the retired one.
 * Null when there is none.
 */
export function pickClosestSuccessor(
  parse: VersionParser,
  retiredModel: string,
  availableIds: string[],
): string | null {
  const retired = parse(retiredModel);
  if (!retired) return null;
  let best: { id: string; version: number[] } | null = null;
  for (const id of availableIds) {
    const parsed = parse(id);
    if (!parsed || parsed.family !== retired.family) continue;
    if (compareVersions(parsed.version, retired.version) <= 0) continue;
    if (!best || compareVersions(parsed.version, best.version) < 0) {
      best = { id, version: parsed.version };
    }
  }
  return best?.id ?? null;
}

/** {@link pickClosestSuccessor} for Claude model ids. */
export function pickClosestClaudeSuccessor(
  retiredModel: string,
  availableIds: string[],
): string | null {
  return pickClosestSuccessor(
    parseClaudeModelVersion,
    retiredModel,
    availableIds,
  );
}

async function listAnthropicModelIds(apiKey: string): Promise<string[] | null> {
  const ids: string[] = [];
  let afterId: string | undefined;
  for (let page = 0; page < MAX_MODEL_LIST_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: "1000" });
    if (afterId) query.set("after_id", afterId);
    const response = await fetchWithTimeout(
      `${ANTHROPIC_MODELS_URL}?${query.toString()}`,
      { method: "GET", headers: anthropicHeaders(apiKey) },
      PREFLIGHT_TIMEOUT_MS,
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      data?: Array<{ id?: unknown }>;
      has_more?: boolean;
      last_id?: string | null;
    };
    for (const entry of payload.data ?? []) {
      if (typeof entry?.id === "string") ids.push(entry.id);
    }
    if (!payload.has_more || !payload.last_id) break;
    afterId = payload.last_id;
  }
  return ids;
}

async function listGeminiModelIds(apiKey: string): Promise<string[] | null> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_MODEL_LIST_PAGES; page += 1) {
    const query = new URLSearchParams({ pageSize: "1000", key: apiKey });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await fetchWithTimeout(
      `${GEMINI_MODELS_URL}?${query.toString()}`,
      { method: "GET" },
      PREFLIGHT_TIMEOUT_MS,
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      models?: Array<{ name?: unknown }>;
      nextPageToken?: string;
    };
    for (const entry of payload.models ?? []) {
      if (typeof entry?.name === "string")
        ids.push(entry.name.replace(/^models\//, ""));
    }
    if (!payload.nextPageToken) break;
    pageToken = payload.nextPageToken;
  }
  return ids;
}

const MODEL_LISTERS: Partial<
  Record<AiProviderId, (apiKey: string) => Promise<string[] | null>>
> = {
  anthropic: listAnthropicModelIds,
  gemini: listGeminiModelIds,
};

export async function preflightProviderModel(
  input: ModelPreflightInput,
): Promise<ModelPreflightResult> {
  const { provider, model, userChoseModel, apiKey } = input;
  if (!["anthropic", "openai", "gemini"].includes(provider)) {
    return {
      status: "skipped",
      reason: `no model lookup for provider ${provider}`,
    };
  }
  if (!isDefaultEndpoint(provider, input.endpoint)) {
    return { status: "skipped", reason: "custom endpoint" };
  }

  try {
    const outcome = await lookupModel(provider, model, apiKey);
    if (outcome.kind === "found") return { status: "ok", model };
    if (outcome.kind === "auth_failed") {
      return {
        status: "auth_failed",
        httpStatus: outcome.httpStatus,
        providerMessage: outcome.providerMessage,
      };
    }
    if (outcome.kind === "unknown")
      return { status: "skipped", reason: outcome.reason };

    // The model does not exist for this key.
    const parse = SUCCESSOR_PARSERS[provider];
    const listModels = MODEL_LISTERS[provider];
    if (!userChoseModel && parse && listModels) {
      const available = await listModels(apiKey);
      const successor = available
        ? pickClosestSuccessor(parse, model, available)
        : null;
      if (successor)
        return { status: "substituted", model: successor, retiredModel: model };
    }
    if (userChoseModel) {
      // Fall back to the preset default (or its successor) and say so.
      const defaultModel = getProviderPreset(provider).defaultModel;
      if (defaultModel !== model) {
        const fallback = await preflightProviderModel({
          ...input,
          model: defaultModel,
          userChoseModel: false,
        });
        if (fallback.status === "ok") {
          return { status: "fallback", model: defaultModel, requestedModel: model };
        }
        if (fallback.status === "substituted") {
          return {
            status: "fallback",
            model: fallback.model,
            requestedModel: model,
            retiredDefault: defaultModel,
          };
        }
      }
    }
    return {
      status: "model_not_found",
      model,
      userChoseModel,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { status: "skipped", reason };
  }
}

/** Message shown to the user when a model they chose does not exist for their key. */
export function describeModelNotFound(
  provider: AiProviderId,
  result: Extract<ModelPreflightResult, { status: "model_not_found" }>,
): string {
  const name = providerDisplayName(provider);
  if (result.userChoseModel) {
    return `the model "${result.model}" does not exist on ${name} or was retired`;
  }
  return `the default ${name} model "${result.model}" is not available for your API key`;
}
