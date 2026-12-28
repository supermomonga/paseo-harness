/**
 * The Models tab's rules, after dsh Web's Models page (`@deepseek-ai/dsh-client-ui-settings-models`
 * in dsh 0.3.0-rc.4): how an edit becomes settings operations, model, reasoning, and retry checks,
 * the API key field's states, and the model picker's merge. Plain functions, so they are testable
 * without a client.
 */
import type { CredentialState, ProviderRow, RetryFieldSpec, SettingsOp } from "./models.js";
import { apiKeyFailure, deriveKeyRef, GEMINI, protocolNeedsKey } from "./provider-rules.js";

export type JsonObject = Record<string, unknown>;
export type Layout = "deepseek" | "pi-ai" | "commandcode" | "explabs" | "sakura-ai-engine" | "mistral-vibe" | "fireworks-nexus" | "vercel-token-pass" | "routerplus-pass" | "unknown";

export const isPlainObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A non-blank string field, or undefined. */
export function stringAt(value: unknown, key: string): string | undefined {
  if (!isPlainObject(value)) return undefined;
  const field = value[key];
  return typeof field === "string" && field.trim() !== "" ? field : undefined;
}

export const layoutOf = (ns: string): Layout =>
  ns === "llm-deepseek"
    ? "deepseek"
    : ns === "llm-pi-ai"
      ? "pi-ai"
      : ns === "llm-commandcode"
        ? "commandcode"
        : ns === "llm-explabs"
          ? "explabs"
          : ns === "llm-sakura-ai-engine"
            ? "sakura-ai-engine"
            : ns === "llm-mistral-vibe"
              ? "mistral-vibe"
              : ns === "llm-fireworks-nexus"
                ? "fireworks-nexus"
                : ns === "llm-vercel-token-pass"
                  ? "vercel-token-pass"
                  : ns === "llm-routerplus-pass"
                    ? "routerplus-pass"
                    : "unknown";

/** Bundled routes whose models come from the provider's own catalog, chosen with the model picker (ADR 20, ADR 27, ADR 39, ADR 41, ADR 54, ADR 60, ADR 61). */
export const catalogLayout = (layout: Layout): layout is "commandcode" | "explabs" | "sakura-ai-engine" | "mistral-vibe" | "fireworks-nexus" | "vercel-token-pass" | "routerplus-pass" =>
  layout === "commandcode" ||
  layout === "explabs" ||
  layout === "sakura-ai-engine" ||
  layout === "mistral-vibe" ||
  layout === "fireworks-nexus" ||
  layout === "vercel-token-pass" ||
  layout === "routerplus-pass";

export const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/**
 * The operations that turn `before` into `after` under `base`: plain objects are diffed leaf by
 * leaf, arrays and scalars are set whole, and removed keys are unset.
 */
export function pathOps(base: readonly string[], before: unknown, after: JsonObject): SettingsOp[] {
  const previous = isPlainObject(before) ? before : {};
  const ops: SettingsOp[] = [];
  for (const [key, value] of Object.entries(after)) {
    const prior = previous[key];
    if (JSON.stringify(prior) === JSON.stringify(value)) continue;
    if (isPlainObject(value) && (prior === undefined || isPlainObject(prior))) ops.push(...pathOps([...base, key], prior, value));
    else ops.push({ op: "set", path: [...base, key], value });
  }
  for (const key of Object.keys(previous)) if (!(key in after)) ops.push({ op: "unset", path: [...base, key] });
  return ops;
}

// --- rows -------------------------------------------------------------------------------------

/** How copy names a provider: its ID, or "Name (id)". */
export const providerLabel = (row: Pick<ProviderRow, "provider" | "displayName">): string =>
  row.displayName === row.provider ? row.provider : `${row.displayName} (${row.provider})`;

/** The stored key deleting a provider also removes, or undefined to keep it. */
export function deleteCredentialRef(row: ProviderRow): string | undefined {
  const derived = deriveKeyRef(row.provider);
  return row.apiKeyEnv === derived && row.credential?.configured === true && row.credential.writable ? derived : undefined;
}

/** dsh's official DeepSeek route: a whole adapter plugin, always loaded, rather than an entry. */
export const OFFICIAL_DEEPSEEK = "deepseek-official";

/**
 * A route a whole adapter plugin owns (the official DeepSeek route, the bundled Command Code
 * route): always loaded, configured by the plugin's whole settings section, and serving nothing
 * without a key.
 */
