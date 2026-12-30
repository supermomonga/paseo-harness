import type { Context } from "@deepseek-ai/cordis";
import { credentialRef, normalizeApiKey } from "@deepseek-ai/dsh-credentials";
import type {} from "@deepseek-ai/dsh-settings";
import type {
  CredentialState,
  Json,
  SettingsOp,
  WebOrderEntry,
  WebOrderRowState,
  WebSettingsChanges,
  WebSettingsState,
  WebTimeoutField,
  WebVendorKeyState,
} from "../../provider/server/protocol.js";
import { versionOf } from "./models-settings.js";
import { WEB_TIMEOUTS, type WebCapability } from "./web-order.js";
import { VENDORS } from "./web-vendors.js";
import type { WebOrderRow, WebOrders } from "./web.js";

/**
 * The Built-in tools tab's Web search and fetch dialog (ADR 32): both orders, the time limits, and the
 * vendors' API keys, read from and written to the Bundle's web service and dsh's credential store.
 */

/** The settings namespace of the Bundle's web service: its row id in `cordis.patch.yml`. */
export const WEB_NS = "paseo-harness-web";

const TIMEOUT_FIELDS: readonly WebTimeoutField[] = ["searchTimeoutMs", "searchTotalTimeoutMs", "fetchTimeoutMs", "fetchTotalTimeoutMs"];

const TIMEOUT_DEFAULTS: Record<WebTimeoutField, number> = {
  searchTimeoutMs: WEB_TIMEOUTS.searchMs,
  searchTotalTimeoutMs: WEB_TIMEOUTS.searchTotalMs,
  fetchTimeoutMs: WEB_TIMEOUTS.fetchMs,
  fetchTotalTimeoutMs: WEB_TIMEOUTS.fetchTotalMs,
};

const maxOf = (field: WebTimeoutField) => (field.endsWith("TotalTimeoutMs") ? WEB_TIMEOUTS.maxTotalMs : WEB_TIMEOUTS.maxPerProviderMs);

/** The part of the Bundle's web service the dialog uses. */
interface WebService {
  orders(): Promise<WebOrders>;
  defaultOrder(capability: WebCapability): WebOrderEntry[];
}

const webService = (ctx: Context): WebService | undefined => {
  const web = ctx.get("web" as never) as Partial<WebService> | undefined;
  return typeof web?.orders === "function" && typeof web.defaultOrder === "function" ? (web as WebService) : undefined;
};

const descriptorOf = (ctx: Context) => ctx.settings.describe({ redactSecrets: true }).find((descriptor) => String(descriptor.ns) === WEB_NS);

const fieldsOf = (value: unknown): Record<string, Json> => (value && typeof value === "object" ? (value as Record<string, Json>) : {});

const rowState = (row: WebOrderRow): WebOrderRowState => ({
  id: row.id,
  enabled: row.enabled,
  registered: row.registered,
  title: row.title,
  ...(row.description ? { description: row.description } : {}),
  ...(row.ready ? { ready: { ...row.ready } } : {}),
  ...(row.facts ? { vendor: row.facts.vendor, needsKey: row.facts.needsKey } : {}),
});

async function keyStates(ctx: Context): Promise<{ keys: WebVendorKeyState[]; error?: string }> {
  let error: string | undefined;
  const keys = await Promise.all(
    Object.values(VENDORS).map(async (vendor): Promise<WebVendorKeyState> => {
      const base = { id: vendor.id, name: vendor.name, ref: vendor.keyRef, keyUrl: vendor.keyUrl };
      try {
        const info = await ctx.credentials.describe(credentialRef(vendor.keyRef));
        const credential: CredentialState = {
          configured: info.configured,
          writable: info.writable,
          ...(info.source ? { source: info.source } : {}),
          ...(info.masked ? { masked: info.masked } : {}),
        };
        return { ...base, credential };
      } catch (cause) {
        error ??= cause instanceof Error ? cause.message : String(cause);
        return base;
      }
    }),
  );
  return error === undefined ? { keys } : { keys, error };
}

