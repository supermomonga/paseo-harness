/**
 * Rules dsh Web's Models page applies before a write, mirrored for the plugin's Models tab
 * (`@deepseek-ai/dsh-client-ui-settings-models` in dsh 0.3.0-rc.4). Plain functions, shared so
 * they can be tested without a client.
 */

/** pi-ai's Gemini protocol identifier. */
export const GEMINI = "google-generative-ai";
const GEMINI_LEVELS: readonly string[] = ["minimal", "low", "medium", "high", "xhigh"];

/** Printable ASCII without spaces: what an HTTP header value can carry (`normalizeApiKey` in `@deepseek-ai/dsh-credentials`). */
const LEGAL_API_KEY = /^[\x21-\x7E]+$/u;
/** A pasted `NAME=value` environment line. */
const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/u;

/** The conventional reference a typed key is stored under when the profile names none. */
export function deriveKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/gu, "_")}_API_KEY`;
}

/**
 * Why a typed key cannot be saved, or undefined. An empty field is not a failure: it keeps the
 * stored key.
 */
export function apiKeyFailure(draft: string): "keyBlank" | "keyIllegalCharacters" | undefined {
  if (draft.length === 0) return undefined;
  const value = draft.trim();
  if (value.length === 0) return "keyBlank";
  const first = value[0];
  const quoted = (first === '"' || first === "'" || first === "`") && value.length > 1 && value.endsWith(first);
  if (ENV_LINE.test(value) || quoted || !LEGAL_API_KEY.test(value)) return "keyIllegalCharacters";
  return undefined;
}

/** Whether a route speaking this protocol cannot work without an API key (pi-ai's Gemini). */
export function protocolNeedsKey(protocol: string | undefined): boolean {
  return protocol === GEMINI;
}

/** The reasoning levels a protocol's models may declare, and whether their values are fixed. */
export function protocolReasoningLevels(protocol: string | undefined, levels: readonly string[]): { levels: readonly string[]; levelsOnly: boolean } {
  if (protocol !== GEMINI) return { levels, levelsOnly: false };
  return { levels: levels.filter((level) => GEMINI_LEVELS.includes(level)), levelsOnly: true };
}

const PROTOCOL_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  [GEMINI]: "Gemini API",
};

/** A protocol's product name, or its identifier when dsh added one this list does not name. */
export function protocolLabel(protocol: string): string {
  return PROTOCOL_LABELS[protocol] ?? protocol;
}

/** The endpoint placeholder for a protocol: the SDKs append different paths. */
export function endpointPlaceholder(protocol: string | undefined): string {
  if (protocol === "anthropic-messages") return "https://gateway.example";
  if (protocol === GEMINI) return "https://gateway.example/v1beta";
  return "https://gateway.example/v1";
}

/** Why an endpoint cannot be used, or undefined. Empty means "not set". */
export function endpointFailure(value: string): string | undefined {
  const text = value.trim();
  if (text === "") return undefined;
  if (!/^https?:\/\/[^\s/?#]/iu.test(text)) return "Enter a valid HTTP or HTTPS URL.";
  try {
    new URL(text);
    return undefined;
  } catch {
    return "Enter a valid HTTP or HTTPS URL.";
  }
}

/** Why a proxy URL cannot be used, or undefined: dsh's proxies are HTTP or HTTPS URLs with a host (ADR 26). */
export function proxyUrlFailure(draft: string): string | undefined {
  const text = draft.trim();
  if (text === "") return "Enter a proxy URL, or cancel the change.";
  // React Native's URL lacks the protocol and host accessors, so the shape is checked directly.
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//iu.exec(text)?.[1]?.toLowerCase();
  if (scheme === undefined) return "Enter a URL such as http://proxy.example:8080.";
  if (scheme !== "http" && scheme !== "https") return "Only http:// and https:// proxies work; dsh does not support SOCKS.";
  const authority = text.slice(scheme.length + 3).split(/[/?#]/u)[0] ?? "";
  const host = authority.slice(authority.lastIndexOf("@") + 1).replace(/:\d*$/u, "");
  if (host === "" || /\s/u.test(authority)) return "The proxy URL needs a host, such as http://proxy.example:8080.";
  return undefined;
}
