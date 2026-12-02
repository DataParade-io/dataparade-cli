import { parseProviderJsonContent } from "./provider-json-parse";
import { aiDebugEnabled } from "./provider-contract";

const SECRET_BODY_RE =
  /(?:api[_-]?key|authorization|bearer|x-api-key|key=)[^\s]{8,}/gi;

function redactSecretSubstrings(text: string): string {
  return text.replace(SECRET_BODY_RE, (match) => {
    const eq = match.indexOf("=");
    if (eq >= 0) {
      return `${match.slice(0, eq + 1)}<redacted>`;
    }
    const space = match.indexOf(" ");
    if (space >= 0) {
      return `${match.slice(0, space + 1)}<redacted>`;
    }
    return "<redacted>";
  });
}

export type ProviderHttpErrorRecord = {
  /** Provider name for users ("Anthropic"). */
  providerName: string;
  status: number;
  message: string;
  count: number;
};

const recordedProviderHttpErrors = new Map<string, ProviderHttpErrorRecord>();

const MAX_PROVIDER_ERROR_MESSAGE_CHARS = 300;

/**
 * The provider's own error text from an HTTP error body: `error.message` (Anthropic,
 * OpenAI, Gemini, OpenRouter), a string `error` (Ollama), or the raw body. Secrets
 * are redacted and the result is truncated.
 */
export function extractProviderErrorMessage(body: string): string {
  let message = "";
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    if (typeof parsed?.error === "string") {
      message = parsed.error;
    } else if (typeof parsed?.error?.message === "string") {
      message = parsed.error.message;
    } else if (typeof parsed?.message === "string") {
      message = parsed.message;
    }
  } catch {
    // Not JSON: fall back to the raw body.
  }
  if (!message) message = body;
  const safe = redactSecretSubstrings(message).replace(/\s+/g, " ").trim();
  return safe.length > MAX_PROVIDER_ERROR_MESSAGE_CHARS
    ? `${safe.slice(0, MAX_PROVIDER_ERROR_MESSAGE_CHARS)}…`
    : safe;
}

function recordProviderHttpError(
  providerName: string,
  status: number,
  message: string,
): void {
  const key = `${providerName}\u0000${status}\u0000${message}`;
  const existing = recordedProviderHttpErrors.get(key);
  if (existing) {
    existing.count += 1;
    return;
  }
  recordedProviderHttpErrors.set(key, { providerName, status, message, count: 1 });
}

/**
 * A provider HTTP error in plain words for users: what went wrong and what to do,
 * with the provider's own explanation when it gives one, and no HTTP status codes.
 */
export function describeProviderHttpError(error: ProviderHttpErrorRecord): string {
  const name = error.providerName;
  const said = error.message ? ` ${name} said: "${error.message}"` : "";
  let text: string;
  if (error.status === 401 || error.status === 403) {
    text = `${name} did not accept your API key. Check that it is correct and still active.`;
  } else if (error.status === 404) {
    text = `${name} could not find the model.${said}`;
  } else if (error.status === 429) {
    text = `${name} is limiting your requests (too many requests or no credit left). Try again later.${said}`;
  } else if (error.status >= 500) {
    text = `${name} had a temporary problem. Try again later.`;
  } else {
    text = `${name} rejected the request.${said}`;
  }
  return error.count > 1 ? `${text} (${error.count} requests)` : text;
}

/**
 * Returns the distinct provider HTTP errors seen since the last drain, and clears them.
 * The scan pipeline turns them into user-visible `ai-provider:` warnings, so a bad key
 * (401) or a rejected request (400/404) shows without SCAN_AI_DEBUG.
 */
export function drainProviderHttpErrors(): ProviderHttpErrorRecord[] {
  const out = [...recordedProviderHttpErrors.values()];
  recordedProviderHttpErrors.clear();
  return out;
}

export async function readJsonOrWarn(
  response: Response,
  providerLabel: string,
  /** Provider name for users ("Anthropic"); defaults to `providerLabel`. */
  providerName: string = providerLabel,
): Promise<unknown | null> {
  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    recordProviderHttpError(
      providerName,
      response.status,
      extractProviderErrorMessage(errBody),
    );
    if (aiDebugEnabled()) {
      const safe = redactSecretSubstrings(errBody).slice(0, 1200);
      console.warn(
        `[dataparade-ai] ${providerLabel} HTTP ${response.status}: ${safe}`,
      );
    }
    return null;
  }

  return response.json();
}

export function parseJsonTextOrWarn(
  text: string,
  options: { providerLabel: string; finishReason?: string | null },
): unknown | null {
  const parsed = parseProviderJsonContent(text);
  if (!parsed.ok) {
    if (aiDebugEnabled()) {
      console.warn(
        `[dataparade-ai] ${options.providerLabel} failed to parse model JSON:`,
        parsed.error,
      );
      if (parsed.contextSnippet != null) {
        console.warn(
          `[dataparade-ai] JSON context (near error): ...${parsed.contextSnippet}...`,
        );
      }
      if (options.finishReason != null) {
        console.warn(`[dataparade-ai] finish_reason=${options.finishReason}`);
      }
    }
    return null;
  }
  return parsed.value;
}

export function joinAnthropicTextBlocks(
  content: Array<{ type?: string; text?: string }> | undefined,
): string {
  return (content ?? [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => String(block.text))
    .join("\n");
}
