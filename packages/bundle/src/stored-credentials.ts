import type { Context } from "@deepseek-ai/cordis";
import type { LaunchEnvironmentSnapshot } from "@deepseek-ai/dsh-launch-environment";

/**
 * The launch-environment variables the Harness Profile still reads: how Paseo launched it, where
 * DeepSeek's APIs are, the session-log endpoint opt-in, proxy policy, and SSH markers. Provider
 * credentials are deliberately absent: keys come only from dsh's credential file, which the
 * Models tab and the Web search and fetch dialog write (ADR 62).
 */
const OPERATIONAL_ENV = new Set([
  "PASEO_HARNESS_PROTOCOL",
  "PASEO_HARNESS_ROLE",
  "DEEPSEEK_BASE_URL",
  "DEEPSEEK_SEARCH_BASE_URL",
  "DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS",
  "SSH_CONNECTION",
  "SSH_TTY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
]);

/**
 * Hides every other launch-environment value from dsh's plugins and authentication helpers. dsh's
 * credential store, pi-ai's ambient authentication, and the Bundle's own providers resolve API
 * keys through the launch environment, so narrowing it here makes credentials saved in the Harness
 * Home the only source. Call before any request is served.
 */
export function restrictLaunchEnvironment(ctx: Context): void {
  const environment = ctx.get("launchEnvironment") as LaunchEnvironmentSnapshot | undefined;
  if (environment === undefined) return;
  const get = environment.get.bind(environment);
  const getFrom = environment.getFrom.bind(environment);
  environment.get = (name) => (OPERATIONAL_ENV.has(name.toUpperCase()) ? get(name) : undefined);
  environment.getFrom = (name, sources) => (OPERATIONAL_ENV.has(name.toUpperCase()) ? getFrom(name, sources) : undefined);
}
