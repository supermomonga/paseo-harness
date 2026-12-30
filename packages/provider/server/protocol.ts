/**
 * The contract between the paseo-harness Provider Plugin (host) and the paseo-harness dsh Bundle
 * (harness). The host launches one dsh process per Paseo session, or one short-lived process for a
 * catalog request, and the two sides exchange newline-delimited JSON over the process's stdio.
 *
 * Paseo's own provider messages travel unchanged: the host forwards each `ProviderInput` that
 * belongs to the process, and forwards each `ProviderEvent` the harness emits. The extra messages
 * carry what Paseo's provider protocol does not: the session's Paseo context, child-agent requests
 * from the harness's replacement tools, and completion notices for those children.
 */
import type { ProviderEvent, ProviderInput } from "@getpaseo/plugin/server/provider";
import type { AgentMemoryState } from "../shared/memory-rules.js";
import type { ProfileChoice } from "../shared/profile-rules.js";

export type { ProviderEvent, ProviderInput };

export const HARNESS_PROTOCOL_VERSION = 1 as const;

/** The Provider ID, the Paseo plugin ID, and the name of the dsh profile that holds Global (ADR 65) are the same string. */
export const PROVIDER_ID = "paseo-harness";
export const PLUGIN_ID = "paseo-harness";
export const PROFILE_NAME = "paseo-harness";

/** Environment variables the host sets when it launches the Harness Profile. */
export const HARNESS_ENV = {
  /** The protocol version the host speaks. The harness refuses to start without it. */
  protocol: "PASEO_HARNESS_PROTOCOL",
  /** What the process is for: one session, or one catalog request. */
  role: "PASEO_HARNESS_ROLE",
} as const;

export type HarnessRole = "session" | "catalog" | "admin";

/** The DeepSeek API key, by its dsh credential reference (the usage display reads its state). */
export const DEEPSEEK_API_KEY_REF = "DEEPSEEK_API_KEY";

/** What the settings screen and the usage display ask a short-lived `admin` process to do. */
export type AdminAction =
  | { kind: "credentials.describe" }
  | { kind: "deepseek.balance" }
  | { kind: "models.snapshot" }
  | { kind: "models.apply"; steps: ModelsStep[]; versions: Record<string, string> }
  | { kind: "models.discover"; settingsNs: string; request: ModelDiscoveryRequest }
  | { kind: "quota.fetch"; provider: string }
  | { kind: "route.models"; provider: string; apiKey?: string }
  | { kind: "goals.settings" }
  | { kind: "goals.apply"; maxRounds: number | null; version: string }
  | { kind: "plugins.settings" }
  | { kind: "plugins.apply"; ns: string; ops: SettingsOp[]; version: string }
  | ({ kind: "web.apply" } & WebSettingsChanges)
  | { kind: "systemPrompt.apply"; changes: Partial<Record<SystemPromptField, string | boolean | null>>; version: string }
  | { kind: "router.settings" }
  | { kind: "router.apply"; routers: RouterConfig[]; version: string }
  /** The configuration in force of the dsh rows a Harness profile's own layer builds on (ADR 65). */
  | { kind: "profile.rows"; ids: string[] }
  // The dsh plugins of the dsh profile the process runs, through dsh's plugin manager (ADR 66).
  | { kind: "bundles.list"; hidden: string[] }
  | { kind: "bundles.install"; spec: string; approvedBuilds?: string[]; saveExact?: boolean }
  | { kind: "bundles.remove"; name: string }
  | { kind: "bundles.update"; name: string; version: string; spec?: string; approvedBuilds?: string[] }
  | { kind: "bundles.versions"; name: string }
  | { kind: "bundles.approve"; plugin: string; runtime: string; approved: boolean }
  | { kind: "bundles.configure"; row: string; yaml: string; version: string; hidden: string[] };

// --- dsh plugins of a Harness profile (ADR 66) -----------------------------------------------------

