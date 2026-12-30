import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import {
  fieldOps,
  goalSettingsApplyRpc,
  parseWhole,
  pluginSettingsApplyRpc,
  pluginSettingsRpc,
  type PluginNamespaceView,
  type PluginOp,
  type PluginSettingsView,
} from "../shared/plugin-settings";
import { Button } from "./controls";
import { Field, Line, TextBox } from "./models/kit";
import { describeError } from "./value";
import { WebEditor, webSummary, webWarnings } from "./web-editor";

const SECTION_INFO =
  "The tools and limits of dsh's own plugins, configured as on dsh Web's Plugins page. They apply to every Harness profile. dsh checks each change and writes it into its settings file. Running agents pick up volatile settings on their next request; subagent limits apply to agents started afterwards.";

type PluginId = "shell" | "agent-loop" | "web" | "subagent" | "goal";

const number = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const grouped = (value: number | undefined) => (value === undefined ? "—" : value.toLocaleString("en-US"));

/** The shell executor's namespace on this platform. */
const shellNs = (settings: PluginSettingsView) => (settings.namespaces["bash-sandbox"] ? "bash-sandbox" : settings.namespaces["pwsh-sandbox"] ? "pwsh-sandbox" : undefined);

/**
 * dsh's built-in plugins, edited as on dsh Web's Plugins page (ADR 23): Shell, Agent loop, Web
 * search and fetch, Subagent, Goal, and the session log upload. Plugins the user adds are on the
 * Harness profiles tab (ADR 65).
 */
export function BuiltInToolsTab({ theme, layout }: PluginSurfaceProps) {
  return (
    <View style={{ gap: layout.compact ? 20 : 28, paddingBottom: 40 }}>
      <BuiltInPluginsSection theme={theme} />
    </View>
  );
}

