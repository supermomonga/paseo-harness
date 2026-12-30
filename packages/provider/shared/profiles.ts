import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Harness profiles (ADR 65, ADR 66): the Harness profiles tab's requests, and the list the composer shows. */

export const ProfileChoiceSchema = z.object({ id: z.string(), name: z.string(), description: z.string() });

/** The profiles by name, and the one each project's new agents get. A project without one gets `default`. */
export const ProfileListSchema = z.object({
  profiles: z.array(ProfileChoiceSchema),
  projects: z.record(z.string(), z.string()),
});
export type ProfileList = z.infer<typeof ProfileListSchema>;

export const profilesSubscription = defineSubscription({
  name: "profiles.list",
  permissions: "workspace.read",
  input: z.object({}).strict(),
  event: ProfileListSchema,
});

const PromptPartSchema = z.object({ mode: z.enum(["inherit", "append", "replace"]), text: z.string() });
export const ProfilePromptSchema = z.object({ prefix: PromptPartSchema, suffix: PromptPartSchema });

export const ProfileDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  prompt: ProfilePromptSchema,
  env: z.record(z.string(), z.string()),
  /** The profile's folder, for environment variables that should point into it. */
  folder: z.string(),
  /** A fingerprint of the profile, for refusing writes from a stale screen. */
  version: z.string(),
});
export type ProfileDetail = z.infer<typeof ProfileDetailSchema>;

/** Environment variables may be private to the user, so only an account that manages the daemon reads them. */
export const profileDetailRpc = defineRpc({
  name: "profiles.detail",
  permissions: "daemon.manage",
  input: z.object({ id: z.string() }).strict(),
  output: ProfileDetailSchema,
});

export const profileCreateRpc = defineRpc({
  name: "profiles.create",
  permissions: "daemon.manage",
  input: z.object({ name: z.string(), description: z.string(), from: z.string().optional() }).strict(),
  output: ProfileChoiceSchema,
});

export const profileEditRpc = defineRpc({
  name: "profiles.edit",
  permissions: "daemon.manage",
  input: z
    .object({
      id: z.string(),
      version: z.string(),
      name: z.string().optional(),
      description: z.string().optional(),
      prompt: ProfilePromptSchema.optional(),
      env: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
  output: ProfileDetailSchema,
});

/** How many agents that are not archived name a profile, for the deletion dialog. */
export const profileAgentsRpc = defineRpc({
  name: "profiles.agents",
  permissions: "daemon.manage",
  input: z.object({ id: z.string() }).strict(),
  output: z.object({ agents: z.number() }),
});

export const profileRemoveRpc = defineRpc({
  name: "profiles.remove",
  permissions: "daemon.manage",
  input: z.object({ id: z.string() }).strict(),
  output: z.object({ removed: z.boolean() }),
});

export const projectProfileRpc = defineRpc({
  name: "profiles.project",
  permissions: "daemon.manage",
  input: z.object({ projectId: z.string().min(1), profileId: z.string().nullable() }).strict(),
  output: z.object({ saved: z.boolean() }),
});

// --- Skills -------------------------------------------------------------------------------------

export const SkillStateSchema = z.object({
  name: z.string(),
  description: z.string(),
  /**
   * Where it lives: the plugin's Skill store, a folder of the user's, the Harness Home, or the
   * folder every agent on the computer reads.
   */
  origin: z.enum(["store", "local", "home", "user"]),
  /** What it was installed from, or its folder. */
  source: z.string(),
  /** The scopes that use it: `global` and profile IDs. */
  used: z.array(z.string()),
});
export type SkillState = z.infer<typeof SkillStateSchema>;

export const skillsRpc = defineRpc({
  name: "profiles.skills",
  permissions: "daemon.read",
  input: z.object({}).strict(),
  output: z.object({ skills: z.array(SkillStateSchema) }),
});

export const skillUseRpc = defineRpc({
  name: "profiles.skills.use",
  permissions: "daemon.manage",
  input: z.object({ scope: z.string(), name: z.string(), used: z.boolean() }).strict(),
  output: z.object({ skills: z.array(SkillStateSchema) }),
});

// --- dsh plugins --------------------------------------------------------------------------------

export const IncompatibleVersionSchema = z.object({ plugin: z.string(), runtime: z.string(), requirements: z.record(z.string(), z.string()) });
export type IncompatibleVersionView = z.infer<typeof IncompatibleVersionSchema>;

const PluginRowSchema = z.object({ id: z.string(), module: z.string(), yaml: z.string(), base: z.string(), version: z.string(), problem: z.string().optional() });

export const PluginStateSchema = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string().optional(),
  version: z.string().optional(),
  source: z.string().optional(),
  official: z.boolean(),
  enabled: z.boolean(),
  update: z.enum(["registry", "git"]).optional(),
  problem: z.string().optional(),
  incompatible: z.array(IncompatibleVersionSchema).optional(),
  approved: z.boolean(),
  rows: z.array(PluginRowSchema),
});
export type PluginState = z.infer<typeof PluginStateSchema>;

export const PluginListSchema = z.object({
  /** The running dsh version, or empty when dsh did not start. */
  runtime: z.string(),
  plugins: z.array(PluginStateSchema),
  available: z.array(z.object({ name: z.string(), title: z.string(), description: z.string().optional() })),
  /** The plugins a profile has from Global. */
  inherited: z.array(z.string()),
  /** Why dsh does not start with these plugins; the list then holds only their names. */
  problem: z.string().optional(),
});
export type PluginList = z.infer<typeof PluginListSchema>;

