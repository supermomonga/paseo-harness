import { defineRpc, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";

/** A JSON value from dsh's settings, passed through as is. */
const JsonSchema = z.any();

export const CredentialStateSchema = z.object({
  configured: z.boolean(),
  writable: z.boolean(),
  source: z.string().optional(),
  masked: z.string().optional(),
});

export const ProviderRowSchema = z.object({
  provider: z.string(),
  displayName: z.string(),
  settingsNs: z.string(),
  settingsPath: z.array(z.string()),
  active: z.boolean(),
  declared: z.boolean().optional(),
  defaultBaseURL: z.string().optional(),
  baseURLEnv: z.array(z.string()).optional(),
  nativeAuth: z.object({ env: z.array(z.string()), oauth: z.boolean() }).optional(),
  error: z.string().optional(),
  configured: z.boolean(),
  removable: z.boolean(),
  apiKeyEnv: z.string().optional(),
  credential: CredentialStateSchema.optional(),
  derivedCredential: CredentialStateSchema.optional(),
  credentialChecks: z.record(z.string(), CredentialStateSchema).optional(),
  accountAvailable: z.boolean().optional(),
  profile: z.object({ value: JsonSchema.optional(), user: JsonSchema.optional(), base: JsonSchema.optional() }),
});

export type RetryFieldSpec = {
  key: string;
  kind: "number" | "codes" | "group";
  min?: number | undefined;
  max?: number | undefined;
  integer?: boolean | undefined;
  default?: unknown;
  choices?: string[] | undefined;
  custom?: boolean | undefined;
  fields?: RetryFieldSpec[] | undefined;
};

const RetryFieldSchema: z.ZodType<RetryFieldSpec> = z.lazy(() =>
  z.object({
    key: z.string(),
    kind: z.enum(["number", "codes", "group"]),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().optional(),
    default: JsonSchema.optional(),
    choices: z.array(z.string()).optional(),
    custom: z.boolean().optional(),
    fields: z.array(RetryFieldSchema).optional(),
  }),
);

export const NamespaceStateSchema = z.object({
  ns: z.string(),
  version: z.string(),
  protocols: z.array(z.string()),
  reasoningLevels: z.array(z.string()),
  retryModes: z.array(z.object({ mode: z.string(), fields: z.array(RetryFieldSchema) })),
});

export const ModelsSnapshotSchema = z.object({
  writable: z.boolean(),
  credentialError: z.string().optional(),
  rows: z.array(ProviderRowSchema),
  namespaces: z.record(z.string(), NamespaceStateSchema),
  /** Each provider's proxy, with any password hidden (ADR 26). */
  proxies: z.record(z.string(), z.string()).optional(),
});

export type CredentialState = z.infer<typeof CredentialStateSchema>;
export type ProviderRow = z.infer<typeof ProviderRowSchema>;
export type NamespaceState = z.infer<typeof NamespaceStateSchema>;
export type ModelsSnapshot = z.infer<typeof ModelsSnapshotSchema>;

/** The Models tab's view: dsh's providers, or why dsh could not be asked. */
export const ModelsViewSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), snapshot: ModelsSnapshotSchema, patchFile: z.string() }),
  z.object({ status: z.literal("unavailable"), message: z.string() }),
]);

export type ModelsView = z.infer<typeof ModelsViewSchema>;

export const modelsViewRpc = defineRpc({
  name: "models.view",
  permissions: "daemon.read",
  input: z.object({}),
  output: ModelsViewSchema,
});

const SettingsOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set"), path: z.array(z.string()), value: JsonSchema }),
  z.object({ op: z.literal("unset"), path: z.array(z.string()) }),
]);

export const ModelsStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("settings"), ns: z.string().min(1), ops: z.array(SettingsOpSchema).min(1) }),
  z.object({ kind: z.literal("credential.set"), ref: z.string().min(1).max(128), value: z.string().min(1).max(4096) }),
  z.object({ kind: z.literal("credential.unset"), ref: z.string().min(1).max(128) }),
  z.object({ kind: z.literal("proxy"), provider: z.string().min(1).max(128), url: z.string().min(1).max(2048).nullable() }),
]);

export type ModelsStep = z.infer<typeof ModelsStepSchema>;
export type SettingsOp = z.infer<typeof SettingsOpSchema>;

/** Runs a save's steps in order in dsh and answers with the providers as they now stand. */
export const modelsApplyRpc = defineRpc({
  name: "models.apply",
  permissions: "daemon.manage",
  input: z.object({ steps: z.array(ModelsStepSchema).min(1).max(64), versions: z.record(z.string(), z.string()) }),
  output: z.object({
    completed: z.number(),
    failure: z.object({ step: z.number(), conflict: z.boolean(), message: z.string() }).optional(),
    snapshot: ModelsSnapshotSchema,
  }),
});

export const DiscoveredModelSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  contextWindow: z.number().optional(),
  maxTokens: z.number().optional(),
  inputModalities: z.array(z.string()).optional(),
});

export type DiscoveredModel = z.infer<typeof DiscoveredModelSchema>;

/** Asks an endpoint, or the adapter for a route it knows, which models it serves. */
export const modelsDiscoverRpc = defineRpc({
  name: "models.discover",
  permissions: "daemon.manage",
  input: z.object({
    settingsNs: z.string().min(1),
    request: z.object({
      provider: z.string().optional(),
      baseURL: z.string().optional(),
      api: z.string().optional(),
      apiKey: z.string().max(4096).optional(),
      apiKeyRef: z.string().max(128).optional(),
    }),
  }),
  output: z.object({ models: z.array(DiscoveredModelSchema) }),
});

/** A bundled route's visible models, with the key's plan where it gates models, for its model picker (ADR 20, ADR 27). */
export const routeModelsRpc = defineRpc({
  name: "models.route",
  permissions: "daemon.manage",
  input: z.object({ provider: z.string().min(1), apiKey: z.string().max(4096).optional() }),
  output: z.object({
    plan: z.object({ id: z.string(), label: z.string() }).nullable().optional(),
    catalog: z.boolean(),
    models: z.array(z.object({ id: z.string(), name: z.string(), zdr: z.boolean(), included: z.boolean(), needsPlan: z.string().optional() })),
  }),
});

export type RouteModelsView = RpcOutput<typeof routeModelsRpc>;