/** The dialog's state; undefined when dsh does not load the Bundle's web service. */
export async function webSettings(ctx: Context): Promise<WebSettingsState | undefined> {
  const web = webService(ctx);
  const descriptor = descriptorOf(ctx);
  if (web === undefined || descriptor === undefined) return undefined;
  const value = fieldsOf(descriptor.value);
  const user = fieldsOf(descriptor.user);
  const base = fieldsOf(descriptor.base);
  const number = (source: Record<string, Json>, field: WebTimeoutField) => (typeof source[field] === "number" ? (source[field] as number) : undefined);
  const timeouts = {
    value: Object.fromEntries(TIMEOUT_FIELDS.map((field) => [field, number(value, field) ?? TIMEOUT_DEFAULTS[field]])) as Record<WebTimeoutField, number>,
    base: Object.fromEntries(TIMEOUT_FIELDS.map((field) => [field, number(base, field) ?? TIMEOUT_DEFAULTS[field]])) as Record<WebTimeoutField, number>,
    user: Object.fromEntries(TIMEOUT_FIELDS.flatMap((field) => (number(user, field) === undefined ? [] : [[field, number(user, field)!]]))) as Partial<Record<WebTimeoutField, number>>,
    limits: { min: WEB_TIMEOUTS.minMs, maxPerProvider: WEB_TIMEOUTS.maxPerProviderMs, maxTotal: WEB_TIMEOUTS.maxTotalMs },
  };
  const [orders, { keys, error }] = await Promise.all([web.orders(), keyStates(ctx)]);
  return {
    version: versionOf(descriptor),
    search: orders.search.map(rowState),
    fetch: orders.fetch.map(rowState),
    defaults: { search: web.defaultOrder("search"), fetch: web.defaultOrder("fetch") },
    timeouts,
    keys,
    ...(error ? { credentialError: error } : {}),
  };
}

const MAX_ROWS = 64;
const ID = /^[\x21-\x7E]{1,128}$/u;

function checkOrder(capability: WebCapability, entries: readonly WebOrderEntry[]): void {
  if (entries.length > MAX_ROWS) throw new Error(`The ${capability} order can hold at most ${MAX_ROWS} web providers.`);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry?.id !== "string" || !ID.test(entry.id) || typeof entry.enabled !== "boolean") throw new Error(`The ${capability} order has a malformed row.`);
    if (seen.has(entry.id)) throw new Error(`The ${capability} order lists "${entry.id}" twice.`);
    seen.add(entry.id);
  }
}

const sameOrder = (a: readonly WebOrderEntry[], b: readonly WebOrderEntry[]) =>
  a.length === b.length && a.every((entry, index) => entry.id === b[index]!.id && entry.enabled === b[index]!.enabled);

/**
 * Saves the dialog. Everything is checked before anything is written; the settings go first, so
 * a stale screen is refused before a key changes. An order back at the default, or a time limit
 * at its default, is stored as no setting of the user's own, so a later default applies.
 */
export async function applyWebSettings(ctx: Context, changes: WebSettingsChanges): Promise<void> {
  const web = webService(ctx);
  const descriptor = descriptorOf(ctx);
  if (web === undefined || descriptor === undefined) throw new Error("dsh does not load paseo-harness's web service, so it cannot be configured.");
  if (versionOf(descriptor) !== changes.version) throw new Error("These settings changed after the screen loaded them. Reload and try again.");

  const user = fieldsOf(descriptor.user);
  const ops: SettingsOp[] = [];
  for (const capability of ["search", "fetch"] as const) {
    const entries = changes[capability];
    if (entries === undefined) continue;
    if (entries !== null) checkOrder(capability, entries);
    const fallback = entries === null || sameOrder(entries, web.defaultOrder(capability));
    if (fallback) {
      if (user[capability] !== undefined) ops.push({ op: "unset", path: [capability] });
    } else ops.push({ op: "set", path: [capability], value: entries.map((entry) => ({ id: entry.id, enabled: entry.enabled })) });
  }
  for (const [field, value] of Object.entries(changes.timeouts ?? {}) as Array<[WebTimeoutField, number | null | undefined]>) {
    if (!TIMEOUT_FIELDS.includes(field)) throw new Error(`The Built-in tools tab does not edit ${WEB_NS}.${field}.`);
    if (value === undefined) continue;
    if (value !== null && (!Number.isSafeInteger(value) || value < WEB_TIMEOUTS.minMs || value > maxOf(field)))
      throw new Error(`A time limit must be a whole number of milliseconds from ${WEB_TIMEOUTS.minMs} to ${maxOf(field)}.`);
    if (value === null || value === TIMEOUT_DEFAULTS[field]) {
      if (user[field] !== undefined) ops.push({ op: "unset", path: [field] });
    } else if (user[field] !== value) ops.push({ op: "set", path: [field], value });
  }

  const refs = new Set(Object.values(VENDORS).map((vendor) => vendor.keyRef));
  const keys = (changes.keys ?? []).map(({ ref, value }) => {
    if (!refs.has(ref)) throw new Error(`${ref} is not a web provider's API key.`);
    if (value === null) return { ref, value: null };
    const key = normalizeApiKey(value);
    if (!key.ok) throw new Error(key.reason === "empty" ? `The ${ref} value is empty.` : `${ref} can contain only printable ASCII characters without spaces.`);
    return { ref, value: key.value };
  });

  if (ops.length > 0) await ctx.settings.mutate(WEB_NS, ops, descriptor.revision);
  for (const { ref, value } of keys) {
    if (value === null) await ctx.credentials.unset(credentialRef(ref));
    else await ctx.credentials.set(credentialRef(ref), value);
  }
}