export const builtinRoute = (row: Pick<ProviderRow, "provider" | "settingsPath" | "settingsNs">): boolean =>
  row.settingsNs !== "" && row.settingsPath.length === 0 && row.provider !== "deepseek-account";

const userKeys = (row: ProviderRow): string[] => (isPlainObject(row.profile.user) ? Object.keys(row.profile.user) : []);

/**
 * Whether a built-in route counts as added. dsh always loads it, but it serves nothing without a
 * key, so the tab lists it once it has a key, or settings someone customized.
 */
export const officialAdded = (row: ProviderRow): boolean => row.credential?.configured === true || userKeys(row).length > 0;

type Namespaces = Readonly<Record<string, unknown>>;

/** Whether the tab lists a provider as added. */
export function listedProvider(row: ProviderRow, namespaces: Namespaces): boolean {
  if (!row.configured || row.settingsNs === "") return false;
  if (row.provider === "deepseek-account") return true;
  if (namespaces[row.settingsNs] === undefined) return false;
  return !builtinRoute(row) || officialAdded(row);
}

/** Whether "Add provider" offers a provider from the catalog. */
export function addableProvider(row: ProviderRow, namespaces: Namespaces): boolean {
  if (row.settingsNs === "" || namespaces[row.settingsNs] === undefined) return false;
  return !row.configured || (builtinRoute(row) && !officialAdded(row));
}

/**
 * What "Delete" does to a provider, or undefined when it cannot be deleted: a profile only the
 * user layer holds goes, with its derived stored key; the official DeepSeek route loses its stored
 * key and returns its customized settings to the defaults.
 */
export function removal(row: ProviderRow): { steps: ApplyPlan["steps"]; removesKey: boolean; resetsSettings: boolean } | undefined {
  if (builtinRoute(row)) {
    const ref = row.apiKeyEnv ?? deriveKeyRef(row.provider);
    const stored = row.credential?.configured === true && row.credential.writable && row.credential.source === "file";
    const keys = userKeys(row);
    const steps: ApplyPlan["steps"] = [
      ...(stored ? [{ kind: "credential.unset" as const, ref }] : []),
      ...(keys.length > 0 ? [{ kind: "settings" as const, ns: row.settingsNs, ops: keys.map((key) => ({ op: "unset" as const, path: [key] })) }] : []),
    ];
    return steps.length > 0 ? { steps, removesKey: stored, resetsSettings: keys.length > 0 } : undefined;
  }
  if (!row.removable) return undefined;
  const credential = deleteCredentialRef(row);
  return {
    steps: [
      ...(credential ? [{ kind: "credential.unset" as const, ref: credential }] : []),
      { kind: "settings" as const, ns: row.settingsNs, ops: [{ op: "unset" as const, path: row.settingsPath }] },
    ],
    removesKey: credential !== undefined,
    resetsSettings: false,
  };
}

const ROUTE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** A new custom provider's ID: an error, a hint, or undefined when empty. */
export function routeCheck(route: string, taken: readonly string[]): { error?: string; hint?: string } {
  if (route !== "" && !ROUTE_ID.test(route)) return { error: "Start with a lowercase letter; then lowercase letters, digits, and dashes." };
  if (route !== "" && taken.includes(route)) return { error: "A provider already uses this ID." };
  // Model Routers are served as the "router" route (ADR 35).
  if (route === "router") return { error: "Model Routers use this ID; choose another." };
  return { hint: "Lowercase identifier, starting with a letter, that uniquely names this provider in requests and as its credential name." };
}

// --- capacities -------------------------------------------------------------------------------

/** `128K` → 128000, `1M` → 1000000; empty → undefined (inherit); anything else → NaN. */
export function parseCapacity(text: string): number | undefined {
  const value = text.trim();
  if (value === "") return undefined;
  const match = /^(\d+(?:\.\d+)?)([km])?$/iu.exec(value);
  if (!match) return Number.NaN;
  const scale = match[2] === undefined ? 1 : match[2].toLowerCase() === "k" ? 1_000 : 1_000_000;
  const number = Number(match[1]) * scale;
  const rounded = Math.round(number);
  return Math.abs(number - rounded) < 1e-6 ? rounded : number;
}

