import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import {
  choiceReadiness,
  fieldOps,
  goalSettingsApplyRpc,
  systemPromptApplyRpc,
  systemPromptChanges,
  templateIssue,
  parseRoundLimit,
  parseWhole,
  pluginSettingsApplyRpc,
  pluginSettingsRpc,
  type PluginNamespaceView,
  type PluginOp,
  type PluginSettingsView,
  needsCredential,
  webWarning,
} from "../shared/plugin-settings";
import { Button } from "./controls";
import { Check, Field, Line, Segmented, TextBox } from "./models/kit";
import { describeError } from "./value";

const SECTION_INFO =
  "dsh's own plugins, configured as on dsh Web's Plugins page. dsh checks each change and writes it into the profile's settings file. Agents started after a change use it.";

/** dsh Web's names for the web providers dsh ships, which declare no title of their own. */
const PROVIDER_NAMES: Record<string, string> = {
  "deepseek-official": "DeepSeek server-side search",
  "deepseek-search-api": "DeepSeek Search API",
  "deepseek-fetch-api": "DeepSeek Fetch API",
  http: "Direct fetch",
};

const SEARCH_AUTO_HINT =
  "Follows the conversation's model: DeepSeek models use DeepSeek server-side search, which has no per-search charge; other models use DeepSeek Search API.";

type PluginId = "shell" | "agent-loop" | "web" | "subagent" | "goal" | "system-prompt";

const number = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const grouped = (value: number | undefined) => (value === undefined ? "—" : value.toLocaleString("en-US"));

/** The shell executor's namespace on this platform. */
const shellNs = (settings: PluginSettingsView) => (settings.namespaces["bash-sandbox"] ? "bash-sandbox" : settings.namespaces["pwsh-sandbox"] ? "pwsh-sandbox" : undefined);

function providerName(settings: PluginSettingsView, kind: "search" | "fetch", id: string | undefined): string {
  if (id === undefined) return "Automatic";
  const listed = settings.webProviders?.[kind].find((provider) => provider.id === id);
  return listed?.title ?? PROVIDER_NAMES[id] ?? id;
}

/**
 * dsh's built-in plugins, edited as on dsh Web's Plugins page (ADR 23): Shell, Agent loop, Web
 * search and fetch, Subagent, Goal, and the session log upload.
 */
