import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Text, View } from "react-native";
import type { KeyDraft } from "../shared/models-logic";
import {
  fieldOps,
  moveRow,
  parseSeconds,
  parseWhole,
  pluginSettingsApplyRpc,
  sameWebOrder,
  secondsOf,
  webKeyView,
  webRowStatus,
  webSettingsApplyRpc,
  webWarning,
  type PluginSettingsView,
  type WebEntryView,
  type WebKind,
  type WebRowView,
  type WebSettingsChanges,
  type WebSettingsView,
  type WebTimeoutField,
} from "../shared/plugin-settings";
import { Button, Toggle } from "./controls";
import { ApiKeyField } from "./models/ApiKeyField";
import { Field, IconButton, Line, TextBox } from "./models/kit";
import { fontSizes, leading } from "./typography";
import { describeError } from "./value";

const ORDER_INFO: Record<WebKind, string> = {
  search:
    "web_search asks the switched-on web providers from the top. When one fails, finds nothing, or reports a limit, the next one takes over; one that reported a limit is passed over until the limit resets, or for 10 minutes. The answer names who searched and who was skipped.",
  fetch:
    "web_fetch asks the switched-on web providers from the top, and the next one takes over after an error, a refusal, or an empty page. Internal addresses, such as localhost and private networks, go only to Direct fetch, which fetches from this computer.",
};

const TIMEOUT_FIELDS: ReadonlyArray<{ field: WebTimeoutField; label: string; hint: string; total: boolean }> = [
  { field: "searchTimeoutMs", label: "Search: each web provider (s)", hint: "How long one web provider may take before the next one is asked.", total: false },
  { field: "searchTotalTimeoutMs", label: "Search: in all (s)", hint: "How long one web_search may take across every web provider it asks.", total: true },
  { field: "fetchTimeoutMs", label: "Fetch: each web provider (s)", hint: "How long one web provider may take before the next one is asked.", total: false },
  { field: "fetchTotalTimeoutMs", label: "Fetch: in all (s)", hint: "How long one web_fetch may take across every web provider it asks.", total: true },
];

const COUNT_FIELD = { ns: "web-deepseek-api", field: "count", min: 1, max: 50 } as const;

/** The row line under the Plugins tab's Web search and fetch row. */
export function webSummary(web: WebSettingsView): string {
  const part = (kind: WebKind, rows: readonly WebRowView[]) => {
    const on = rows.filter((row) => row.enabled && row.registered);
    if (on.length === 0) return `${kind === "search" ? "Search" : "Fetch"}: none switched on`;
    return `${kind === "search" ? "Search" : "Fetch"}: ${on[0]!.title}${on.length > 1 ? ` and ${on.length - 1} more` : ""}`;
  };
  return `${part("search", web.search)} · ${part("fetch", web.fetch)}`;
}

/** The warnings the Plugins tab's row shows for the saved orders. */
export const webWarnings = (web: WebSettingsView): string => [webWarning("search", web.search), webWarning("fetch", web.fetch)].filter(Boolean).join(" ");

/**
 * The Web search and fetch dialog (ADR 32, ADR 33): the search order and the fetch order, each
 * row with a switch and buttons to move it, the time limits, and one API key per vendor.
 */
