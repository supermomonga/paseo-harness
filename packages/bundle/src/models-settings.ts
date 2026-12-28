import { createHash } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import { credentialRef, normalizeApiKey } from "@deepseek-ai/dsh-credentials";
import type { SettingsDescriptor } from "@deepseek-ai/dsh-settings";
import type {
  CredentialState,
  DiscoveredModel,
  Json,
  ModelDiscoveryRequest,
  ModelsApplyResult,
  ModelsSnapshot,
  ModelsStep,
  NamespaceState,
  ProviderRowState,
  RetryFieldSpec,
} from "../../provider/server/protocol.js";
import { listRoutes } from "./catalog.js";
import { maskProxyUrl, PROXIES_REF, proxyUrlProblem, storedProxies } from "./provider-proxy.js";

/**
 * The backend of the plugin's Models settings tab, after dsh Web's Models page
 * (`@deepseek-ai/dsh-client-ui-settings-models`): the configurable-provider directory joined with
 * dsh's settings forms and credential descriptions, writes through dsh's settings service into the
 * profile's `cordis.patch.yml`, and model discovery. Schema reads happen here, so the client gets
 * a schema-free view.
 *
 * Provider keys are read only from dsh's credential file; the launch environment is narrowed so
 * environment variables never configure a provider (ADR 62).
 */

/** A route key that cannot collide with a configured one, for reading a dict's entry schema. */
const PROBE_ROUTE = "\u0000probe";
const DISCOVERY_TIMEOUT_MS = 30_000;
const ACCOUNT = "deepseek-account";

// --- serialized schemastery schemas ---------------------------------------------------------

interface SchemaNode {
  type: string;
  meta?: Record<string, unknown>;
  dict?: Record<string, unknown>;
  inner?: unknown;
  sKey?: unknown;
  list?: unknown[];
  value?: unknown;
}

/** A `schema.toJSON()` envelope: `{ uid, refs }`, where nodes point at each other by uid. */
class SchemaView {
  private readonly refs: Record<string, SchemaNode>;
  private readonly rootId: unknown;

  constructor(envelope: unknown) {
    const value = (envelope ?? {}) as { uid?: unknown; refs?: Record<string, SchemaNode> };
    this.refs = value.refs ?? {};
    this.rootId = value.uid;
  }

  node(ref: unknown): SchemaNode | undefined {
    if (ref !== null && typeof ref === "object") return ref as SchemaNode;
    return this.refs[String(ref)];
  }

  /** The schema of the value at `path`, trying each branch of a union or intersection. */
  at(path: readonly string[], ref: unknown = this.rootId): SchemaNode | undefined {
    const node = this.node(ref);
    if (node === undefined) return undefined;
    const [head, ...rest] = path;
    if (head === undefined) return node;
    switch (node.type) {
      case "object":
        return node.dict && head in node.dict ? this.at(rest, node.dict[head]) : undefined;
      case "dict":
      case "array":
        return this.at(rest, node.inner);
      case "union":
      case "intersect":
        for (const branch of node.list ?? []) {
          const found = this.at(path, branch);
          if (found !== undefined) return found;
        }
        return undefined;
      default:
        return undefined;
    }
  }

  /** The constant values of a union's branches. */
  constants(node: SchemaNode | undefined): unknown[] {
    if (node?.type !== "union") return [];
    return (node.list ?? []).map((branch) => this.node(branch)).filter((branch) => branch?.type === "const").map((branch) => branch!.value);
  }

