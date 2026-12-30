import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { MemoryExtractionStateSchema } from "./memory.js";
import { AgentRouterStateSchema } from "./router.js";

export const GoalStateSchema = z.object({
  id: z.string(),
  revision: z.number(),
  objective: z.string(),
  phase: z.enum(["active", "paused", "blocked", "complete"]),
  activation: z.enum(["armed", "disarmed"]),
  blockedReason: z.object({ code: z.string(), message: z.string() }).optional(),
  roundsStarted: z.number(),
  maxGoalRounds: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const JobSummarySchema = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  description: z.string().optional(),
  status: z.enum(["running", "stopping", "completed", "killed", "failed"]),
  progress: z.string().optional(),
  detail: z.string().optional(),
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  outputBytes: z.number(),
});

/** The agent's project auto memory key and background extraction status. */
export const AgentMemoryStateSchema = z.object({
  projectKey: z.string(),
  extraction: MemoryExtractionStateSchema.optional(),
});

/** What the plugin's UI shows for one paseo-harness agent. `live` is false when no session runs. */
export const AgentUiStateSchema = z.object({
  agentId: z.string(),
  live: z.boolean(),
  goal: GoalStateSchema.nullable(),
  jobs: z.array(JobSummarySchema),
  /** The Model Router the agent uses (ADR 35), or null. */
  router: AgentRouterStateSchema.nullable(),
  /** Auto memory state, or null when the session has not reported one. */
  memory: AgentMemoryStateSchema.nullable(),
});

export type AgentUiState = z.infer<typeof AgentUiStateSchema>;
export type GoalStateView = z.infer<typeof GoalStateSchema>;
export type JobSummaryView = z.infer<typeof JobSummarySchema>;
export type AgentMemoryStateView = z.infer<typeof AgentMemoryStateSchema>;
export type MemoryExtractionStateView = z.infer<typeof MemoryExtractionStateSchema>;

/** The UI state of one paseo-harness agent, resent on each change; null when it has nothing to show. */
export const agentStatesSubscription = defineSubscription({
  name: "agents.state",
  permissions: "workspace.read",
  input: z.object({ agentId: z.string() }).strict(),
  event: z.object({ state: AgentUiStateSchema.nullable() }),
});

export const goalActionRpc = defineRpc({
  name: "goal.action",
  permissions: "workspace.write",
  input: z.discriminatedUnion("action", [
    z.object({ agentId: z.string(), action: z.enum(["pause", "resume", "clear", "complete"]) }),
    z.object({ agentId: z.string(), action: z.literal("edit"), objective: z.string().min(1).max(4000) }),
    z.object({ agentId: z.string(), action: z.literal("create"), objective: z.string().min(1).max(4000) }),
  ]),
  output: z.object({ goal: GoalStateSchema.nullable() }),
});

export const jobOutputRpc = defineRpc({
  name: "jobs.output",
  permissions: "workspace.read",
  input: z.object({ agentId: z.string(), jobId: z.string(), from: z.number().optional() }),
  output: z.object({
    job: JobSummarySchema,
    chunks: z.array(z.object({ text: z.string(), channel: z.enum(["stdout", "stderr", "log"]).optional(), gapBefore: z.boolean().optional() })),
    next: z.number(),
    lossy: z.boolean(),
  }),
});

export const jobKillRpc = defineRpc({
  name: "jobs.kill",
  permissions: "workspace.write",
  input: z.object({ agentId: z.string(), jobId: z.string() }),
  output: z.object({ outcome: z.enum(["requested", "already-finished"]) }),
});

const TrajectoryRowSchema = z.object({
  seq: z.number(),
  kind: z.enum(["system", "user", "context", "message", "tool", "compacted"]),
  turn: z.number().optional(),
  step: z.number().optional(),
  label: z.string(),
  preview: z.string(),
  start: z.number(),
  durationMs: z.number().optional(),
  status: z.enum(["running", "completed", "failed", "interrupted"]).optional(),
  usage: z.object({ input: z.number(), output: z.number(), cached: z.number() }).optional(),
  ttftMs: z.number().optional(),
});

export type TrajectoryRowView = z.infer<typeof TrajectoryRowSchema>;

export const trajectoryListRpc = defineRpc({
  name: "trajectory.list",
  permissions: "workspace.read",
  input: z.object({ agentId: z.string() }),
  output: z.object({
    rows: z.array(TrajectoryRowSchema),
    summary: z.object({
      turns: z.number(),
      steps: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      cachedTokens: z.number(),
      modelMs: z.number(),
      toolMs: z.number(),
      tokensPerSecond: z.number().optional(),
    }),
  }),
});

export type TrajectoryList = z.infer<typeof trajectoryListRpc.output>;

export const trajectoryDetailRpc = defineRpc({
  name: "trajectory.detail",
  permissions: "workspace.read",
  input: z.object({ agentId: z.string(), seq: z.number() }),
  output: z.object({
    seq: z.number(),
    title: z.string(),
    sections: z.array(z.object({ label: z.string(), text: z.string() })),
    raw: z.string(),
  }),
});

export type TrajectoryDetailView = z.infer<typeof trajectoryDetailRpc.output>;
