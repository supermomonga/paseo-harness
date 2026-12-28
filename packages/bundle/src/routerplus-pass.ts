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
  OPENAI_BASE,
  ROUTE,
  routerPlusPassPiModel,
  type RouterPlusPassModel,
} from "./routerplus-pass-catalog.js";

export {
  availableModels,
  routerPlusPassPiModel,
  routerPlusPassThinkingLevelMap,
  type RouterPlusPassModel,
} from "./routerplus-pass-catalog.js";

/**
 * RouterPlus Pass as the `routerplus-pass` route (ADR 61). A Pass is a monthly allowance for
 * DeepSeek V4.1 Flash 1214; the route serves that model over RouterPlus's OpenAI-compatible Chat
 * Completions API through dsh's pi-ai adapter.
 */

export const name = "llm-routerplus-pass";
export const inject = ["llm", "credentials"];

const DISPLAY_NAME = "RouterPlus Pass";

export interface Config {
  apiKeyEnv: Volatile<string>;
  /** The models Paseo lists, in order; empty lists every model the Pass covers. */
  models: Volatile<string[]>;
  retryPolicy: Volatile<RetryPolicyConfig | undefined>;
}

export const Config = z.object({
  apiKeyEnv: z.string().role("credential-ref").default(KEY_REFS[0]!).volatile(),
  models: z.array(z.string()).volatile(),
  retryPolicy: RetryPolicySchema.volatile(),
});

export async function apply(ctx: Context, config: Config): Promise<void> {
  const log = (message: string) => ctx.logger.warn(`llm-routerplus-pass: ${message}`);
  const ready = installProviderProxies(ctx, log).catch((error: unknown) =>
    log(`provider proxies could not be installed: ${error instanceof Error ? error.message : String(error)}`),
  );

  registerPiRoute(ctx, {
    plugin: name,
    route: ROUTE,
    displayName: DISPLAY_NAME,
    defaultBaseURL: OPENAI_BASE,
    keyRefs: KEY_REFS,
    apiKeyEnv: () => config.apiKeyEnv.get(),
    retryPolicy: () => config.retryPolicy.get() as RetryPolicyConfig | undefined,
    models: () => ({
      key: JSON.stringify(availableModels()),
      models: availableModels().map(routerPlusPassPiModel),
    }),
    listed: () => listedModels(availableModels(), undefined, config.models.get() ?? []).map((model) => model.id),
    ready,
  });
}