  /** The editable fields of one retry-policy mode. */
  retryFields(node: SchemaNode): RetryFieldSpec[] {
    const fields: RetryFieldSpec[] = [];
    for (const [key, ref] of Object.entries(node.dict ?? {})) {
      if (key === "mode") continue;
      const child = this.node(ref);
      if (child === undefined) continue;
      const meta = child.meta ?? {};
      if (child.type === "number") {
        fields.push({
          key,
          kind: "number",
          ...(typeof meta.min === "number" ? { min: meta.min } : {}),
          ...(typeof meta.max === "number" ? { max: meta.max } : {}),
          ...(meta.step === 1 ? { integer: true } : {}),
          ...(meta.default !== undefined ? { default: meta.default as Json } : {}),
        });
      } else if (child.type === "array") {
        const inner = this.node(child.inner);
        const branches = inner?.type === "union" ? (inner.list ?? []).map((branch) => this.node(branch)) : [inner];
        const choices = branches.filter((branch) => branch?.type === "const" && typeof branch.value === "string").map((branch) => String(branch!.value));
        fields.push({
          key,
          kind: "codes",
          choices,
          custom: branches.some((branch) => branch?.type === "string"),
          ...(typeof meta.min === "number" ? { min: meta.min } : {}),
          ...(meta.default !== undefined ? { default: meta.default as Json } : {}),
        });
      } else if (child.type === "object") {
        fields.push({ key, kind: "group", fields: this.retryFields(child) });
      }
    }
    return fields;
  }
}

// --- JSON paths -------------------------------------------------------------------------------

function getPath(value: unknown, path: readonly string[]): unknown {
  let node = value;
  for (const key of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

function hasPath(value: unknown, path: readonly string[]): boolean {
  let node = value;
  for (const key of path) {
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, key)) return false;
    node = (node as Record<string, unknown>)[key];
  }
  return true;
}

/** A fingerprint of a namespace's stored user section, for refusing writes from a stale screen. */
export function versionOf(descriptor: SettingsDescriptor | undefined): string {
  return createHash("sha256")
    .update(JSON.stringify(descriptor?.user ?? null))
    .digest("hex")
    .slice(0, 16);
}

