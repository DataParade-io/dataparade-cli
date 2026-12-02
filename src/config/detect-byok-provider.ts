import type { AiProviderId } from "../ai-enrichment/types";

/**
 * Key prefixes that belong to exactly one BYOK provider preset. Order matters: the
 * specific `sk-ant-` / `sk-or-` prefixes come before OpenAI's `sk-proj-` / `sk-svcacct-`.
 * A bare `sk-` key is ambiguous (old OpenAI keys, and other services use it too), so it
 * is not detected.
 */
const KEY_PREFIXES: Array<{ prefix: string; provider: AiProviderId }> = [
  { prefix: "sk-ant-", provider: "anthropic" },
  { prefix: "sk-or-", provider: "openrouter" },
  { prefix: "AIza", provider: "gemini" },
  { prefix: "sk-proj-", provider: "openai" },
  { prefix: "sk-svcacct-", provider: "openai" },
];

/**
 * The BYOK provider a key belongs to, from its prefix, or undefined when the prefix
 * does not identify one. Only reads the start of the key; never logs or sends it.
 */
export function detectByokProviderFromKey(
  apiKey: string | undefined,
): AiProviderId | undefined {
  const key = apiKey?.trim();
  if (!key) return undefined;
  return KEY_PREFIXES.find(({ prefix }) => key.startsWith(prefix))?.provider;
}

export const MISSING_BYOK_PROVIDER_MESSAGE =
  "could not tell which AI provider your API key belongs to; set the provider (anthropic, openai, gemini, openrouter or local)";
