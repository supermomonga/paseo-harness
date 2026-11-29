import type { Context } from "@deepseek-ai/cordis";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { DEEPSEEK_API_KEY_REF, type AdminAction, type AdminResults, type CredentialSummary } from "@supermomonga/paseo-harness-protocol";
import { listRoutes } from "./catalog.js";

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
    case "credentials.set": {
      const value = action.value.trim();
      if (value === "" || /\s/u.test(value)) throw new Error("The API key is empty or contains spaces.");
      await ctx.credentials.set(credentialRef(DEEPSEEK_API_KEY_REF), value);
      return { deepseek: await describeKey(ctx) };
    }
    case "credentials.unset":
      await ctx.credentials.unset(credentialRef(DEEPSEEK_API_KEY_REF));
      return { deepseek: await describeKey(ctx) };
    case "routes.list": {
      const routes = await listRoutes(ctx, { resolve: false });
      return { routes: routes.map((route) => ({ id: route.model.id, label: route.model.label, images: route.model.metadata?.images === true })) };
    }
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