function BuiltInPluginsSection({ theme }: { theme: PluginTheme }) {
  const read = useRpc(pluginSettingsRpc);
  const apply = useRpc(pluginSettingsApplyRpc);
  const toast = useToast();
  const [settings, setSettings] = useState<PluginSettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<PluginId | null>(null);
  const [switching, setSwitching] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setSettings(await read({}));
    } catch (cause) {
      setLoadError(describeError(cause, "dsh could not be asked for its plugin settings."));
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  if (settings === null)
    return (
      <SettingsSection title="Built-in tools" info={SECTION_INFO}>
        <SettingsCard>
          {loadError ? (
            <SettingsAction label="dsh could not be asked" error={loadError} actionLabel="Retry" onPress={() => void load()} />
          ) : (
            <SettingsRow label="Asking dsh for its plugin settings…" />
          )}
        </SettingsCard>
      </SettingsSection>
    );

  const ns = (id: string): PluginNamespaceView | undefined => settings.namespaces[id];
  const shell = shellNs(settings);
  const web = settings.web;
  const webWarning = web ? webWarnings(web) : "";
  const rows: Array<{ id: PluginId; label: string; description: string; summary?: string; warning?: string; available: boolean }> = [
    {
      id: "shell",
      label: "Shell",
      description: "Limit how long each command may run and how much it may output.",
      available: shell !== undefined,
      ...(shell
        ? { summary: `Timeout ${grouped(number(ns(shell)?.value.timeoutMs))} ms · Output ${grouped(number(ns(shell)?.value.maxOutputBytes))} bytes per stream` }
        : {}),
    },
    {
      id: "agent-loop",
      label: "Agent loop",
      description: "Control how the Agent dispatches tool calls.",
      available: ns("agent-loop") !== undefined,
      summary: `${grouped(number(ns("agent-loop")?.value.maxParallelToolCalls))} parallel tool calls`,
    },
    {
      id: "web",
      label: "Web search and fetch",
      description: "Choose the web providers web search and web fetch use, in order, and their API keys.",
      available: web !== undefined,
      ...(web ? { summary: webSummary(web) } : {}),
      ...(webWarning ? { warning: webWarning } : {}),
    },
    {
      id: "subagent",
      label: "Subagent",
      description: "Set Subagent recursion depth and count.",
      available: ns("subagent") !== undefined,
      summary: `Depth ${grouped(number(ns("subagent")?.value.maxDepth))} · ${grouped(number(ns("subagent")?.value.maxActiveSubagents))} at once`,
    },
    {
      id: "goal",
      label: "Goal",
      description: "Stop a goal that does not finish.",
      available: settings.goal.available,
      summary: `${grouped(settings.goal.value)} rounds per goal`,
    },
  ];

  const sessionLog = ns("session-log-deepseek");
  const toggleSessionLog = async (enabled: boolean) => {
    if (!sessionLog || switching) return;
    setSwitching(true);
    try {
      const ops: PluginOp[] = sessionLog.base.enabled === enabled ? (sessionLog.user.enabled !== undefined ? [{ op: "unset", path: ["enabled"] }] : []) : [{ op: "set", path: ["enabled"], value: enabled }];
      setSettings(await apply({ ns: "session-log-deepseek", ops, version: sessionLog.version }));
      toast.show(enabled ? "Session logs are uploaded with official model API requests." : "Session logs are no longer uploaded.", { variant: "success" });
    } catch (cause) {
      toast.error(describeError(cause, "The preference could not be saved."));
    } finally {
      setSwitching(false);
    }
  };

  const title = rows.find((row) => row.id === open)?.label ?? "";
  return (
    <>
      <SettingsSection title="Built-in tools" info={SECTION_INFO}>
        <SettingsCard>
          {rows.map((row) => (
            <SettingsRow
              key={row.id}
              label={row.label}
              error={row.available ? (row.warning ?? null) : null}
              hint={row.available ? `${row.description}${row.summary ? ` Now: ${row.summary}.` : ""}` : `${row.description} dsh does not load this plugin in the profile.`}
            >
              <Button label="Edit" theme={theme} disabled={!row.available} onPress={() => setOpen(row.id)} />
            </SettingsRow>
          ))}
          {sessionLog ? (
            <SettingsSwitch
              label="Upload Session Log when using the official model API"
              hint="Help improve DeepSeek models and products. Applies to the official DeepSeek API only."
              value={sessionLog.value.enabled === true}
              disabled={switching}
              onValueChange={(value) => void toggleSessionLog(value)}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      {open !== null ? (
        <Modal title={title} open onOpenChange={(next) => !next && setOpen(null)}>
          <Modal.Content>
            {open === "web" && web ? (
              <WebEditor
                settings={settings}
                web={web}
                onSaved={(next) => {
                  setSettings(next);
                  setOpen(null);
                  toast.show("Web search and fetch saved. Running and new agents use it from their next request.", { variant: "success" });
                }}
                onCancel={() => setOpen(null)}
                theme={theme}
              />
            ) : (
            <PluginEditor
              id={open}
              settings={settings}
              onSaved={(next) => {
                setSettings(next);
                setOpen(null);
                toast.show(
                  `${title} saved. ${open === "subagent" || open === "goal" ? "Agents started from now on use it." : "Running and new agents use it from their next request."}`,
                  { variant: "success" },
                );
              }}
              onCancel={() => setOpen(null)}
              theme={theme}
            />
            )}
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}

/** A whole-number field: empty means the default, shown as the placeholder. */
interface WholeField {
  ns: string;
  field: string;
  label: string;
  hint: string;
  min: number;
  max?: number;
}

const WHOLE_FIELDS: Partial<Record<PluginId, (settings: PluginSettingsView) => WholeField[]>> = {
  shell: (settings) => {
    const ns = shellNs(settings)!;
    return [
      { ns, field: "timeoutMs", label: "Command timeout (ms)", hint: "How long one command may run before it is terminated.", min: 1 },
      { ns, field: "maxOutputBytes", label: "Output cap per stream (bytes)", hint: "Output beyond this spills to a temporary file rather than being lost.", min: 1 },
    ];
  },
  "agent-loop": () => [
    { ns: "agent-loop", field: "maxParallelToolCalls", label: "Parallel tool calls", hint: "Upper bound on parallel-safe calls running at once within one step.", min: 1 },
  ],
  subagent: () => [
    {
      ns: "subagent",
      field: "maxDepth",
      label: "Maximum recursion depth",
      hint: "How many levels of Subagents an Agent can create. 0 turns Subagents off; 1 lets only the main Agent create them.",
      min: 0,
    },
    {
      ns: "subagent",
      field: "maxActiveSubagents",
      label: "Subagent parallelism limit",
      hint: "Running Subagents under the same main Agent, across all levels; the main Agent is not counted. New ones are refused at the limit.",
      min: 1,
    },
  ],
};

function PluginEditor({
  id,
  settings,
  onSaved,
  onCancel,
  theme,
}: {
  id: PluginId;
  settings: PluginSettingsView;
  onSaved: (settings: PluginSettingsView) => void;
  onCancel: () => void;
  theme: PluginTheme;
}) {
  const apply = useRpc(pluginSettingsApplyRpc);
  const applyGoal = useRpc(goalSettingsApplyRpc);
  const read = useRpc(pluginSettingsRpc);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fields: WholeField[] =
    id === "goal"
      ? [{ ns: "goal", field: "defaultMaxGoalRounds", label: "Round limit", hint: `New goals stop after this many rounds. dsh's default is ${settings.goal.base}; a goal keeps the limit it started with.`, min: 1 }]
      : (WHOLE_FIELDS[id]?.(settings) ?? []);

  const userOf = (field: WholeField): unknown => (field.ns === "goal" ? settings.goal.custom : settings.namespaces[field.ns]?.user[field.field]);
  const baseOf = (field: WholeField): unknown => (field.ns === "goal" ? settings.goal.base : settings.namespaces[field.ns]?.base[field.field]);
  const key = (field: WholeField) => `${field.ns}:${field.field}`;
  const textOf = (field: WholeField) => drafts[key(field)] ?? (typeof userOf(field) === "number" ? String(userOf(field)) : "");
  const parsed = fields.map((field) => ({ field, result: parseWhole(textOf(field), field.min, field.max) }));
  const invalid = parsed.some(({ result }) => !result.ok);

  const save = async () => {
    if (invalid) return;
    setSaving(true);
    setError(null);
    try {
      let next: PluginSettingsView | undefined;
      const byNs = new Map<string, Record<string, unknown>>();
      for (const { field, result } of parsed) {
        if (!result.ok) continue;
        if (drafts[key(field)] === undefined) continue;
        byNs.set(field.ns, { ...byNs.get(field.ns), [field.field]: result.value });
      }
      for (const [ns, draft] of byNs) {
        if (ns === "goal") {
          const value = draft.defaultMaxGoalRounds as number | null;
          if (value !== (settings.goal.custom ?? null)) await applyGoal({ maxRounds: value, version: settings.goal.version });
          continue;
        }
        const state = settings.namespaces[ns];
        if (state === undefined) continue;
        const ops = fieldOps(state.user, draft);
        if (ops.length > 0) next = await apply({ ns, ops, version: state.version });
      }
      onSaved(next && !byNs.has("goal") ? next : await read({}));
    } catch (cause) {
      setError(describeError(cause, "dsh did not accept these values; they are left for you to correct."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      {parsed.map(({ field, result }) => (
        <Field key={key(field)} label={field.label} hint={field.hint} error={result.ok ? undefined : `Enter a whole number${field.max ? ` from ${field.min} to ${field.max}` : ` of ${field.min} or more`}, or leave it empty for the default.`} theme={theme}>
          <TextBox
            label={field.label}
            value={textOf(field)}
            placeholder={typeof baseOf(field) === "number" ? String(baseOf(field)) : "Default"}
            numeric="integer"
            invalid={!result.ok}
            disabled={saving}
            onChangeText={(value) => setDrafts({ ...drafts, [key(field)]: value })}
            onSubmit={() => void save()}
            theme={theme}
          />
        </Field>
      ))}
      <Line text="Leave a field empty for its default, shown greyed out. Agents started after you save use the new values." theme={theme} />
      {error ? <Line text={error} tone="error" theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} disabled={saving} onPress={onCancel} />
        <Button label={saving ? "Saving…" : "Save"} tone="accent" theme={theme} disabled={saving || invalid} onPress={() => void save()} />
      </View>
    </View>
  );
}