export function formatCapacity(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  if (Number.isInteger(value) && value > 0 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (Number.isInteger(value) && value > 0 && value % 1_000 === 0) return `${value / 1_000}K`;
  return String(value);
}

// --- models -----------------------------------------------------------------------------------

export type ModelRowData = JsonObject;

const positiveCount = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;

/** The first row failure, as "Model {n}: {message}". */
export function modelFailure(rows: readonly ModelRowData[]): string | undefined {
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const id = typeof row.id === "string" ? row.id.trim() : "";
    let message: string | undefined;
    if (id === "") message = "Model ID is required.";
    else if (seen.has(id)) message = "Model ID must be unique.";
    else if ("name" in row && (typeof row.name !== "string" || row.name === "")) message = "Display name cannot be empty.";
    else if ("contextWindow" in row && !positiveCount(row.contextWindow))
      message = "Context window must be a positive count, like 131072, 256K, or 1M.";
    else if ("maxTokens" in row && !positiveCount(row.maxTokens)) message = "Max output tokens must be a positive count, like 8192, 64K, or 1M.";
    seen.add(id);
    if (message) return `Model ${index + 1}: ${message}`;
  }
  return undefined;
}

export const reasoningDefault = (level: string): string | null => (level === "off" ? null : level);

/** A reasoning-levels table as entries, or undefined when reasoning levels are off. */
export function effortEntries(value: unknown): Array<[string, unknown]> | undefined {
  if (value === null) return [];
  if (!isPlainObject(value)) return undefined;
  return Object.entries(value);
}

/** The levels a switched-on table starts with. Off is left to the user: only a model that can stop reasoning declares it. */
export function initialEfforts(offered: readonly string[]): JsonObject {
  return Object.fromEntries(["low", "medium", "high"].filter((level) => offered.includes(level)).map((level) => [level, reasoningDefault(level)]));
}

/** The level "Add level" adds: the first unused one above the highest used, else the first unused. */
export function nextLevel(used: readonly string[], offered: readonly string[]): string | undefined {
  const highest = Math.max(-1, ...used.map((level) => offered.indexOf(level)));
  return offered.find((level, index) => index > highest && !used.includes(level)) ?? offered.find((level) => !used.includes(level));
}

/** A row's level changed: keep a custom value only between two thinking levels. */
export function changedLevelValue(oldLevel: string, oldValue: unknown, newLevel: string, levelsOnly: boolean): string | null {
  const custom = typeof oldValue === "string" && oldValue !== "" && oldValue !== oldLevel;
  return !levelsOnly && custom && oldLevel !== "off" && newLevel !== "off" ? (oldValue as string) : reasoningDefault(newLevel);
}

export function reasoningRowFailure(value: unknown, offered: readonly string[], levelsOnly: boolean): string | undefined {
  const entries = effortEntries(value);
  if (entries === undefined) return undefined;
  if (levelsOnly && entries.some(([level, api]) => !offered.includes(level) || api !== level))
    return "This API protocol accepts only the minimal, low, medium, high, and xhigh levels, each with its level name as the API value. Change or remove the other levels.";
  if (entries.some(([level, api]) => !(typeof api === "string" && api !== "") && !(api === null && level === "off")))
    return "Every level besides Off needs an API value, and no value can be empty.";
  if (!entries.some(([level]) => level !== "off")) return "Add at least one level besides Off, or turn reasoning levels off.";
  return undefined;
}

export function reasoningFailure(rows: readonly ModelRowData[], offered: readonly string[], levelsOnly: boolean): string | undefined {
  for (const [index, row] of rows.entries()) {
    const message = reasoningRowFailure(row.reasoningEfforts, offered, levelsOnly);
    if (message) return `Model ${index + 1}: ${message}`;
  }
  return undefined;
}

export interface Candidate {
  id: string;
  name?: string | undefined;
  contextWindow?: number | undefined;
  maxTokens?: number | undefined;
  inputModalities?: string[] | undefined;
}

/** Which candidates the picker opens with checked. */
export function defaultPicked(rows: readonly ModelRowData[], candidates: readonly Candidate[]): Set<string> {
  const ids = new Set(rows.map((row) => (typeof row.id === "string" ? row.id : "")).filter((id) => id.trim() !== ""));
  if (ids.size === 0) return new Set(candidates.map((candidate) => candidate.id));
  return new Set(candidates.filter((candidate) => ids.has(candidate.id)).map((candidate) => candidate.id));
}