/** A plugin version whose supported dsh versions leave out the running one. */
export interface IncompatibleVersion {
  /** The exact package and version, as approvals name it: `name@version`. */
  plugin: string;
  /** The running dsh version. */
  runtime: string;
  /** What the plugin asks for, such as `engines.dsh`: `^0.3.0`. */
  requirements: Record<string, string>;
}

/** One dsh row a plugin adds, whose configuration the settings screen edits as YAML. */
export interface PluginRowState {
  id: string;
  module: string;
  /** The user's own configuration as YAML; empty without one. */
  yaml: string;
  /** The configuration the plugin comes with, as YAML; empty without one. */
  base: string;
  /** A fingerprint of the user's configuration, for refusing writes from a stale screen. */
  version: string;
  /** Why the row does not run. */
  problem?: string;
}

export interface BundleState {
  name: string;
  title: string;
  description?: string;
  version?: string;
  /** What it was installed from: a version, a Git address, or a path. */
  source?: string;
  /** Whether dsh ships or publishes it itself. */
  official: boolean;
  enabled: boolean;
  /** How a newer version is found; absent when it cannot be updated. */
  update?: "registry" | "git";
  /** Why dsh does not load it. */
  problem?: string;
  incompatible?: IncompatibleVersion[];
  /** Whether this version runs only because the user approved it for the running dsh. */
  approved: boolean;
  rows: PluginRowState[];
}

export interface BundlesState {
  runtime: string;
  bundles: BundleState[];
  /** dsh's own optional plugins that are off, for the ones the screen offers. */
  available: Array<{ name: string; title: string; description?: string }>;
}

/** What one plugin change came to. A refusal the user can answer names what it needs. */
export interface BundleChange {
  ok: boolean;
  /** The package it concerned, once known. */
  name?: string;
  version?: string;
  message?: string;
  /** Packages whose install scripts wait for approval. */
  pendingBuilds?: string[];
  incompatible?: IncompatibleVersion[];
  /** Set when the plugin was installed but did not start. */
  installed?: boolean;
}

export interface BundleVersions {
  installed?: string;
  /** Newer versions, newest first. */
  versions: Array<{ version: string; prerelease: boolean; latest: boolean; incompatible?: IncompatibleVersion }>;
  problem?: string;
}

// --- Model Routers (ADR 35) ---------------------------------------------------------------------

// The Routers themselves and their rules live in shared/router-rules.ts, which the plugin's screens also use.
export { ROUTER_DEFAULT_THINKING, ROUTER_PROVIDER } from "../shared/router-rules.js";
export type { RouteBlock, RouterConfig, RouterReturn, RouterRoute } from "../shared/router-rules.js";
import type { RouteBlock, RouterConfig } from "../shared/router-rules.js";

/** What the Provider Plugin shares with every session: blocks learned by any agent, and the latest usage readings. */
export interface RouterSharedState {
  blocks: RouteBlock[];
  readings: QuotaReading[];
}

/** A Route as the Model Router tab offers it. */
export interface RouterRouteChoice {
  provider: string;
  model: string;
  /** As Paseo's model picker shows it, such as "DeepSeek V4.1 Flash (OpenCode Go)". */
  label: string;
  providerName: string;
  /** The reasoning levels the model takes, without the model's default. */
  efforts: Array<{ id: string; label: string }>;
  contextWindow?: number;
  images: boolean;
}

/** The Model Router tab's state: the saved Routers and the Routes they may use. */
export interface RouterSettingsState {
  /** Whether dsh loads the Bundle's Model Routers. */
  available: boolean;
  /** A fingerprint of the stored settings, for refusing writes from a stale screen. */
  version: string;
  routers: RouterConfig[];
  routes: RouterRouteChoice[];
}

/** One Route of the Router an agent uses, as its pill shows it. */
export interface AgentRouterRoute {
  provider: string;
  model: string;
  label: string;
  enabled: boolean;
  /** `blocked` until `until`; `unusable` when dsh has no such Route, or it has no key. */
  status: "ready" | "blocked" | "unusable" | "off";
  until?: number;
  reason?: string;
}