export function PluginsTab({ theme, layout }: PluginSurfaceProps) {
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
      <View style={{ paddingBottom: 32 }}>
        <SettingsSection title="Built-in dsh plugins" info={SECTION_INFO}>
          <SettingsCard>
            {loadError ? (
              <SettingsAction label="dsh could not be asked" error={loadError} actionLabel="Retry" onPress={() => void load()} />
            ) : (
              <SettingsRow label="Asking dsh for its plugin settings…" />
            )}
          </SettingsCard>
        </SettingsSection>
      </View>
    );

  const ns = (id: string): PluginNamespaceView | undefined => settings.namespaces[id];
  const shell = shellNs(settings);
  const web = ns("web");
  const webWarnings = [webWarning("search", settings.webReady?.search), webWarning("fetch", settings.webReady?.fetch)].filter(Boolean).join(" ");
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
      description: "Choose the providers web search and web fetch use.",
      available: web !== undefined,
      summary: `Search: ${providerName(settings, "search", text(web?.value.searchProvider))} · Fetch: ${providerName(settings, "fetch", text(web?.value.fetchProvider))}`,
      ...(webWarnings ? { warning: webWarnings } : {}),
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
    {
      id: "system-prompt",
      label: "System prompt",
      description: "Change the persona text around dsh's own guidance.",
      available: settings.systemPrompt.available,
      summary: systemPromptSummary(settings),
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
    <View style={{ gap: layout.compact ? 20 : 28, paddingBottom: 40 }}>
      <SettingsSection title="Built-in dsh plugins" info={SECTION_INFO}>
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
            {open === "system-prompt" ? (
              <SystemPromptEditor
                settings={settings}
                onSaved={(next) => {
                  setSettings(next);
                  setOpen(null);
                  toast.show("System prompt saved. Agents started from now on use it.", { variant: "success" });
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
                toast.show(`${title} saved. Agents started from now on use it.`, { variant: "success" });
              }}
              onCancel={() => setOpen(null)}
              theme={theme}
            />
            )}
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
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
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fields: WholeField[] =
    id === "goal"
      ? [{ ns: "goal", field: "defaultMaxGoalRounds", label: "Round limit", hint: `New goals stop after this many rounds. dsh's default is ${settings.goal.base}; a goal keeps the limit it started with.`, min: 1 }]
      : id === "web"
        ? [{ ns: "web-deepseek-api", field: "count", label: "Results per search (DeepSeek Search API)", hint: "How many results each search returns, from 1 to 50.", min: 1, max: 50 }].filter(
            (field) => settings.namespaces[field.ns] !== undefined,
          )
        : (WHOLE_FIELDS[id]?.(settings) ?? []);

  const userOf = (field: WholeField): unknown => (field.ns === "goal" ? settings.goal.custom : settings.namespaces[field.ns]?.user[field.field]);
  const baseOf = (field: WholeField): unknown => (field.ns === "goal" ? settings.goal.base : settings.namespaces[field.ns]?.base[field.field]);
  const key = (field: WholeField) => `${field.ns}:${field.field}`;
  const textOf = (field: WholeField) => drafts[key(field)] ?? (typeof userOf(field) === "number" ? String(userOf(field)) : "");
  const parsed = fields.map((field) => ({ field, result: parseWhole(textOf(field), field.min, field.max) }));
  const invalid = parsed.some(({ result }) => !result.ok);

  const web = settings.namespaces.web;
  const select = (kind: "search" | "fetch"): ReactNode => {
    const field = kind === "search" ? "searchProvider" : "fetchProvider";
    const listed = settings.webProviders?.[kind] ?? [];
    const current = choices[field] ?? text(web?.value[field]) ?? "";
    const chosen = listed.find((provider) => provider.id === current);
    const hint = current === "" ? (kind === "search" ? SEARCH_AUTO_HINT : "dsh picks the one usable fetch provider.") : chosen?.description;
    // dsh offers the tool only while the chosen provider can authenticate (ADR 24).
    const warning = webWarning(kind, choiceReadiness(kind, current, listed));
    const label = kind === "search" ? "Web search provider" : "Web fetch provider";
    return (
      <View key={field} style={{ gap: 4 }}>
        <Field label={label} hint={hint} theme={theme}>
          <Segmented
            label={label}
            value={current}
            disabled={saving}
            options={[
              ...(kind === "search" || current === "" ? [{ value: "", label: "Automatic" }] : []),
              ...listed.map((provider) => ({
                value: provider.id,
                label: `${provider.title ?? PROVIDER_NAMES[provider.id] ?? provider.id}${needsCredential(provider) ? " (needs a key)" : ""}`,
              })),
              ...(current !== "" && !chosen ? [{ value: current, label: `${current} (not loaded)` }] : []),
            ]}
            onChange={(value) => setChoices({ ...choices, [field]: value })}
            theme={theme}
          />
        </Field>
        {warning ? <Line text={warning} tone="notice" theme={theme} /> : null}
      </View>
    );
  };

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
      if (id === "web" && web) {
        const draft: Record<string, unknown> = {};
        for (const field of ["searchProvider", "fetchProvider"] as const) {
          const choice = choices[field];
          if (choice === undefined) continue;
          // The inherited choice, or Automatic, is stored as no setting of the user's own.
          draft[field] = choice === "" || choice === text(web.base[field]) ? null : choice;
        }
        byNs.set("web", { ...byNs.get("web"), ...draft });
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
      {id === "web" ? (
        <>
          {select("search")}
          {select("fetch")}
        </>
      ) : null}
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

/** The System prompt row's summary: what differs from the defaults. */
function systemPromptSummary(settings: PluginSettingsView): string {
  const { value, custom } = settings.systemPrompt;
  const parts = [
    custom.includes("personaPrefix") ? "custom prefix" : "default prefix",
    value.personaSuffix.trim() === "" ? "no suffix" : "custom suffix",
    value.includeHarnessIdentity ? undefined : "no identity line",
    value.includeRuntimeContext ? undefined : "no runtime context",
  ].filter(Boolean);
  return parts.join(" · ");
}

/**
 * The persona text before and after dsh's own guidance, and the identity line and runtime context
 * switches of dsh's system prompt (ADR 25). dsh's guidance itself and the tool descriptions are
 * fixed; Paseo's System prompt and agent profiles add their instructions separately.
 */
function SystemPromptEditor({
  settings,
  onSaved,
  onCancel,
  theme,
}: {
  settings: PluginSettingsView;
  onSaved: (settings: PluginSettingsView) => void;
  onCancel: () => void;
  theme: PluginTheme;
}) {
  const apply = useRpc(systemPromptApplyRpc);
  const { value, base, variables, version } = settings.systemPrompt;
  const [draft, setDraft] = useState({ ...value });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const references = variables.map((variable) => `{{${variable}}}`).join(" and ");
  const issues = { personaPrefix: templateIssue(draft.personaPrefix, variables), personaSuffix: templateIssue(draft.personaSuffix, variables) };
  const invalid = issues.personaPrefix !== undefined || issues.personaSuffix !== undefined;

  const save = async () => {
    if (invalid) return;
    const changes = systemPromptChanges(value, base, draft);
    if (Object.keys(changes).length === 0) return onCancel();
    setSaving(true);
    setError(null);
    try {
      onSaved(await apply({ changes, version }));
    } catch (cause) {
      setError(describeError(cause, "dsh did not accept the system prompt settings."));
    } finally {
      setSaving(false);
    }
  };

  const textField = (field: "personaPrefix" | "personaSuffix", label: string, hint: string) => (
    <Field
      label={label}
      hint={hint}
      error={issues[field]}
      trailing={
        draft[field] !== base[field] ? <Button label="Reset to default" theme={theme} disabled={saving} onPress={() => setDraft({ ...draft, [field]: base[field] })} /> : null
      }
      theme={theme}
    >
      <TextBox
        label={label}
        value={draft[field]}
        multiline
        placeholder={field === "personaSuffix" ? "Nothing is added after dsh's guidance." : "No persona text."}
        invalid={issues[field] !== undefined}
        disabled={saving}
        onChangeText={(text) => setDraft({ ...draft, [field]: text })}
        theme={theme}
      />
    </Field>
  );

  return (
    <View style={{ gap: 14 }}>
      {textField(
        "personaPrefix",
        "Persona prefix",
        `Opens the prompt, before dsh's own guidance. ${references} stand for the conversation's model and provider.`,
      )}
      {textField("personaSuffix", "Persona suffix", `Follows dsh's own guidance. ${references} work here too.`)}
      <Field label="Also include" theme={theme}>
        <View style={{ gap: 6 }}>
          <Check
            label={'The identity line "You are an AI agent powered by DeepSeek Harness."'}
            checked={draft.includeHarnessIdentity}
            disabled={saving}
            onToggle={() => setDraft({ ...draft, includeHarnessIdentity: !draft.includeHarnessIdentity })}
            theme={theme}
          />
          <Check
            label="Runtime context, such as the working directory and date, in the conversation history"
            checked={draft.includeRuntimeContext}
            disabled={saving}
            onToggle={() => setDraft({ ...draft, includeRuntimeContext: !draft.includeRuntimeContext })}
            theme={theme}
          />
        </View>
      </Field>
      <Line
        text="dsh's own guidance and the tool descriptions stay as they are. To add instructions for every agent, Paseo's Settings → Tools & prompts → System prompt also reaches paseo-harness agents. The Trajectory view shows the whole prompt an agent received."
        theme={theme}
      />
      {error ? <Line text={error} tone="error" theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} disabled={saving} onPress={onCancel} />
        <Button label={saving ? "Saving…" : "Save"} tone="accent" theme={theme} disabled={saving || invalid} onPress={() => void save()} />
      </View>
    </View>
  );
}
