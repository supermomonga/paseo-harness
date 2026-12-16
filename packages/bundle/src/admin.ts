import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import type {} from "@deepseek-ai/dsh-settings";
import { DEEPSEEK_API_KEY_REF, type AdminAction, type AdminResults, type CredentialSummary } from "../../provider/server/protocol.js";
import { commandCodeModels, explabsModels } from "./commandcode-models.js";
import { applyGoalSettings, goalSettings } from "./goal-settings.js";
import { applyPluginSettings, pluginSettings } from "./plugin-settings.js";
import { applySystemPromptSettings } from "./system-prompt-settings.js";
import { applyModels, discoverModels, modelsSnapshot } from "./models-settings.js";
import { fetchQuota } from "./quota.js";
import { applyRouterSettings, routerSettings } from "./router-settings.js";
import { applyWebSettings } from "./web-settings.js";

const DEEPSEEK_API = "https://api.deepseek.com";

async function describeKey(ctx: Context): Promise<CredentialSummary> {
  const info = await ctx.credentials.describe(credentialRef(DEEPSEEK_API_KEY_REF));
  return {
    configured: info.configured,
    writable: info.writable,
    ...(info.source ? { source: info.source } : {}),
    ...(info.masked ? { masked: info.masked } : {}),
  };
}

/** The API root that answers `/user/balance`: the official one, or the origin of DEEPSEEK_BASE_URL. */
function balanceUrl(): string {
  const base = process.env.DEEPSEEK_BASE_URL;
  if (base) {
    try {
      const url = new URL(base);
      return `${url.origin}${url.pathname.replace(/\/v1\/?$/u, "").replace(/\/$/u, "")}/user/balance`;
    } catch {
      // Fall back to the official API.
    }
  }
  return `${DEEPSEEK_API}/user/balance`;
}

/**
 * One settings or usage request, answered inside dsh so that keys stay in dsh's own credential
 * store (ADR 10). The process exits once the host closes its input.
 */
export async function runAdmin<K extends AdminAction["kind"]>(ctx: Context, action: Extract<AdminAction, { kind: K }>): Promise<AdminResults[K]>;
export async function runAdmin(ctx: Context, action: AdminAction): Promise<AdminResults[AdminAction["kind"]]> {
  switch (action.kind) {
    case "credentials.describe":
      return { deepseek: await describeKey(ctx) };
    case "quota.fetch":
      return fetchQuota(ctx, action.provider);
    case "route.models":
      if (action.provider === "explabs") return explabsModels(ctx, action.apiKey);
      if (action.provider === "commandcode") return commandCodeModels(ctx, action.apiKey);
      throw new Error(`paseo-harness has no model list for ${action.provider}`);
    case "goals.settings":
      return goalSettings(ctx);
    case "goals.apply":
      return applyGoalSettings(ctx, action.maxRounds, action.version);
    case "plugins.settings":
      return pluginSettings(ctx);
    case "plugins.apply":
      return applyPluginSettings(ctx, action.ns, action.ops, action.version);
    case "web.apply": {
      const { kind: _kind, ...changes } = action;
      await applyWebSettings(ctx, changes);
      return pluginSettings(ctx);
    }
    case "systemPrompt.apply":
      await applySystemPromptSettings(ctx, action.changes, action.version);
      return pluginSettings(ctx);
    case "models.snapshot":
      return modelsSnapshot(ctx);
    case "models.apply":
      return applyModels(ctx, action.steps, action.versions);
    case "router.settings":
      return routerSettings(ctx);
    case "router.apply":
      return applyRouterSettings(ctx, action.routers, action.version);
    case "models.discover":
      return { models: await discoverModels(ctx, action.settingsNs, action.request) };
    case "deepseek.balance": {
      const key = await ctx.credentials.resolve(credentialRef(DEEPSEEK_API_KEY_REF));
      if (key === undefined) throw new Error("No DeepSeek API key is configured in the Harness Home.");
      const response = await fetch(balanceUrl(), {
        headers: { authorization: `Bearer ${key.value}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw Object.assign(new Error(`DeepSeek answered the balance request with HTTP ${response.status}`), { status: response.status });
      const body = (await response.json()) as {
        is_available?: boolean;
        balance_infos?: Array<{ currency?: string; total_balance?: string; granted_balance?: string; topped_up_balance?: string }>;
      };
      return {
        available: body.is_available === true,
        balances: (body.balance_infos ?? []).map((info) => ({
          currency: info.currency ?? "",
          total: Number(info.total_balance ?? 0),
          granted: Number(info.granted_balance ?? 0),
          toppedUp: Number(info.topped_up_balance ?? 0),
        })),
      };
    }
  }
}