/** The Model Router an agent uses, as the plugin's pill shows it. */
export interface AgentRouterState {
  id: string;
  name: string;
  /** The Route that served the agent last. */
  serving?: { provider: string; model: string; label: string };
  /** Set while every Route is unavailable and the agent waits for the first to recover (epoch ms). */
  waitingUntil?: number;
  routes: AgentRouterRoute[];
}

/** A JSON value, as dsh's settings carry them. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** dsh's description of one credential reference; never the value. */
export interface CredentialState {
  configured: boolean;
  writable: boolean;
  source?: string;
  /** A masked preview of a stored value. */
  masked?: string;
}

/** One provider route dsh can configure, joined with its settings and credentials (dsh Web's Models rows). */
export interface ProviderRowState {
  provider: string;
  displayName: string;
  /** The settings namespace that configures it, or "" for a live route nothing configures. */
  settingsNs: string;
  /** The path from the namespace root to the provider's profile; empty when the whole section is the profile. */
  settingsPath: string[];
  /** Whether the route is registered and can serve requests. */
  active: boolean;
  /** For pi-ai: whether the route exists only because configuration declared it (a custom API). */
  declared?: boolean;
  defaultBaseURL?: string;
  baseURLEnv?: string[];
  nativeAuth?: { env: string[]; oauth: boolean };
  /** A configuration diagnostic. */
  error?: string;
  /** Whether any layer configures the provider. */
  configured: boolean;
  /** Whether the user layer alone carries the profile, so deleting it restores the base. */
  removable: boolean;
  /** The credential reference the resolved profile names. */
  apiKeyEnv?: string;
  credential?: CredentialState;
  /** The derived `<ROUTE>_API_KEY`, described while the profile names no reference. */
  derivedCredential?: CredentialState;
  /** Named or native references, absent when reading them failed. */
  credentialChecks?: Record<string, CredentialState>;
  /** For the DeepSeek account route: whether it lists models. */
  accountAvailable?: boolean;
  /** The provider's profile in the resolved value, the user layer, and the composition base (secrets redacted). */
  profile: { value?: Json; user?: Json; base?: Json };
}

/** One numeric, code-list, or nested field of a retry-policy mode, read from the namespace schema. */
export interface RetryFieldSpec {
  key: string;
  kind: "number" | "codes" | "group";
  min?: number;
  max?: number;
  integer?: boolean;
  default?: Json;
  /** The codes the schema lists, for a code list. */
  choices?: string[];
  /** Whether a code list also takes codes outside {@link choices}. */
  custom?: boolean;
  /** The fields of a nested object. */
  fields?: RetryFieldSpec[];
}

export interface NamespaceState {
  ns: string;
  /** A fingerprint of the stored user section; a write that sends a stale one is refused. */
  version: string;
  /** The wire protocols a declared route may name. */
  protocols: string[];
  /** The reasoning levels a declared route's models may declare, in escalation order. */
  reasoningLevels: string[];
  /** The retry-policy modes and their fields. */
  retryModes: Array<{ mode: string; fields: RetryFieldSpec[] }>;
}

export interface ModelsSnapshot {
  /** Whether the profile accepts writes. */
  writable: boolean;
  /** Why credential states could not be read; rows stay usable. */
  credentialError?: string;
  rows: ProviderRowState[];
  namespaces: Record<string, NamespaceState>;
  /** Each provider's proxy, with any password hidden (ADR 26). */
  proxies?: Record<string, string>;
}

export type SettingsOp = { op: "set"; path: string[]; value: Json } | { op: "unset"; path: string[] };

/** One step of a Models save, run in order. */
export type ModelsStep =
  | { kind: "settings"; ns: string; ops: SettingsOp[] }
  | { kind: "credential.set"; ref: string; value: string }
  | { kind: "credential.unset"; ref: string }
  /** Routes a provider's requests through an HTTP or HTTPS proxy, or directly again when `url` is null (ADR 26). */
  | { kind: "proxy"; provider: string; url: string | null };

export interface ModelsApplyResult {
  /** How many steps completed. */
  completed: number;
  failure?: { step: number; conflict: boolean; message: string };
  snapshot: ModelsSnapshot;
}

