import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { QuotaReadingSchema } from "./quota.js";

/** Model Routers (ADR 35): the Model Router tab's requests and the state an agent's pill shows. */

export const RouterRouteSchema = z.object({
  provider: z.string(),
  model: z.string(),
  enabled: z.boolean(),
  /** The reasoning level this Route gets when the agent picks Router Default, or "default" for the model's own. */
  effort: z.string(),
});

export const RouterConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  returnTo: z.enum(["request", "turn"]),
  routes: z.array(RouterRouteSchema),
  /** Keeps the Router's Routes out of the model picker as models of their own (ADR 36). */
  hideRoutes: z.boolean().optional(),
});

export const RouterRouteChoiceSchema = z.object({
  provider: z.string(),
  model: z.string(),
  label: z.string(),
  providerName: z.string(),
  efforts: z.array(z.object({ id: z.string(), label: z.string() })),
  contextWindow: z.number().optional(),
  images: z.boolean(),
});

export const RouterSettingsStateSchema = z.object({
  /** Whether the Bundle's router plugin runs, so Routers can be saved. */
  available: z.boolean(),
  version: z.string(),
  routers: z.array(RouterConfigSchema),
  /** Every Route a Router can use. */
  routes: z.array(RouterRouteChoiceSchema),
});

export const RouteBlockSchema = z.object({
  scope: z.enum(["provider", "route"]),
  provider: z.string(),
  model: z.string().optional(),
  until: z.number(),
  reason: z.string(),
  code: z.string().optional(),
  at: z.number(),
});

export const AgentRouterStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  serving: z.object({ provider: z.string(), model: z.string(), label: z.string() }).optional(),
  waitingUntil: z.number().optional(),
  routes: z.array(
    z.object({
      provider: z.string(),
      model: z.string(),
      label: z.string(),
      enabled: z.boolean(),
      status: z.enum(["ready", "blocked", "unusable", "off"]),
      until: z.number().optional(),
      reason: z.string().optional(),
    }),
  ),
});

export type RouterConfigView = z.infer<typeof RouterConfigSchema>;
export type RouterRouteView = z.infer<typeof RouterRouteSchema>;
export type RouterRouteChoiceView = z.infer<typeof RouterRouteChoiceSchema>;
export type RouterSettingsView = z.infer<typeof RouterSettingsStateSchema>;
export type RouteBlockView = z.infer<typeof RouteBlockSchema>;
export type AgentRouterView = z.infer<typeof AgentRouterStateSchema>;

export const routerSettingsRpc = defineRpc({
  name: "router.settings",
  permissions: "daemon.read",
  input: z.object({}).strict(),
  output: RouterSettingsStateSchema,
});

export const routerApplyRpc = defineRpc({
  name: "router.apply",
  permissions: "daemon.manage",
  input: z.object({ routers: z.array(RouterConfigSchema), version: z.string() }),
  output: RouterSettingsStateSchema,
});

/** What every agent has learned about the Routes, and how many agents use each Router. */
export const routerStatusRpc = defineRpc({
  name: "router.status",
  permissions: "daemon.read",
  input: z.object({}).strict(),
  output: z.object({
    blocks: z.array(RouteBlockSchema),
    readings: z.array(QuotaReadingSchema),
    /** Agents whose model is each Router, by Router ID. */
    inUse: z.record(z.string(), z.number()),
  }),
});

export type RouterStatusView = z.infer<typeof routerStatusRpc.output>;