/** "Update list": drop unchecked listed rows, keep the rest as they are, append new checked ones. */
export function adoptPicked(rows: readonly ModelRowData[], candidates: readonly Candidate[], picked: ReadonlySet<string>): ModelRowData[] {
  const listed = new Set(candidates.map((candidate) => candidate.id));
  const kept = rows.filter((row) => !(typeof row.id === "string" && listed.has(row.id) && !picked.has(row.id)));
  const keptIds = new Set(kept.map((row) => row.id));
  const added = candidates
    .filter((candidate) => picked.has(candidate.id) && !keptIds.has(candidate.id))
    .map((candidate) => ({
      id: candidate.id,
      ...(candidate.name !== undefined ? { name: candidate.name } : {}),
      ...(candidate.contextWindow !== undefined ? { contextWindow: candidate.contextWindow } : {}),
      ...(candidate.maxTokens !== undefined ? { maxTokens: candidate.maxTokens } : {}),
      ...(candidate.inputModalities !== undefined ? { input: [...candidate.inputModalities] } : {}),
    }));
  return [...kept, ...added];
}

// --- API key ----------------------------------------------------------------------------------

/** The key input: untouched, typed, or a staged (or already applied) removal of the saved key. */
export type KeyDraft = { kind: "untouched" } | { kind: "typed"; text: string } | { kind: "removal"; ref: string; applied: boolean };

export interface KeyView {
  /** Keyless native authentication (such as an OAuth-only route): no key field. */
  hidden: boolean;
  /** Where a typed key is stored. */
  keyRef: string;
  /** The saved key the field can stage for removal. */
  saved?: { ref: string; masked?: string | undefined; writable: boolean } | undefined;
  /** Whether the removal unsets the derived `apiKeyEnv`, restoring native authentication. */
  clearsDerivedRef: boolean;
  placeholder: string;
  hint?: { text: string; tone: "muted" | "success" | "notice" } | undefined;
  /** Why Apply and Fetch are blocked by the key, or undefined. */
  failure?: { text: string; requirement: boolean } | undefined;
  /** The environment variables the help text names. */
  helpRefs: string[];
}

export interface KeyInputs {
  layout: Layout;
  row: ProviderRow;
  draft: JsonObject;
  effective: unknown;
  base: unknown;
  key: KeyDraft;
  credentialError?: string | undefined;
}

export function keyView({ layout, row, draft, effective, base, key }: KeyInputs): KeyView {
  const derived = deriveKeyRef(row.provider);
  const removal = key.kind === "removal" ? key : undefined;
  const clearsDerivedRef = removal !== undefined && layout === "pi-ai" && row.nativeAuth !== undefined && stringAt(draft, "apiKeyEnv") === derived;
  const namedRef = clearsDerivedRef ? stringAt(base, "apiKeyEnv") : stringAt(effective, "apiKeyEnv");
  const native = namedRef === undefined ? row.nativeAuth : undefined;
  const hidden = namedRef === undefined && native !== undefined && native.env.length === 0 && native.oauth;
  const endpointRefs = new Set(row.baseURLEnv ?? []);
  const authRefs = namedRef !== undefined ? [namedRef] : (native?.env ?? []).filter((ref) => !endpointRefs.has(ref));
  const visibleRefs = authRefs.filter((ref) => !ref.toLowerCase().includes("oauth"));
  const keyHint = visibleRefs[0];
  const checked = authRefs.flatMap((ref) => {
    const info: CredentialState | undefined = row.credentialChecks?.[ref] ?? (ref === namedRef ? row.credential : undefined);
    return info ? [{ ref, info }] : [];
  });
  const detected = checked.find((check) => check.info.configured);
  const detectedVisible = detected && visibleRefs.includes(detected.ref) ? detected.ref : undefined;
  const missingRefs = checked.length > 0 && checked.every((check) => !check.info.configured);
  const savedCredential = detected?.info.source === "file" && detectedVisible !== undefined;
  const keyRef = stringAt(effective, "apiKeyEnv") ?? derived;

  const typed = key.kind === "typed" ? key.text : "";
  let placeholder = keyHint === undefined ? "Enter your API key" : `Leave blank to use env as auth (${keyHint})`;
  // A saved key whose credential store gives no preview still shows that one is saved.
  if (key.kind === "untouched" && savedCredential) placeholder = detected?.info.masked ?? "••••••••";

  // As on dsh's Models page, the line below the field speaks only for environment fallbacks and
  // for a cleared key that needs another Apply.
  let hint: KeyView["hint"];
  const shown = detectedVisible ?? keyHint;
  if (key.kind === "typed" && typed !== "") hint = undefined;
  else if (removal)
    hint = removal.applied ? { text: "Key cleared. Apply again to finish settings; this deletion cannot be undone.", tone: "notice" } : undefined;
  else if (keyHint === undefined || savedCredential) hint = undefined;
  else if (detected === undefined)
    hint = missingRefs
      ? { text: `Env var not detected. Enter an API key, or configure ${shown} in your env.`, tone: "notice" }
      : { text: "Environment credential status has not been confirmed.", tone: "muted" };
  else if (detectedVisible === undefined) hint = { text: "Env var detected.", tone: "success" };
  else hint = { text: `Env var detected. (${detectedVisible})`, tone: "success" };

  let failure: KeyView["failure"];
  const shape = apiKeyFailure(typed);
  if (shape === "keyBlank") failure = { text: "Enter the API key, or leave the field empty to keep the stored one.", requirement: false };
  else if (shape) failure = { text: "This API key is not in a valid format. Please check it.", requirement: false };
  else if (
    layout === "pi-ai" &&
    protocolNeedsKey(stringAt(draft, "api") ?? stringAt(effective, "api")) &&
    stringAt(draft, "apiKeyEnv") === undefined &&
    stringAt(effective, "apiKeyEnv") === undefined &&
    typed.trim() === ""
  )
    failure = { text: "Enter an API key to continue.", requirement: true };

  return {
    hidden,
    keyRef,
    saved: savedCredential && detected ? { ref: detected.ref, masked: detected.info.masked, writable: detected.info.writable } : undefined,
    clearsDerivedRef,
    placeholder,
    hint,
    failure,
    helpRefs: visibleRefs,
  };
}