/** The conventional reference a typed key is stored under when the profile names none. */
export function deriveKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/gu, "_")}_API_KEY`;
}

// --- snapshot ---------------------------------------------------------------------------------

function describeAll(ctx: Context): Map<string, SettingsDescriptor> {
  return new Map(ctx.settings.describe({ redactSecrets: true }).map((descriptor) => [String(descriptor.ns), descriptor]));
}

function namespaceState(descriptor: SettingsDescriptor, profilePath: readonly string[]): NamespaceState {
  const schema = new SchemaView(descriptor.schema);
  const retry = schema.at([...profilePath, "retryPolicy"]);
  const branches = retry?.type === "union" ? (retry.list ?? []).map((branch) => schema.node(branch)) : retry ? [retry] : [];
  const retryModes = branches.flatMap((branch) => {
    if (branch?.type !== "object") return [];
    const mode = schema.node(branch.dict?.mode);
    if (mode?.type !== "const" || typeof mode.value !== "string") return [];
    return [{ mode: mode.value, fields: schema.retryFields(branch) }];
  });
  const efforts = schema.at([...profilePath, "models", "0", "reasoningEfforts"]);
  const dictBranch = (efforts?.list ?? []).map((branch) => schema.node(branch)).find((branch) => branch?.type === "dict");
  return {
    ns: String(descriptor.ns),
    version: versionOf(descriptor),
    protocols: schema.constants(schema.at([...profilePath, "api"])).filter((value): value is string => typeof value === "string"),
    reasoningLevels: schema.constants(dictBranch ? schema.node(dictBranch.sKey) : undefined).filter((value): value is string => typeof value === "string"),
    retryModes,
  };
}

async function describeCredentials(ctx: Context, refs: readonly string[]): Promise<{ states: Record<string, CredentialState>; error?: string }> {
  const states: Record<string, CredentialState> = {};
  try {
    await Promise.all(
      refs.map(async (ref) => {
        const info = await ctx.credentials.describe(credentialRef(ref));
        states[ref] = {
          configured: info.configured,
          writable: info.writable,
          ...(info.source ? { source: info.source } : {}),
          ...(info.masked ? { masked: info.masked } : {}),
        };
      }),
    );
    return { states };
  } catch (error) {
    return { states, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function modelsSnapshot(ctx: Context): Promise<ModelsSnapshot> {
  const registered = await ctx.llm.listProviders();
  const directory = await ctx.llm.listConfigurableProviders();
  const descriptors = describeAll(ctx);
  const active = new Set(registered.map((provider) => provider.id));
  const declaredIds = new Set(directory.map((entry) => entry.provider));

  const rows: ProviderRowState[] = directory.map((entry) => {
    const descriptor = descriptors.get(entry.settingsNs);
    const path = [...entry.settingsPath];
    const configured = descriptor !== undefined && (path.length === 0 || getPath(descriptor.value, path) !== undefined);
    const removable = descriptor !== undefined && path.length > 0 && hasPath(descriptor.user, path) && !hasPath(descriptor.base, path);
    const profileValue = descriptor === undefined ? undefined : getPath(descriptor.value, path);
    const apiKeyEnv = (profileValue as { apiKeyEnv?: unknown } | undefined)?.apiKeyEnv;
    return {
      provider: entry.provider,
      displayName: entry.displayName,
      settingsNs: entry.settingsNs,
      settingsPath: path,
      active: active.has(entry.provider),
      ...(entry.declared !== undefined ? { declared: entry.declared } : {}),
      ...(entry.defaultBaseURL !== undefined ? { defaultBaseURL: entry.defaultBaseURL } : {}),
      ...(entry.baseURLEnv !== undefined ? { baseURLEnv: [...entry.baseURLEnv] } : {}),
      ...(entry.nativeAuth !== undefined ? { nativeAuth: { env: [...entry.nativeAuth.env], oauth: entry.nativeAuth.oauth } } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
      configured,
      removable,
      ...(entry.provider !== ACCOUNT && typeof apiKeyEnv === "string" && apiKeyEnv !== "" ? { apiKeyEnv } : {}),
      profile: {
        ...(profileValue !== undefined ? { value: profileValue as Json } : {}),
        ...(descriptor && getPath(descriptor.user, path) !== undefined ? { user: getPath(descriptor.user, path) as Json } : {}),
        ...(descriptor && getPath(descriptor.base, path) !== undefined ? { base: getPath(descriptor.base, path) as Json } : {}),
      },
    };
  });
  for (const provider of registered) {
    if (declaredIds.has(provider.id)) continue;
    rows.push({ provider: provider.id, displayName: provider.name, settingsNs: "", settingsPath: [], active: true, configured: true, removable: false, profile: {} });
  }
  rows.sort((left, right) => rank(left.provider) - rank(right.provider));

  if (rows.some((row) => row.provider === ACCOUNT)) {
    const routes = await listRoutes(ctx, { resolve: false }).catch(() => []);
    const available = routes.some((route) => route.model.id.startsWith(`${ACCOUNT}/`));
    for (const row of rows) if (row.provider === ACCOUNT) row.accountAvailable = available;
  }

  const refs = [
    ...new Set(
      rows
        .filter((row) => row.provider !== ACCOUNT && row.settingsNs !== "")
        .flatMap((row) => (row.apiKeyEnv === undefined ? [deriveKeyRef(row.provider), ...(row.nativeAuth?.env ?? [])] : [row.apiKeyEnv])),
    ),
  ];
  const { states, error: credentialError } = await describeCredentials(ctx, refs);
  for (const row of rows) {
    if (row.provider === ACCOUNT || row.settingsNs === "") continue;
    if (row.apiKeyEnv !== undefined && states[row.apiKeyEnv]) row.credential = states[row.apiKeyEnv];
    if (row.apiKeyEnv === undefined && states[deriveKeyRef(row.provider)]) row.derivedCredential = states[deriveKeyRef(row.provider)];
    if (credentialError === undefined)
      row.credentialChecks = Object.fromEntries(
        (row.apiKeyEnv === undefined ? (row.nativeAuth?.env ?? []) : [row.apiKeyEnv]).flatMap((ref) => (states[ref] ? [[ref, states[ref]!]] : [])),
      );
  }

  const namespaces: Record<string, NamespaceState> = {};
  for (const row of rows) {
    if (row.settingsNs === "" || namespaces[row.settingsNs]) continue;
    const descriptor = descriptors.get(row.settingsNs);
    if (descriptor === undefined) continue;
    const profilePath = row.settingsPath.length === 0 ? [] : [...row.settingsPath.slice(0, -1), PROBE_ROUTE];
    namespaces[row.settingsNs] = namespaceState(descriptor, profilePath);
  }

  const proxies = await storedProxies(ctx.credentials).catch(() => ({}) as Record<string, string>);
  return {
    writable: ctx.settings.writable,
    ...(credentialError !== undefined ? { credentialError } : {}),
    rows: rows.filter((row) => row.provider !== ACCOUNT || row.accountAvailable === true),
    namespaces,
    ...(Object.keys(proxies).length > 0 ? { proxies: Object.fromEntries(Object.entries(proxies).map(([provider, url]) => [provider, maskProxyUrl(url)])) } : {}),
  };
}

/** The DeepSeek account first, the official DeepSeek route second, then the directory's order. */
function rank(provider: string): number {
  return provider === ACCOUNT ? 0 : provider === "deepseek-official" ? 1 : 2;
}

// --- writes and discovery ---------------------------------------------------------------------

/**
 * Runs a save's steps in order and stops at the first failure, as dsh Web's cards do: settings
 * writes go through dsh's settings service, which validates them and keeps the patch file's
 * comments; keys go to dsh's credential store.
 */
export async function applyModels(ctx: Context, steps: readonly ModelsStep[], versions: Readonly<Record<string, string>>): Promise<ModelsApplyResult> {
  const checked = new Set<string>();
  let completed = 0;
  let failure: ModelsApplyResult["failure"];
  for (const [index, step] of steps.entries()) {
    try {
      switch (step.kind) {
        case "settings": {
          let descriptor = describeAll(ctx).get(step.ns);
          if (descriptor === undefined) throw new Error(`dsh has no settings for "${step.ns}"`);
          if (!checked.has(step.ns)) {
            const expected = versions[step.ns];
            if (expected !== undefined && versionOf(descriptor) !== expected) {
              failure = { step: index, conflict: true, message: "These settings changed after the screen loaded them. Reload and try again." };
              break;
            }
            checked.add(step.ns);
          }
          await ctx.settings.mutate(step.ns, step.ops, descriptor.revision);
          descriptor = undefined;
          break;
        }
        case "credential.set": {
          const key = normalizeApiKey(step.value);
          if (!key.ok) throw new Error(key.reason === "empty" ? "The API key is empty." : "The API key can contain only printable ASCII characters without spaces.");
          await ctx.credentials.set(credentialRef(step.ref), key.value);
          break;
        }
        case "credential.unset":
          await ctx.credentials.unset(credentialRef(step.ref));
          break;
        case "proxy": {
          // Every provider's proxy shares one credential, so the URLs stay out of the patch file.
          const proxies = await storedProxies(ctx.credentials);
          if (step.url === null) delete proxies[step.provider];
          else {
            const url = step.url.trim();
            const problem = proxyUrlProblem(url);
            if (problem) throw new Error(problem);
            proxies[step.provider] = url;
          }
          if (Object.keys(proxies).length === 0) await ctx.credentials.unset(credentialRef(PROXIES_REF));
          else await ctx.credentials.set(credentialRef(PROXIES_REF), JSON.stringify(proxies));
          break;
        }
      }
    } catch (error) {
      failure = {
        step: index,
        conflict: (error as { code?: unknown })?.code === "SETTINGS_CONFLICT",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (failure !== undefined) break;
    completed++;
  }
  return { completed, ...(failure !== undefined ? { failure } : {}), snapshot: await modelsSnapshot(ctx) };
}

/**
 * Asks a provider endpoint, or the adapter for a route it knows, which models it serves. A stored
 * key is resolved here, so it never reaches the screen.
 */
export async function discoverModels(ctx: Context, settingsNs: string, request: ModelDiscoveryRequest): Promise<DiscoveredModel[]> {
  let apiKey = request.apiKey?.trim() || undefined;
  if (apiKey === undefined && request.apiKeyRef) apiKey = (await ctx.credentials.resolve(credentialRef(request.apiKeyRef)))?.value;
  const models = await ctx.llm.discoverModels(
    settingsNs,
    {
      ...(request.provider ? { provider: request.provider } : {}),
      ...(request.baseURL ? { baseURL: request.baseURL } : {}),
      ...(request.api ? { api: request.api } : {}),
      ...(apiKey ? { apiKey } : {}),
    },
    AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  );
  return models.map((model) => ({
    id: model.id,
    ...(model.name !== undefined ? { name: model.name } : {}),
    ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
    ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
    ...(model.inputModalities !== undefined ? { inputModalities: [...model.inputModalities] } : {}),
  }));
}