export interface ModelDiscoveryRequest {
  /** The route being edited, when it exists. */
  provider?: string;
  baseURL?: string;
  api?: string;
  /** A key typed into the form, used for this request only. */
  apiKey?: string;
  /** A stored credential reference to use when no key is typed. */
  apiKeyRef?: string;
}

/** One usage limit of a subscription plan, as the provider reports it. */
export interface QuotaWindowState {
  id: string;
  label: string;
  /** A few characters for tight spaces, such as "5h". */
  shortLabel: string;
  usedPct: number;
  /** The provider refuses requests until the window resets. */
  limited: boolean;
  resetsAt?: string;
  durationSeconds?: number;
  /** Whether short summaries show it; false for detail such as one model's limit. Default: yes, except a monthly window. */
  summary?: boolean;
}

/** A reading of a provider's subscription usage, taken by dsh with the key it stores. */
export interface QuotaReading {
  provider: string;
  /** When the reading was taken (ISO 8601). */
  observedAt: string;
  result:
    | {
        status: "available";
        windows: QuotaWindowState[];
        /** The subscription plan, such as "GOAT". */
        planLabel?: string;
        /** Remaining prepaid amounts, such as credits in US dollars. */
        balances?: Array<{ id: string; label: string; remaining: number; unit: "usd" | "credits" }>;
      }
    /** The provider has no key, or no profile. */
    | { status: "not-configured" }
    /** The provider refused the key. */
    | { status: "rejected"; httpStatus: number; message: string }
    | { status: "error"; message: string };
}

export interface DiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  inputModalities?: string[];
}

export interface CredentialSummary {
  configured: boolean;
  writable: boolean;
  /** Where dsh found the value, such as the credentials file. */
  source?: string;
  masked?: string;
}

/** One model of a bundled route's catalog, as the Models tab's model picker offers it (ADR 20, ADR 27). */
export interface RouteModelState {
  id: string;
  name: string;
  /** Whether the model supports zero data retention. */
  zdr: boolean;
  /** Whether the plan includes the model; Paseo lists only those. */
  included: boolean;
  /** The lowest plan that includes the model, by name, when the plan does not. */
  needsPlan?: string;
}

/** Command Code's visible models with the key's plan. */
/** A bundled route's visible models, with the key's plan where the provider has plans that gate models. */
export interface RouteModels {
  /** The plan in force; null when the organization has none; absent when it could not be read or does not gate models. */
  plan?: { id: string; label: string } | null;
  /** Whether the model catalog could be read. */
  catalog: boolean;
  models: RouteModelState[];
}

/** dsh's default round limit for new goals, from the `goal` plugin's settings. */
export interface GoalSettingsState {
  /** Whether dsh describes the goal plugin's settings. */
  available: boolean;
  /** The limit new goals get. */
  value: number;
  /** The limit without the user's setting. */
  base: number;
  /** The user's setting, when there is one. */
  custom?: number;
  /** A fingerprint of the stored settings, for refusing writes from a stale screen. */
  version: string;
}

/** One dsh plugin namespace as the Built-in tools tab shows it: only the fields it edits. */
export interface PluginNamespaceState {
  /** A fingerprint of the stored settings, for refusing writes from a stale screen. */
  version: string;
  /** The values in force. */
  value: Record<string, Json>;
  /** The values without the user's settings. */
  base: Record<string, Json>;
  /** The user's settings. */
  user: Record<string, Json>;
}

/** Whether a Web provider could serve now, in conversations on each kind of model. */
export interface WebReadiness {
  /** On the official DeepSeek and DeepSeek account routes. */
  deepseekModels?: boolean;
  /** On any other route. */
  otherModels?: boolean;
}

/** One row of the search order or the fetch order (ADR 32). */
export interface WebOrderEntry {
  id: string;
  enabled: boolean;
}