/** Plugin settings may hold secrets, so reading them needs the right to manage the daemon. */
export const profilePluginsRpc = defineRpc({
  name: "profiles.plugins",
  permissions: "daemon.manage",
  input: z.object({ scope: z.string() }).strict(),
  output: PluginListSchema,
});

export const pluginConfigureRpc = defineRpc({
  name: "profiles.plugins.configure",
  permissions: "daemon.manage",
  input: z.object({ scope: z.string(), row: z.string(), yaml: z.string().max(100_000), version: z.string() }).strict(),
  output: PluginListSchema,
});

// --- Changes that download, build, or start dsh ---------------------------------------------------

const PluginSourceSchema = z.object({ spec: z.string().min(1).max(2000), name: z.string().optional() });
const SkillSourceSchema = z.object({
  name: z.string().min(1).max(200),
  /** A repository for the `skills` CLI, or an absolute folder to link. */
  source: z.string().min(1).max(2000),
  local: z.boolean(),
});

const Approvals = {
  /** Packages whose install scripts may run. */
  approvedBuilds: z.array(z.string()).optional(),
  /** Plugin versions the user runs on a dsh version they do not name. */
  approvedVersions: z.array(z.object({ plugin: z.string(), runtime: z.string() })).optional(),
};

export const ProfileOperationInputSchema = z.discriminatedUnion("kind", [
  /** Finds the dsh plugins and Skills behind an address. */
  z.object({ kind: z.literal("inspect"), scope: z.string(), address: z.string().min(1).max(2000) }).strict(),
  z
    .object({
      kind: z.literal("add"),
      scope: z.string(),
      plugins: z.array(PluginSourceSchema).max(50),
      skills: z.array(SkillSourceSchema).max(500),
      /** Takes a plugin that goes to Global out of the profiles that have it. */
      move: z.boolean().optional(),
      ...Approvals,
    })
    .strict(),
  z.object({ kind: z.literal("remove-plugin"), scope: z.string(), name: z.string() }).strict(),
  z.object({ kind: z.literal("update-plugin"), scope: z.string(), name: z.string(), version: z.string(), spec: z.string().optional(), ...Approvals }).strict(),
  z.object({ kind: z.literal("approve"), scope: z.string(), plugin: z.string(), runtime: z.string(), approved: z.boolean() }).strict(),
  /** Looks for newer versions of a scope's plugins and of the stored Skills. */
  z.object({ kind: z.literal("check"), scope: z.string() }).strict(),
  z.object({ kind: z.literal("update-skills"), names: z.array(z.string()).min(1) }).strict(),
  z.object({ kind: z.literal("remove-skill"), name: z.string() }).strict(),
]);
export type ProfileOperationInput = z.infer<typeof ProfileOperationInputSchema>;

export const CandidatesSchema = z.object({
  /** The repository and commit, or the folder, that was read. */
  source: z.string(),
  plugins: z.array(z.object({ name: z.string(), version: z.string().optional(), description: z.string(), spec: z.string(), path: z.string() })),
  skills: z.array(z.object({ name: z.string(), description: z.string(), source: z.string(), local: z.boolean(), path: z.string() })),
});
export type Candidates = z.infer<typeof CandidatesSchema>;

export const UpdatesSchema = z.object({
  plugins: z.array(z.object({ name: z.string(), installed: z.string(), version: z.string(), spec: z.string().optional(), incompatible: z.array(IncompatibleVersionSchema).optional() })),
  skills: z.array(z.string()),
  /** What could not be checked. */
  problems: z.array(z.string()),
});
export type Updates = z.infer<typeof UpdatesSchema>;

/** What a stopped change needs from the user; the same change with the answer continues it. */
export const OperationQuestionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("builds"), plugin: z.string(), packages: z.array(z.string()) }),
  z.object({ kind: z.literal("versions"), plugin: z.string(), versions: z.array(IncompatibleVersionSchema) }),
  z.object({ kind: z.literal("move"), plugin: z.string(), profiles: z.array(z.string()) }),
]);
export type OperationQuestion = z.infer<typeof OperationQuestionSchema>;

export const ProfileOperationSchema = z.object({
  id: z.string(),
  input: ProfileOperationInputSchema,
  /** What is happening now, in words. */
  step: z.string(),
  state: z.enum(["running", "done", "question", "failed"]),
  /** The result or the failure in words. */
  message: z.string().optional(),
  question: OperationQuestionSchema.optional(),
  candidates: CandidatesSchema.optional(),
  updates: UpdatesSchema.optional(),
});
export type ProfileOperation = z.infer<typeof ProfileOperationSchema>;

export const profileOperationStartRpc = defineRpc({
  name: "profiles.operation.start",
  permissions: "daemon.manage",
  input: ProfileOperationInputSchema,
  output: z.object({ id: z.string() }),
});

export const profileOperationRpc = defineRpc({
  name: "profiles.operation",
  permissions: "daemon.manage",
  input: z.object({}).strict(),
  output: z.object({ operation: ProfileOperationSchema.nullable() }),
});

export const profileOperationCancelRpc = defineRpc({
  name: "profiles.operation.cancel",
  permissions: "daemon.manage",
  input: z.object({ id: z.string() }).strict(),
  output: z.object({ cancelled: z.boolean() }),
});
