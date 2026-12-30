import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  MEMORY_BODY_MAX_BYTES,
  MEMORY_DESCRIPTION_MAX_CHARS,
  MEMORY_NAME_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS,
  MEMORY_TYPES,
} from "./memory-rules.js";

const MemoryTypeSchema = z.enum(MEMORY_TYPES);

export const MemorySettingsValuesSchema = z.object({
  autoMemoryEnabled: z.boolean(),
  autoExtractEnabled: z.boolean(),
});

export const MemorySettingsStateSchema = z.object({
  values: MemorySettingsValuesSchema,
  revision: z.string(),
  warning: z.string().optional(),
});

export type MemorySettingsStateView = z.infer<typeof MemorySettingsStateSchema>;

export const MemoryTopicSummarySchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string(),
  type: MemoryTypeSchema,
  modified: z.string(),
  version: z.string(),
  bytes: z.number().int().nonnegative(),
});

export const MemoryTopicDetailSchema = MemoryTopicSummarySchema.extend({
  body: z.string(),
});

export const MemoryExtractionUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
});

export const MemoryExtractionOutcomeSchema = z.object({
  at: z.string(),
  outcome: z.enum(["saved", "nothing", "skipped", "error"]),
  message: z.string().optional(),
  saved: z.array(z.string()).optional(),
  usage: MemoryExtractionUsageSchema.optional(),
  attempts: z.number().int().nonnegative().optional(),
  finish: z.string().optional(),
  droppedTurns: z
    .object({
      from: z.number().int().nonnegative(),
      to: z.number().int().nonnegative(),
    })
    .optional(),
});

export const MemoryExtractionStateSchema = z.object({
  running: z.boolean(),
  last: MemoryExtractionOutcomeSchema.optional(),
  error: z.string().optional(),
});

const MemoryIndexViewSchema = z.object({
  text: z.string(),
  lines: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  rawLines: z.number().int().nonnegative(),
  rawBytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

const MemoryStateViewSchema = z.object({
  lastExtraction: MemoryExtractionOutcomeSchema.nullable(),
});

export const MemoryViewSchema = z.object({
  projectKey: z.string(),
  memoryPath: z.string(),
  settings: MemorySettingsStateSchema,
  topics: z.array(MemoryTopicSummarySchema),
  index: MemoryIndexViewSchema,
  state: MemoryStateViewSchema,
});

export type MemoryView = z.infer<typeof MemoryViewSchema>;
export type MemoryTopicView = z.infer<typeof MemoryTopicDetailSchema>;
export type MemorySettingsView = MemoryView["settings"];
export type MemoryIndexView = MemoryView["index"];

const AgentInput = z.object({ agentId: z.string().min(1).max(256) });

export const memoryViewRpc = defineRpc({
  name: "memory.view",
  permissions: "workspace.read",
  input: AgentInput,
  output: MemoryViewSchema,
});

export const memoryReadRpc = defineRpc({
  name: "memory.read",
  permissions: "workspace.read",
  input: AgentInput.extend({ name: z.string().min(1).max(MEMORY_NAME_MAX_CHARS) }),
  output: z.object({ topic: MemoryTopicDetailSchema }),
});

export const memorySaveRpc = defineRpc({
  name: "memory.save",
  permissions: "workspace.write",
  input: AgentInput.extend({
    name: z.string().min(1).max(MEMORY_NAME_MAX_CHARS),
    title: z.string().max(MEMORY_TITLE_MAX_CHARS).optional(),
    description: z.string().min(1).max(MEMORY_DESCRIPTION_MAX_CHARS),
    type: MemoryTypeSchema,
    body: z.string().min(1).max(MEMORY_BODY_MAX_BYTES),
    /** null creates a new topic; a version string updates the topic previously read at that version. */
    expectedVersion: z.string().max(256).nullable(),
  }),
  output: MemoryViewSchema,
});

export const memoryDeleteRpc = defineRpc({
  name: "memory.delete",
  permissions: "workspace.write",
  input: AgentInput.extend({
    name: z.string().min(1).max(MEMORY_NAME_MAX_CHARS),
    expectedVersion: z.string().min(1).max(256),
  }),
  output: MemoryViewSchema,
});

export const memorySettingsRpc = defineRpc({
  name: "memory.settings",
  permissions: "workspace.write",
  input: AgentInput.extend({
    autoMemoryEnabled: z.boolean().optional(),
    autoExtractEnabled: z.boolean().optional(),
    expectedRevision: z.string().max(256),
  }).refine((value) => value.autoMemoryEnabled !== undefined || value.autoExtractEnabled !== undefined, {
    message: "Give autoMemoryEnabled or autoExtractEnabled.",
  }),
  output: MemoryViewSchema,
});

/** Global memory switches for the Settings tab; these do not depend on a particular agent. */
export const memoryGlobalSettingsRpc = defineRpc({
  name: "memory.global.settings",
  permissions: "daemon.read",
  input: z.object({}),
  output: MemorySettingsStateSchema,
});

export const memoryGlobalSettingsApplyRpc = defineRpc({
  name: "memory.global.apply",
  permissions: "daemon.manage",
  input: z
    .object({
      autoMemoryEnabled: z.boolean().optional(),
      autoExtractEnabled: z.boolean().optional(),
      expectedRevision: z.string().max(256),
    })
    .refine((value) => value.autoMemoryEnabled !== undefined || value.autoExtractEnabled !== undefined, {
      message: "Give autoMemoryEnabled or autoExtractEnabled.",
    }),
  output: MemorySettingsStateSchema,
});