/** A row of an order as the Built-in tools tab shows it. */
export interface WebOrderRowState extends WebOrderEntry {
  /** False when no Web provider with this id is registered, for example one whose dsh plugin is off. */
  registered: boolean;
  title: string;
  /** What the Web provider suits and costs, in English. */
  description?: string;
  /** Whether it could serve now; absent when it cannot be asked. */
  ready?: WebReadiness;
  /** For the Bundle's own Web providers (ADR 33): the vendor whose API key it uses. */
  vendor?: string;
  /** Whether it runs only with the vendor's API key. */
  needsKey?: boolean;
}

/** The time limits of web search and fetch, in milliseconds (ADR 32). */
export type WebTimeoutField = "searchTimeoutMs" | "searchTotalTimeoutMs" | "fetchTimeoutMs" | "fetchTotalTimeoutMs";

/** A vendor's API key, which serves its keyed search and fetch alike (ADR 33). */
export interface WebVendorKeyState {
  /** The vendor, as `WebOrderRowState.vendor` names it. */
  id: string;
  name: string;
  /** The dsh credential reference the key is stored under. */
  ref: string;
  /** Where to get a key. */
  keyUrl: string;
  /** Absent when dsh's credential store could not be asked. */
  credential?: CredentialState;
}

/** The Bundle's web service settings (ADR 32): both orders, the time limits, and the vendors' keys. */
export interface WebSettingsState {
  /** A fingerprint of the stored settings, for refusing writes from a stale screen. */
  version: string;
  search: WebOrderRowState[];
  fetch: WebOrderRowState[];
  /** The orders with nothing saved, which "Restore default order" brings back. */
  defaults: { search: WebOrderEntry[]; fetch: WebOrderEntry[] };
  timeouts: {
    value: Record<WebTimeoutField, number>;
    base: Record<WebTimeoutField, number>;
    user: Partial<Record<WebTimeoutField, number>>;
    /** The bounds the service accepts. */
    limits: { min: number; maxPerProvider: number; maxTotal: number };
  };
  keys: WebVendorKeyState[];
  /** Why the keys' states could not be read. */
  credentialError?: string;
}

/**
 * A save of the Web search and fetch dialog. An order or a time limit set to null returns to the
 * default; a key set to null is removed from dsh's credential store.
 */
export interface WebSettingsChanges {
  search?: WebOrderEntry[] | null;
  fetch?: WebOrderEntry[] | null;
  timeouts?: Partial<Record<WebTimeoutField, number | null>>;
  keys?: Array<{ ref: string; value: string | null }>;
  version: string;
}

/** The fields of dsh's `system-prompt` plugin the Harness profiles tab edits (ADR 25). */
export type SystemPromptField = "personaPrefix" | "personaSuffix" | "includeHarnessIdentity" | "includeRuntimeContext";

export interface SystemPromptValues {
  /** Text before dsh's own guidance, a template with `{{model}}` and `{{provider}}`. */
  personaPrefix: string;
  /** Text after dsh's own guidance, a template like the prefix. */
  personaSuffix: string;
  /** Whether the prompt opens with "You are an AI agent powered by DeepSeek Harness." */
  includeHarnessIdentity: boolean;
  /** Whether optional runtime-context snapshots join the model's history. */
  includeRuntimeContext: boolean;
}

export interface SystemPromptSettingsState {
  /** Whether dsh loads its system prompt plugin. */
  available: boolean;
  /** The values in force. */
  value: SystemPromptValues;
  /** The values without the user's settings: dsh's defaults with the Bundle's persona prefix. */
  base: SystemPromptValues;
  /** The fields whose value differs from the base. */
  custom: SystemPromptField[];
  version: string;
  /** The variables a template may reference. */
  variables: string[];
}

/** The dsh plugin settings the Built-in tools tab edits (ADR 23). */
export interface PluginSettingsState {
  /** By namespace; a namespace dsh does not load is absent. */
  namespaces: Record<string, PluginNamespaceState>;
  /** The Bundle's web service; absent when dsh does not load it. */
  web?: WebSettingsState;
  goal: GoalSettingsState;
  systemPrompt: SystemPromptSettingsState;
}