// --- retry policy -----------------------------------------------------------------------------

export const RETRY_LABELS: Record<string, string> = {
  maxRetries: "Max retries",
  retryableCodes: "Error codes",
  backoff: "Backoff",
  initialDelayMs: "Initial delay (ms)",
  maxDelayMs: "Max delay (ms)",
  jitterRatio: "Jitter ratio",
};

export const RETRY_MODE_LABELS: Record<string, string> = { normal: "Transient errors", always: "All errors" };

export const RETRY_CODE_LABELS: Record<string, string> = {
  EMPTY_RESPONSE: "Empty response",
  INVALID_TOOL_ARGUMENTS: "Invalid tool arguments",
  MALFORMED_RESPONSE: "Malformed response",
  QUOTA: "Quota exceeded",
  RATE_LIMIT: "Rate limited",
  SERVER: "Server error",
  STREAM_CLOSED: "Stream closed early",
  TIMEOUT: "Timeout",
  TRANSPORT: "Network error",
};

export interface RetryMode {
  mode: string;
  fields: RetryFieldSpec[];
}

/** The mode the composition base selects, or the schema's first. */
export function inheritedRetryMode(modes: readonly RetryMode[], base: unknown): string | undefined {
  const mode = isPlainObject(base) && isPlainObject(base.retryPolicy) ? base.retryPolicy.mode : undefined;
  return typeof mode === "string" && modes.some((candidate) => candidate.mode === mode) ? mode : modes[0]?.mode;
}

/** The value a field inherits: the base policy's, else the schema default. */
export function inheritedRetryValue(base: unknown, path: readonly string[], field: RetryFieldSpec): unknown {
  let node: unknown = isPlainObject(base) ? base.retryPolicy : undefined;
  for (const key of path) node = isPlainObject(node) ? node[key] : undefined;
  return node !== undefined ? node : field.default;
}

const POSITIVE_MIN = Number.MIN_VALUE;

function numberFailure(value: unknown, field: RetryFieldSpec): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number.";
  if (field.integer && !Number.isInteger(value)) return "Enter a whole number.";
  if (field.min === POSITIVE_MIN && value <= 0) return "Must be greater than 0.";
  if (field.min !== undefined && field.min !== POSITIVE_MIN && value < field.min) return `Must be at least ${field.min}.`;
  if (field.max !== undefined && value > field.max) return `Must be at most ${field.max}.`;
  return undefined;
}