export function WebEditor({
  settings,
  web,
  onSaved,
  onCancel,
  theme,
}: {
  settings: PluginSettingsView;
  web: WebSettingsView;
  onSaved: (settings: PluginSettingsView) => void;
  onCancel: () => void;
  theme: PluginTheme;
}) {
  const applyWeb = useRpc(webSettingsApplyRpc);
  const applyPlugin = useRpc(pluginSettingsApplyRpc);
  const [orders, setOrders] = useState<Record<WebKind, WebEntryView[]>>({
    search: web.search.map(({ id, enabled }) => ({ id, enabled })),
    fetch: web.fetch.map(({ id, enabled }) => ({ id, enabled })),
  });
  const [timeouts, setTimeouts] = useState<Partial<Record<WebTimeoutField, string>>>({});
  const [keys, setKeys] = useState<Record<string, KeyDraft>>({});
  const [count, setCount] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const font = fontSizes(theme);

  const rowOf = (kind: WebKind, id: string): WebRowView => web[kind].find((row) => row.id === id) ?? { id, enabled: false, registered: false, title: id };
  const draftRows = (kind: WebKind): WebRowView[] => orders[kind].map((entry) => ({ ...rowOf(kind, entry.id), enabled: entry.enabled }));

  const { limits } = web.timeouts;
  const timeoutText = (field: WebTimeoutField) => timeouts[field] ?? (web.timeouts.user[field] !== undefined ? secondsOf(web.timeouts.user[field]!) : "");
  const parsedTimeouts = TIMEOUT_FIELDS.map((spec) => ({ spec, result: parseSeconds(timeoutText(spec.field), limits.min, spec.total ? limits.maxTotal : limits.maxPerProvider) }));

  const countNs = settings.namespaces[COUNT_FIELD.ns];
  const countUser = countNs?.user[COUNT_FIELD.field];
  const countText = count ?? (typeof countUser === "number" ? String(countUser) : "");
  const countResult = parseWhole(countText, COUNT_FIELD.min, COUNT_FIELD.max);

  const keyFailures = web.keys.some((key) => webKeyView(key, keys[key.ref] ?? { kind: "untouched" }).failure !== undefined);
  const invalid = parsedTimeouts.some(({ result }) => !result.ok) || !countResult.ok || keyFailures;

  const save = async () => {
    if (invalid) return;
    const changes: WebSettingsChanges = { version: web.version };
    for (const kind of ["search", "fetch"] as const) {
      const saved = web[kind].map(({ id, enabled }) => ({ id, enabled }));
      if (!sameWebOrder(orders[kind], saved)) changes[kind] = orders[kind];
    }
    const timeoutChanges: Partial<Record<WebTimeoutField, number | null>> = {};
    for (const { spec, result } of parsedTimeouts) {
      if (!result.ok || timeouts[spec.field] === undefined) continue;
      if (result.value !== (web.timeouts.user[spec.field] ?? null)) timeoutChanges[spec.field] = result.value;
    }
    if (Object.keys(timeoutChanges).length > 0) changes.timeouts = timeoutChanges;
    const keyChanges = web.keys.flatMap((key): Array<{ ref: string; value: string | null }> => {
      const draft = keys[key.ref];
      if (draft?.kind === "typed") return [{ ref: key.ref, value: draft.text }];
      if (draft?.kind === "removal") return [{ ref: key.ref, value: null }];
      return [];
    });
    if (keyChanges.length > 0) changes.keys = keyChanges;
    const countOps = countNs && count !== undefined && countResult.ok ? fieldOps(countNs.user, { [COUNT_FIELD.field]: countResult.value }) : [];
    if (Object.keys(changes).length === 1 && countOps.length === 0) return onCancel();

    setSaving(true);
    setError(null);
    try {
      let next: PluginSettingsView | undefined;
      if (Object.keys(changes).length > 1) next = await applyWeb(changes);
      if (countNs && countOps.length > 0) next = await applyPlugin({ ns: COUNT_FIELD.ns, ops: countOps, version: countNs.version });
      onSaved(next!);
    } catch (cause) {
      setError(describeError(cause, "dsh did not accept these settings; they are left for you to correct."));
    } finally {
      setSaving(false);
    }
  };

  const orderList = (kind: WebKind) => {
    const rows = draftRows(kind);
    const warning = webWarning(kind, rows);
    const atDefault = sameWebOrder(orders[kind], web.defaults[kind]);
    return (
      <Field
        key={kind}
        label={kind === "search" ? "Search order" : "Fetch order"}
        info={ORDER_INFO[kind]}
        trailing={
          atDefault ? null : (
            <Button label="Restore default order" theme={theme} disabled={saving} onPress={() => setOrders({ ...orders, [kind]: web.defaults[kind].map((entry) => ({ ...entry })) })} />
          )
        }
        theme={theme}
      >
        <View style={{ gap: 4 }}>
          {rows.map((row, index) => {
            const status = webRowStatus(row);
            return (
              <View
                key={row.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingVertical: 6,
                  paddingHorizontal: 8,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                  opacity: row.registered ? 1 : 0.6,
                }}
              >
                <Toggle
                  label={`Use ${row.title} for ${kind}`}
                  value={row.enabled}
                  disabled={saving}
                  onValueChange={(enabled) => setOrders({ ...orders, [kind]: orders[kind].map((entry, at) => (at === index ? { ...entry, enabled } : entry)) })}
                  theme={theme}
                />
                <View style={{ flex: 1, gap: 1 }}>
                  <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font.base }}>
                    {row.title}
                  </Text>
                  {row.description ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: font.sm, lineHeight: leading(font.sm) }}>
                      {row.description}
                    </Text>
                  ) : null}
                  {status ? <Line text={status.text} tone={status.tone} theme={theme} /> : null}
                </View>
                <IconButton icon="ChevronUp" label={`Move ${row.title} up`} disabled={saving || index === 0} onPress={() => setOrders({ ...orders, [kind]: moveRow(orders[kind], index, -1) })} theme={theme} />
                <IconButton
                  icon="ChevronDown"
                  label={`Move ${row.title} down`}
                  disabled={saving || index === rows.length - 1}
                  onPress={() => setOrders({ ...orders, [kind]: moveRow(orders[kind], index, 1) })}
                  theme={theme}
                />
              </View>
            );
          })}
          {warning ? <Line text={warning} tone="notice" theme={theme} /> : null}
        </View>
      </Field>
    );
  };

  return (
    <View style={{ gap: 16 }}>
      {orderList("search")}
      {orderList("fetch")}

      <Field label="Time limits" info="Empty fields use the defaults, shown greyed out. A web provider that runs out of time is skipped, and the next one is asked." theme={theme}>
        <View style={{ gap: 10 }}>
          {parsedTimeouts.map(({ spec, result }) => (
            <Field
              key={spec.field}
              label={spec.label}
              hint={spec.hint}
              error={
                result.ok
                  ? undefined
                  : `Enter whole seconds from ${Math.ceil(limits.min / 1000)} to ${Math.floor((spec.total ? limits.maxTotal : limits.maxPerProvider) / 1000)}, or leave it empty for the default.`
              }
              theme={theme}
            >
              <TextBox
                label={spec.label}
                value={timeoutText(spec.field)}
                placeholder={secondsOf(web.timeouts.base[spec.field])}
                numeric="integer"
                invalid={!result.ok}
                disabled={saving}
                onChangeText={(value) => setTimeouts({ ...timeouts, [spec.field]: value })}
                onSubmit={() => void save()}
                theme={theme}
              />
            </Field>
          ))}
          {countNs ? (
            <Field
              label="Results per search (DeepSeek Search API)"
              hint="How many results each DeepSeek Search API search returns, from 1 to 50."
              error={countResult.ok ? undefined : "Enter a whole number from 1 to 50, or leave it empty for the default."}
              theme={theme}
            >
              <TextBox
                label="Results per search (DeepSeek Search API)"
                value={countText}
                placeholder={typeof countNs.base[COUNT_FIELD.field] === "number" ? String(countNs.base[COUNT_FIELD.field]) : "Default"}
                numeric="integer"
                invalid={!countResult.ok}
                disabled={saving}
                onChangeText={setCount}
                onSubmit={() => void save()}
                theme={theme}
              />
            </Field>
          ) : null}
        </View>
      </Field>

      <Field
        label="API keys"
        info="One key per vendor serves its keyed search and its keyed fetch. Keys are kept in dsh's credential store; a key in the environment or a .env file under the same name works too. DeepSeek's web providers use the DeepSeek API key on the Models tab."
        theme={theme}
      >
        <View style={{ gap: 10 }}>
          {web.credentialError ? <Line text={`The keys' states could not be read: ${web.credentialError}`} tone="error" theme={theme} /> : null}
          {web.keys.map((key) => {
            const draft = keys[key.ref] ?? { kind: "untouched" as const };
            return (
              <ApiKeyField
                key={key.ref}
                label={`${key.name} API key`}
                view={webKeyView(key, draft)}
                value={draft}
                onChange={(next) => setKeys({ ...keys, [key.ref]: next })}
                disabled={saving}
                theme={theme}
              />
            );
          })}
        </View>
      </Field>

      <Line text="Agents started after you save use the new settings. Saved keys are not shown again." theme={theme} />
      {error ? <Line text={error} tone="error" theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} disabled={saving} onPress={onCancel} />
        <Button label={saving ? "Saving…" : "Save"} tone="accent" theme={theme} disabled={saving || invalid} onPress={() => void save()} />
      </View>
    </View>
  );
}
