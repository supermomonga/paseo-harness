import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const SetupStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }),
  z.object({
    state: z.literal("running"),
    step: z.enum(["node", "dsh", "tools", "profile"]),
    phase: z.enum(["download", "extract", "install", "verify"]),
    receivedBytes: z.number().optional(),
    totalBytes: z.number().optional(),
  }),
  z.object({ state: z.literal("succeeded") }),
  z.object({ state: z.literal("failed"), code: z.string(), message: z.string() }),
]);

export const RuntimeStatusSchema = z.object({
  /** Where sessions get dsh and Node.js from. */
  source: z.enum(["managed", "override", "none"]),
  /** Pinned versions this plugin release installs. */
  pinned: z.object({ dsh: z.string(), node: z.string(), pnpm: z.string(), skills: z.string() }),
  /** `tools` tells whether the pinned pnpm and `skills` are there. */
  installed: z.object({ dsh: z.string().optional(), node: z.string().optional(), tools: z.boolean() }),
  /** Whether a session can start right now, and why not. */
  ready: z.boolean(),
  problem: z.string().optional(),
  /** The Harness Home path, shown for diagnostics. */
  home: z.string(),
  /** The Bundle version in the Harness Profile, when there is one. */
  bundleVersion: z.string().optional(),
  setup: SetupStateSchema,
  output: z.string(),
});

export type RuntimeStatus = z.infer<typeof RuntimeStatusSchema>;

export const runtimeStatusRpc = defineRpc({
  name: "runtime.status",
  permissions: "daemon.read",
  input: z.object({}),
  output: RuntimeStatusSchema,
});

export const runtimeInstallRpc = defineRpc({
  name: "runtime.install",
  permissions: "daemon.manage",
  input: z.object({}),
  output: z.object({ started: z.boolean() }),
});

export const runtimeRemoveRpc = defineRpc({
  name: "runtime.remove",
  permissions: "daemon.manage",
  input: z.object({}),
  output: z.object({ removed: z.boolean() }),
});