/** The first retry-policy failure, as a field path and message, while the draft holds a policy. */
export function retryFailure(policy: unknown, modes: readonly RetryMode[], base: unknown): { path: string[]; message: string } | undefined {
  if (policy === undefined) return undefined;
  const branch = isPlainObject(policy) ? modes.find((mode) => mode.mode === policy.mode) : undefined;
  if (!isPlainObject(policy) || branch === undefined) return { path: [], message: "Choose a retry mode." };
  const walk = (fields: readonly RetryFieldSpec[], path: string[], user: unknown): { path: string[]; message: string } | undefined => {
    for (const field of fields) {
      const fieldPath = [...path, field.key];
      const own = isPlainObject(user) ? user[field.key] : undefined;
      if (field.kind === "group") {
        const nested = walk(field.fields ?? [], fieldPath, own);
        if (nested) return nested;
        continue;
      }
      const value = own !== undefined ? own : inheritedRetryValue(base, fieldPath, field);
      if (field.kind === "number") {
        const message = numberFailure(value, field);
        if (message) return { path: fieldPath, message };
      } else if (field.kind === "codes" && own !== undefined) {
        if (!Array.isArray(own) || own.length === 0 || own.some((code) => typeof code !== "string" || code === ""))
          return { path: fieldPath, message: "Error codes must be non-empty text." };
        if (new Set(own).size !== own.length) return { path: fieldPath, message: "Each error code may appear once." };
      }
    }
    return undefined;
  };
  const failure = walk(branch.fields, [], policy);
  if (failure) return failure;
  const backoff = branch.fields.find((field) => field.key === "backoff");
  if (backoff?.kind === "group") {
    const value = (key: string) => {
      const own = isPlainObject(policy.backoff) ? policy.backoff[key] : undefined;
      const field = backoff.fields?.find((candidate) => candidate.key === key);
      return own !== undefined ? own : field ? inheritedRetryValue(base, ["backoff", key], field) : undefined;
    };
    const initial = value("initialDelayMs");
    const max = value("maxDelayMs");
    if (typeof initial === "number" && typeof max === "number" && initial > max)
      return { path: ["backoff", "initialDelayMs"], message: "Initial delay cannot exceed max delay." };
  }
  return undefined;
}

/** A typed retry number: empty → undefined (inherit), a number → the number, else the raw text. */
export function parseRetryNumber(text: string): unknown {
  const value = text.trim();
  if (value === "") return undefined;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(value) ? Number(value) : value;
}

/** Switching modes keeps only the fields the new mode declares. */
export function switchRetryMode(policy: unknown, mode: RetryMode): JsonObject {
  const keys = new Set(mode.fields.map((field) => field.key));
  const kept = isPlainObject(policy) ? Object.fromEntries(Object.entries(policy).filter(([key]) => keys.has(key))) : {};
  return { mode: mode.mode, ...kept };
}

/** A stored policy without a mode gets the inherited one when the editor opens. */
export function fillRetryMode(draft: JsonObject, modes: readonly RetryMode[], base: unknown): JsonObject {
  if (!isPlainObject(draft.retryPolicy) || typeof draft.retryPolicy.mode === "string") return draft;
  const mode = inheritedRetryMode(modes, base);
  return mode === undefined ? draft : { ...draft, retryPolicy: { ...draft.retryPolicy, mode } };
}

// --- applying an editor -----------------------------------------------------------------------

export interface ApplyPlan {
  steps: Array<
    | { kind: "settings"; ns: string; ops: SettingsOp[] }
    | { kind: "credential.set"; ref: string; value: string }
    | { kind: "credential.unset"; ref: string }
  >;
  /** The profile as it will stand, to adopt after the settings step succeeds. */
  next: JsonObject;
  /** The index of each kind of step, to tell what a failure left done. */
  removalStep?: number | undefined;
  settingsStep?: number | undefined;
  keyStep?: number | undefined;
}

/**
 * The steps of one Apply, in dsh's order: remove a staged key, write the settings, store a typed
 * key.
 */
