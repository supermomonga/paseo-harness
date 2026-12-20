import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import { RetryPolicySchema, type RetryPolicyConfig } from "@deepseek-ai/dsh-llm";
import z from "@deepseek-ai/schemastery";
import { listedModels } from "./commandcode-catalog.js";
import { installProviderProxies } from "./provider-proxy.js";
import { registerPiRoute } from "./pi-route.js";
import {
  availableModels,
  KEY_REFS,
  ORIGIN,
  ROUTE,
  vercelTokenPassPiModel,
  type VercelTokenPassModel,
} from "./vercel-token-pass-catalog.js";

export {
  availableModels,
  vercelTokenPassPiModel,
  vercelTokenPassThinkingLevelMap,
  type VercelTokenPassModel,
} from "./vercel-token-pass-catalog.js";

/**
 * Vercel Token Pass as the `vercel-token-pass` route (ADR 60). The route serves the featured
 * models that Token Pass covers through dsh's pi-ai adapter, at AI Gateway's Anthropic Messages
 * endpoint. The built-in `vercel-ai-gateway` route stays for the gateway's full model catalog.
 */

export const name = "llm-vercel-token-pass";
export const inject = ["llm", "credentials"];

const DISPLAY_NAME = "Vercel Token Pass";

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** The models Paseo lists, in order; empty lists every featured model. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-vercel-token-pass: ${message}`);
  const ready = installProviderProxies(ctx, log).catch((error: unknown) =>
    log(`provider proxies could not be installed: ${error instanceof Error ? error.message : String(error)}`),
  );

  registerPiRoute(ctx, {
    plugin: name,
    route: ROUTE,
    displayName: DISPLAY_NAME,
    defaultBaseURL: ORIGIN,
    keyRefs: KEY_REFS,
    apiKeyEnv: () => config.apiKeyEnv.get(),
    retryPolicy: () => config.retryPolicy.get() as RetryPolicyConfig | undefined,
    models: () => ({
      key: JSON.stringify(availableModels()),
      models: availableModels().map(vercelTokenPassPiModel),
    }),
    listed: () => listedModels(availableModels(), undefined, config.models.get() ?? []).map((model) => model.id),
    ready,
  });
}