export interface AdminResults {
  "plugins.settings": PluginSettingsState;
  "plugins.apply": PluginSettingsState;
  "web.apply": PluginSettingsState;
  "systemPrompt.apply": PluginSettingsState;
  "goals.settings": GoalSettingsState;
  "goals.apply": GoalSettingsState;
  "quota.fetch": QuotaReading;
  "route.models": RouteModels;
  "models.snapshot": ModelsSnapshot;
  "models.apply": ModelsApplyResult;
  "models.discover": { models: DiscoveredModel[] };
  "router.settings": RouterSettingsState;
  "router.apply": RouterSettingsState;
  "profile.rows": Record<string, Record<string, Json>>;
  "bundles.list": BundlesState;
  "bundles.install": BundleChange;
  "bundles.remove": BundleChange;
  "bundles.update": BundleChange;
  "bundles.versions": BundleVersions;
  "bundles.approve": BundleChange;
  "bundles.configure": BundlesState;
  "credentials.describe": { deepseek: CredentialSummary; sakura: CredentialSummary; routerplusPass: CredentialSummary };
  "deepseek.balance": {
    available: boolean;
    balances: Array<{ currency: string; total: number; granted: number; toppedUp: number }>;
  };
}

/** Labels the host puts on child agents created through the harness's `subagent` tool. */
export const CHILD_LABELS = {
  /** The Paseo agent ID of the parent that created the child with `subagent`. */
  parent: "paseo-harness.parent",
  /** The child's subagent depth: 1 for a child of a top-level agent. */
  depth: "paseo-harness.depth",
  /** The name the parent uses for the child in `send_message` and `interrupt_agent`. */
  name: "paseo-harness.name",
} as const;

/** The name a child uses for the agent that created it, as in dsh. */
export const PARENT_AGENT_NAME = "lead";

/** Limits on children created with `subagent`, the same defaults as dsh's built-in subagents. */
export interface ChildLimits {
  /** How deep `subagent` children may nest. 1 means children cannot create children. */
  maxDepth: number;
  /** How many `subagent` children of one parent may run at the same time. */
  maxActiveChildren: number;
}

export const DEFAULT_CHILD_LIMITS: ChildLimits = { maxDepth: 1, maxActiveChildren: 8 };

/** What the host knows about the Paseo agent behind a session, sent with `session.open` and `catalog`. */
export interface HarnessSessionContext {
  /** The provider capabilities the host negotiated with Paseo for this connection. */
  capabilities: readonly string[];
  /** The Paseo agent that owns the session, when Paseo reported one. */
  agentId?: string;
  /** The agent's own subagent depth: 0 for an agent not created by `subagent`. */
  depth: number;
  /** The agent's name when its parent created it with `subagent`. */
  childName?: string;
  limits: ChildLimits;
  /** The Harness profile the process runs (ADR 65); absent in catalog and settings processes. */
  profile?: SessionProfile;
}

/** The Harness profile of a session, and the ones its `subagent` tool may choose. */
export interface SessionProfile {
  id: string;
  name: string;
  /**
   * Whether the agent's options name a profile. Paseo also opens sessions for drafts, whose profile
   * the project decides later; reporting one for them would show it as chosen.
   */
  chosen: boolean;
  /** Set when the agent was created with a profile that was deleted since, so it runs in `default`. */
  deleted?: string;
  /** Every profile when the session opened, or none while `default` is the only one. */
  choices: ProfileChoice[];
}

/** A child agent as the harness's subagent tools report it. */
export interface ChildSummary {
  id: string;
  /** The name the parent uses for the child. */
  name: string;
  label: string;
  status: "running" | "idle" | "error" | "closed";
  /** The Paseo agent that created it with `subagent`. */
  parentId?: string;
  depth: number;
}