export function planApply(input: {
  layout: Layout;
  row: ProviderRow;
  draft: JsonObject;
  committed: unknown;
  effective: unknown;
  base: unknown;
  key: KeyDraft;
  view: KeyView;
}): ApplyPlan {
  const { layout, row, draft, committed, effective, base, key, view } = input;
  const profileDraft = clone(draft);
  if (view.clearsDerivedRef) delete profileDraft.apiKeyEnv;
  const typed = key.kind === "typed" ? key.text.trim() : "";
  const next = { ...profileDraft };
  if (layout === "pi-ai" && stringAt(profileDraft, "apiKeyEnv") === undefined && stringAt(base, "apiKeyEnv") === undefined && typed !== "")
    next.apiKeyEnv = view.keyRef;
  const materialize = layout === "pi-ai" && effective === undefined && committed === undefined && Object.keys(next).length === 0;
  const ops: SettingsOp[] = materialize ? [{ op: "set", path: [...row.settingsPath], value: {} }] : pathOps(row.settingsPath, committed, next);
  const plan: ApplyPlan = { steps: [], next };
  if (key.kind === "removal" && !key.applied) {
    plan.removalStep = plan.steps.length;
    plan.steps.push({ kind: "credential.unset", ref: key.ref });
  }
  if (ops.length > 0) {
    plan.settingsStep = plan.steps.length;
    plan.steps.push({ kind: "settings", ns: row.settingsNs, ops });
  }
  if (typed !== "") {
    plan.keyStep = plan.steps.length;
    plan.steps.push({ kind: "credential.set", ref: view.keyRef, value: typed });
  }
  return plan;
}

/** The input types a row shows when it declares none. */
export function inputFallback(input: {
  layout: Layout;
  declared: boolean;
  catalogInput?: string[] | undefined;
  effective: unknown;
}): string[] {
  if (input.layout === "pi-ai") {
    const route = isPlainObject(input.effective) && Array.isArray(input.effective.defaultInput) ? (input.effective.defaultInput as string[]) : undefined;
    const shown = (!input.declared ? input.catalogInput : undefined) ?? route;
    if (shown && shown.length > 0) return shown;
  }
  return ["text"];
}

// --- Command Code's model choice (ADR 20) ----------------------------------------------------

interface CommandCodeModelFacts {
  id: string;
  name: string;
  zdr: boolean;
  included: boolean;
  needsPlan?: string | undefined;
}

/** The models the picker offers: those the plan includes, and only ZDR-capable ones when asked. */
export function commandCodeCandidates(models: readonly CommandCodeModelFacts[], zdrOnly: boolean): Candidate[] {
  return models.filter((model) => model.included && (!zdrOnly || model.zdr)).map((model) => ({ id: model.id, name: model.name }));
}

/** Which candidates the picker opens with checked: the chosen ones, or all when none are chosen. */
export function chosenPicked(chosen: readonly string[], candidates: readonly Candidate[]): Set<string> {
  return new Set(chosen.length === 0 ? candidates.map((candidate) => candidate.id) : candidates.filter((candidate) => chosen.includes(candidate.id)).map((candidate) => candidate.id));
}

/**
 * The chosen list after the picker: chosen models stay in their order, newly checked ones follow
 * in catalog order. Undefined lists every model, which is also what checking all of them from
 * "all" leaves.
 */
export function adoptChosen(chosen: readonly string[], candidates: readonly Candidate[], picked: ReadonlySet<string>): string[] | undefined {
  const offered = candidates.filter((candidate) => picked.has(candidate.id)).map((candidate) => candidate.id);
  if (chosen.length === 0 && offered.length === candidates.length) return undefined;
  const kept = chosen.filter((id) => picked.has(id));
  return [...kept, ...offered.filter((id) => !kept.includes(id))];
}

/** Why a chosen model is not listed, or undefined when it is. */
export function chosenProblem(id: string, models: readonly CommandCodeModelFacts[] | undefined, zdrOnly: boolean, provider = "commandcode"): string | undefined {
  if (models === undefined) return undefined;
  const model = models.find((candidate) => candidate.id === id);
  if (model === undefined)
    return provider === "commandcode"
      ? "Not in Command Code's catalog"
      : provider === "sakura-ai-engine"
        ? "Not in Sakura AI Engine's model list"
        : provider === "mistral-vibe"
          ? "Not in Mistral Vibe's model list"
          : provider === "fireworks-nexus"
            ? "Not in Fireworks Nexus's model list"
            : provider === "vercel-token-pass"
              ? "Not in Vercel Token Pass's model list"
              : provider === "routerplus-pass"
                ? "Not in RouterPlus Pass's model list"
                : "Not in Experiential Labs' model list";
  if (!model.included) return model.needsPlan ? `Not listed: needs the ${model.needsPlan} plan or higher` : "Not listed: your plan does not include it";
  if (zdrOnly && !model.zdr) return "Not listed: no zero data retention";
  return undefined;
}

export { GEMINI };
