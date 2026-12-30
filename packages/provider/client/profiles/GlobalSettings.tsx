import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  GLOBAL_INSTRUCTIONS_MAX_BYTES,
  globalInstructionsApplyRpc,
  globalInstructionsProblem,
  globalInstructionsRpc,
  type GlobalInstructionsView,
} from "../../shared/instructions";
import { utf8ByteLength } from "../../shared/memory-rules";
import { pluginSettingsRpc, systemPromptApplyRpc, systemPromptChanges, templateIssue, type PluginSettingsView } from "../../shared/plugin-settings";
import { Button } from "../controls";
import { Check, Field, Line, MONO, TextBox } from "../models/kit";
import { Section } from "../section";
import { fontSizes, leading } from "../typography";
import { describeError } from "../value";

const INFO =
  "What every Harness profile starts from. The models, API keys, Model Routers, memory, and built-in tools on the other tabs are the same in every profile too.";

/** The prompt and instructions that reach every Harness profile (ADR 25, ADR 45, ADR 65). */
export function GlobalSettings({ theme }: { theme: PluginTheme }) {
  return (
    <Section title="Global settings" info={INFO}>
      <SettingsCard>
        <SystemPromptRow theme={theme} />
        <GlobalInstructionsRow theme={theme} />
      </SettingsCard>
    </Section>
  );
}

function SystemPromptRow({ theme }: { theme: PluginTheme }) {
  const read = useRpc(pluginSettingsRpc);
  const toast = useToast();
  const [settings, setSettings] = useState<PluginSettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setSettings(await read({}));
    } catch (cause) {
      setLoadError(describeError(cause, "dsh could not be asked for its system prompt."));
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  if (settings === null)
    return loadError ? <SettingsAction label="System prompt" error={loadError} actionLabel="Retry" onPress={() => void load()} /> : <SettingsRow label="Asking dsh for its system prompt…" />;
  const { available } = settings.systemPrompt;
  return (
    <>
      <SettingsRow
        label="System prompt"
        hint={`The persona text around dsh's own guidance. A profile can add to it or replace it. ${available ? `Now: ${systemPromptSummary(settings)}.` : "dsh does not load this plugin."}`}
      >
        <Button label="Edit" theme={theme} disabled={!available} onPress={() => setOpen(true)} />
      </SettingsRow>
      {open ? (
        <Modal title="System prompt" open onOpenChange={(next) => !next && setOpen(false)}>
          <Modal.Content>
            <SystemPromptEditor
              settings={settings}
              onSaved={(next) => {
                setSettings(next);
                setOpen(false);
                toast.show("System prompt saved. Running and new agents use it from their next request.", { variant: "success" });
              }}
              onCancel={() => setOpen(false)}
              theme={theme}
            />
          </Modal.Content>
        </Modal>
      ) : null}
    </>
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

/** How the global AGENTS.md row summarizes the file. */
function instructionsSummary(view: GlobalInstructionsView): string {
  if (!view.exists) return "none yet";
  if (view.content.trim() === "") return "empty";
  const lines = view.content.replace(/\r\n?/gu, "\n").replace(/\n+$/u, "").split("\n").length;
  return `${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"} · ${view.bytes.toLocaleString("en-US")} bytes`;
}

/** The Global AGENTS.md row and its editor (ADR 45). */
function GlobalInstructionsRow({ theme }: { theme: PluginTheme }) {
  const read = useRpc(globalInstructionsRpc);
  const toast = useToast();
  const [view, setView] = useState<GlobalInstructionsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setView(await read({}));
    } catch (cause) {
      setLoadError(describeError(cause, "Global AGENTS.md could not be read."));
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = async () => {
    try {
      setView(await read({}));
      setOpen(true);
    } catch (cause) {
      toast.error(describeError(cause, "Global AGENTS.md could not be read."));
    }
  };

  return (
    <>
      {view === null ? (
        loadError ? (
          <SettingsAction label="Global AGENTS.md" error={loadError} actionLabel="Retry" onPress={() => void load()} />
        ) : (
          <SettingsRow label="Reading the Harness Home's AGENTS.md…" />
        )
      ) : (
        <SettingsRow
          label="Global AGENTS.md"
          hint={`Instructions dsh adds to every paseo-harness agent, before each project's own AGENTS.md. Now: ${instructionsSummary(view)}.`}
          error={view.bytes > view.maxBytes ? "This file is over dsh's 65,536-byte user-global instruction budget, so dsh does not give all of it to agents." : null}
        >
          <Button label="Edit" theme={theme} onPress={() => void openEditor()} />
        </SettingsRow>
      )}
      {open && view !== null ? (
        <Modal title="Global AGENTS.md" open onOpenChange={(next) => !next && setOpen(false)}>
          <Modal.Content>
            <GlobalInstructionsEditor
              state={view}
              onSaved={(next) => {
                setView(next);
                setOpen(false);
                toast.show(
                  next.exists ? "Global AGENTS.md saved. Agents use it from their next request." : "Global AGENTS.md removed. Agents stop receiving it from their next request.",
                  { variant: "success" },
                );
              }}
              onCancel={() => setOpen(false)}
              theme={theme}
            />
          </Modal.Content>
        </Modal>
      ) : null}
    </>
  );
}

/** The global AGENTS.md editor: one multiline text, its byte budget, and the current file path. */
function GlobalInstructionsEditor({
  state,
  onSaved,
  onCancel,
  theme,
}: {
  state: GlobalInstructionsView;
  onSaved: (state: GlobalInstructionsView) => void;
  onCancel: () => void;
  theme: PluginTheme;
}) {
  const apply = useRpc(globalInstructionsApplyRpc);
  const [draft, setDraft] = useState(state.content);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bytes = utf8ByteLength(draft);
  const problem = globalInstructionsProblem(draft);
  const invalid = problem !== undefined;
  const font = fontSizes(theme);

  const save = async () => {
    if (invalid) return;
    if (draft === state.content) return onCancel();
    setSaving(true);
    setError(null);
    try {
      onSaved(await apply({ content: draft, expectedRevision: state.revision }));
    } catch (cause) {
      setError(describeError(cause, "Global AGENTS.md could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: font.sm, paddingHorizontal: 4 }}>File</Text>
        <Text selectable style={{ color: theme.colors.foreground, fontFamily: MONO, fontSize: font.code, lineHeight: leading(font.code), paddingHorizontal: 4 }}>
          {state.path}
        </Text>
      </View>
      <Field
        label="Instructions"
        hint="dsh adds it to every paseo-harness agent, alongside each project's own AGENTS.md. Paseo's System prompt and agent profiles reach agents too. Agents use the saved text from their next request. Leave it empty and save to remove the file."
        error={problem}
        theme={theme}
      >
        <TextBox
          label="Global AGENTS.md"
          value={draft}
          multiline
          minHeight={260}
          placeholder="Instructions for every paseo-harness agent."
          invalid={invalid}
          disabled={saving}
          onChangeText={setDraft}
          theme={theme}
        />
      </Field>
      <Line
        text={`${bytes.toLocaleString("en-US")} / ${GLOBAL_INSTRUCTIONS_MAX_BYTES.toLocaleString("en-US")} bytes`}
        tone={invalid ? "error" : "muted"}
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