export interface ChildCreateParams {
  /** The child's name, unique among the parent's children. */
  name: string;
  /** A short label for the child, from the tool's `description`. */
  description: string;
  prompt: string;
  /** Absolute working directory. The parent's when absent. */
  cwd?: string;
  /** The paseo-harness model ID (a Route) for the child. The parent's when absent. */
  model?: string;
  /** The paseo-harness thinking option for the child. The parent's when absent. */
  thinkingOption?: string;
  /** The paseo-harness mode for the child. The parent's when absent. */
  mode?: string;
  /** The ID of the child's Harness profile. The parent's when absent. */
  profile?: string;
  /** dsh's subagent limits in the parent's session; the host's defaults when absent (ADR 23). */
  limits?: ChildLimits;
}

/** Requests from the harness to the host, answered with `rpc.result`. */
export interface HarnessRpcMethods {
  "child.create": { params: ChildCreateParams; result: ChildSummary };
  "child.send": { params: { childId: string; message: string }; result: { delivered: true } };
  "child.interrupt": { params: { childId: string }; result: { accepted: true } };
  "child.list": {
    params: { scope: "children" | "descendants" };
    result: { children: ChildSummary[] };
  };
  /** A `subagent` child sends a message to the agent that created it. */
  "parent.send": { params: { message: string }; result: { delivered: true } };
}

export type HarnessRpcMethod = keyof HarnessRpcMethods;

export type HarnessRpcCall = {
  [M in HarnessRpcMethod]: { method: M; params: HarnessRpcMethods[M]["params"] };
}[HarnessRpcMethod];

export type HarnessRpcResult =
  | { ok: true; value: unknown }
  | { ok: false; error: { message: string; code?: string } };

/** A child created with `subagent` reached a point the parent should hear about. */
export interface ChildSettledNotice {
  childId: string;
  name: string;
  label: string;
  outcome: "finished" | "failed" | "canceled" | "needs_permission";
  /** The child's last assistant message, when it has one. */
  message?: string;
  error?: string;
}

/** The session's goal, as dsh reports it (dsh-goal's GoalView). */
export interface GoalState {
  id: string;
  revision: number;
  objective: string;
  phase: "active" | "paused" | "blocked" | "complete";
  /** Whether dsh keeps driving goal rounds on its own. It is always off after the agent reopens. */
  activation: "armed" | "disarmed";
  blockedReason?: { code: string; message: string };
  roundsStarted: number;
  maxGoalRounds: number;
  createdAt: number;
  updatedAt: number;
}

/** A dsh background job of the session (dsh-jobs' JobView). */
export interface JobSummary {
  id: string;
  kind: string;
  /** The command, for shell jobs. */
  label: string;
  /** A human-readable heading when the producer supplies one; the UI falls back to `label`. */
  description?: string;
  status: "running" | "stopping" | "completed" | "killed" | "failed";
  progress?: string;
  /** How it ended, such as `exit code: 1`. */
  detail?: string;
  startedAt: number;
  finishedAt?: number;
  outputBytes: number;
}

/** What the harness reports about its session for the plugin's own UI. Each field replaces the last. */
export interface HarnessState {
  goal: GoalState | null;
  jobs: JobSummary[];
  /** The Model Router the agent uses, or null when it uses a Route directly (ADR 35). */
  router: AgentRouterState | null;
  /** The project's auto memory state: its key and the background extraction status. */
  memory?: AgentMemoryState;
}

export interface JobOutputChunk {
  text: string;
  channel?: "stdout" | "stderr" | "log";
  /** Output was dropped before this chunk. */
  gapBefore?: boolean;
}

/** One row of the trajectory: the session's events as dsh's web app shows them. */
export interface TrajectoryRow {
  /** The seq of the event that starts the row; also its key for details. */
  seq: number;
  kind: "system" | "user" | "context" | "message" | "tool" | "compacted";
  turn?: number;
  step?: number;
  /** A one-line label, such as the tool name or the context source. */
  label: string;
  preview: string;
  /** Epoch ms when the row started, and its duration when it has one. */
  start: number;
  durationMs?: number;
  status?: "running" | "completed" | "failed" | "interrupted";
  /** Model rows: tokens and time to first token. */
  usage?: { input: number; output: number; cached: number };
  ttftMs?: number;
}

export interface TrajectorySummary {
  turns: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  modelMs: number;
  toolMs: number;
  /** Output tokens per second over the time the model spent generating. */
  tokensPerSecond?: number;
}

export interface TrajectoryDetail {
  seq: number;
  title: string;
  /** Readable content: message text, tool arguments and result, or the system prompt. */
  sections: Array<{ label: string; text: string }>;
  /** The raw session events behind the row, as JSON text. */
  raw: string;
}

/** Requests from the host to the harness, answered with `query.result`. */
export interface HarnessQueries {
  "goal.action": {
    params: { action: "pause" | "resume" | "clear" | "complete" } | { action: "edit"; objective: string } | { action: "create"; objective: string };
    result: { goal: GoalState | null };
  };
  "jobs.output": {
    params: { jobId: string; from?: number };
    result: { job: JobSummary; chunks: JobOutputChunk[]; next: number; lossy: boolean };
  };
  "jobs.kill": { params: { jobId: string }; result: { outcome: "requested" | "already-finished" } };
  "trajectory.list": { params: Record<string, never>; result: { rows: TrajectoryRow[]; summary: TrajectorySummary } };
  "trajectory.detail": { params: { seq: number }; result: TrajectoryDetail };
}

export type HarnessQueryMethod = keyof HarnessQueries;

export type HarnessQueryCall = {
  [M in HarnessQueryMethod]: { method: M; params: HarnessQueries[M]["params"] };
}[HarnessQueryMethod];

/** Messages the host writes to the harness's stdin. */
export type HostMessage =
  | { type: "input"; input: ProviderInput; context?: HarnessSessionContext }
  | { type: "admin"; id: string; action: AdminAction }
  | { type: "query"; id: string; query: HarnessQueryCall }
  | { type: "rpc.result"; id: string; result: HarnessRpcResult }
  | { type: "child.settled"; notice: ChildSettledNotice }
  /** Blocks and usage readings every agent shares, resent whole on each change (ADR 35). */
  | { type: "router.state"; state: RouterSharedState }
  /** The saved Model Routers, after the Model Router tab changed them; they apply from the next request. */
  | { type: "router.config"; routers: RouterConfig[] };

/** Messages the harness writes to its stdout. */
export type HarnessMessage =
  | { type: "ready"; protocol: number; bundleVersion: string; dshVersion?: string }
  | { type: "event"; event: ProviderEvent }
  | { type: "rpc"; id: string; call: HarnessRpcCall }
  | { type: "admin.result"; id: string; result: HarnessRpcResult }
  | { type: "query.result"; id: string; result: HarnessRpcResult }
  | { type: "state"; state: Partial<HarnessState> }
  /** The model provider the session's current model or active Model Router Route uses (ADR 52). */
  | { type: "usage.target"; provider: string | null }
  /** A session read a provider's subscription usage after a response from it. */
  | { type: "quota"; reading: QuotaReading }
  /** A Router learned that a Route or provider cannot serve until a time; the host shares it with every session. */
  | { type: "router.block"; block: RouteBlock }
  | { type: "log"; level: "debug" | "info" | "warn" | "error"; message: string };

export function encodeMessage(message: HostMessage | HarnessMessage): string {
  return `${JSON.stringify(message)}\n`;
}

/**
 * Splits a byte stream into JSON messages, one per line. Calls `onMessage` for each complete
 * line that parses as a JSON object, and `onInvalid` for any other line.
 */
export function createLineDecoder<Message>(handlers: {
  onMessage(message: Message): void;
  onInvalid?(line: string, error: unknown): void;
}): { push(chunk: string | Uint8Array): void; end(): void } {
  const decoder = new TextDecoder();
  let buffer = "";
  const flushLine = (line: string) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      handlers.onInvalid?.(trimmed, error);
      return;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      handlers.onInvalid?.(trimmed, new Error("message is not a JSON object"));
      return;
    }
    handlers.onMessage(parsed as Message);
  };
  return {
    push(chunk) {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        flushLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    },
    end() {
      buffer += decoder.decode();
      if (buffer !== "") flushLine(buffer);
      buffer = "";
    },
  };
}
