import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { templateIssue } from "../../shared/plugin-settings";
import { DEFAULT_PROFILE_ID, looksSecret, PROMPT_VARIABLES, type PromptMode } from "../../shared/profile-rules";
import { profileAgentsRpc, profileCreateRpc, profileDetailRpc, profileEditRpc, profileRemoveRpc, type ProfileDetail } from "../../shared/profiles";
import { Button } from "../controls";
import { Field, IconButton, Line, Segmented, TextBox } from "../models/kit";
import { describeError } from "../value";
import { envFromRows, envRows, promptSummary } from "./view";

type Dialog = "details" | "prompt" | "env" | "duplicate" | "delete";
const TITLES: Record<Dialog, string> = { details: "Name and description", prompt: "System prompt", env: "Environment variables", duplicate: "Duplicate the profile", delete: "Delete the profile" };

/** What one Harness profile holds besides its dsh plugins and Skills (ADR 65). */
export function ProfileSettings({ id, onSelect, theme }: { id: string; onSelect: (id: string) => void; theme: PluginTheme }) {
  const read = useRpc(profileDetailRpc);
  const toast = useToast();
  const [profile, setProfile] = useState<ProfileDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await read({ id });
      setProfile(next);
      return true;
    } catch (cause) {
      setLoadError(describeError(cause, "The profile could not be read."));
      return false;
    }
  }, [read, id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (profile === null)
    return (
      <SettingsSection title="Profile settings">
        <SettingsCard>
          {loadError ? <SettingsAction label="The profile could not be read" error={loadError} actionLabel="Retry" onPress={() => void load()} /> : <SettingsRow label="Reading the profile…" />}
        </SettingsCard>
      </SettingsSection>
    );

  // Another window may have changed the profile since, so each editor starts from what is saved.
  const open = async (next: Dialog) => {
    if (await load()) setDialog(next);
  };
  const saved = (next: ProfileDetail, message: string) => {
    setProfile(next);
    setDialog(null);
    toast.show(message, { variant: "success" });
  };
  const variables = Object.keys(profile.env);
  const isDefault = profile.id === DEFAULT_PROFILE_ID;
  const editor = { profile, onSaved: saved, onCancel: () => setDialog(null), theme };
  return (
    <>
      <SettingsSection title="Profile settings">
        <SettingsCard>
          <SettingsRow label="Name and description" hint={`${profile.name}${profile.description === "" ? "" : ` · ${profile.description}`}`}>
            <Button label="Edit" theme={theme} onPress={() => void open("details")} />
          </SettingsRow>
          <SettingsRow label="System prompt" hint={`The persona text around dsh's own guidance. Now: ${promptSummary(profile.prompt)}.`}>
            <Button label="Edit" theme={theme} onPress={() => void open("prompt")} />
          </SettingsRow>
          <SettingsRow label="Environment variables" hint={variables.length === 0 ? "Set for the profile's agents, for dsh plugins and Skills that read them. None yet." : `Set for the profile's agents: ${variables.join(", ")}.`}>
            <Button label="Edit" theme={theme} onPress={() => void open("env")} />
          </SettingsRow>
          <SettingsRow label="Duplicate" hint="Makes a new profile with this one's plugins, settings, and Skills. The two are independent afterwards.">
            <Button label="Duplicate" theme={theme} onPress={() => setDialog("duplicate")} />
          </SettingsRow>
          {isDefault ? null : (
            <SettingsRow label="Delete" hint="Agents that use this profile open in default from then on.">
              <Button label="Delete" tone="danger" theme={theme} onPress={() => setDialog("delete")} />
            </SettingsRow>
          )}
        </SettingsCard>
        {loadError ? <Line text={loadError} tone="error" theme={theme} /> : null}
      </SettingsSection>
      {dialog === null ? null : (
        <Modal title={TITLES[dialog]} open onOpenChange={(next) => !next && setDialog(null)}>
          <Modal.Content>
            {dialog === "details" ? (
              <DetailsEditor {...editor} />
            ) : dialog === "prompt" ? (
              <PromptEditor {...editor} />
            ) : dialog === "env" ? (
              <EnvEditor {...editor} />
            ) : dialog === "duplicate" ? (
              <NewProfile
                from={profile}
                onCreated={(created) => {
                  setDialog(null);
                  onSelect(created);
                }}
                onCancel={() => setDialog(null)}
                theme={theme}
              />
            ) : (
              <DeleteProfile
                profile={profile}
                onDeleted={() => {
                  setDialog(null);
                  onSelect(DEFAULT_PROFILE_ID);
                }}
                onCancel={() => setDialog(null)}
                theme={theme}
              />
            )}
          </Modal.Content>
        </Modal>
      )}
    </>
  );
}

/** The error line and the two buttons every dialog of the tab ends with. */
export function DialogActions({
  error,
  action,
  busy,
  disabled = false,
  danger = false,
  onCancel,
  onAction,
  theme,
}: {
  error: string | null;
  action: string;
  /** What the action button says while it works, or false. */
  busy: string | false;
  disabled?: boolean;
  danger?: boolean;
  onCancel: () => void;
  onAction: () => void;
  theme: PluginTheme;
}) {
  return (
    <>
      {error ? <Line text={error} tone="error" theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} disabled={busy !== false} onPress={onCancel} />
        <Button label={busy === false ? action : busy} tone={danger ? "danger" : "accent"} theme={theme} disabled={busy !== false || disabled} onPress={onAction} />
      </View>
    </>
  );
}

/** Runs a dialog's request, keeping what the user typed when it fails. */
function useSubmit(fallback: string): { busy: boolean; error: string | null; submit: (task: () => Promise<void>) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(describeError(cause, fallback));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

interface EditorProps {
  profile: ProfileDetail;
  onSaved: (profile: ProfileDetail, message: string) => void;
  onCancel: () => void;
  theme: PluginTheme;
}

const DESCRIPTION_HINT = "What the profile is for. The composer shows it, and agents read it when they choose a profile for a subagent.";

function DetailsEditor({ profile, onSaved, onCancel, theme }: EditorProps) {
  const edit = useRpc(profileEditRpc);
  const [name, setName] = useState(profile.name);
  const [description, setDescription] = useState(profile.description);
  const { busy, error, submit } = useSubmit("The profile could not be saved.");
  const isDefault = profile.id === DEFAULT_PROFILE_ID;
  const save = () => submit(async () => onSaved(await edit({ id: profile.id, version: profile.version, name, description }), "Profile saved."));
  return (
    <View style={{ gap: 14 }}>
      <Field label="Name" hint={isDefault ? "The default profile keeps its name." : "Agents keep their profile when its name changes."} theme={theme}>
        <TextBox label="Name" value={name} disabled={busy || isDefault} onChangeText={setName} onSubmit={() => void save()} theme={theme} />
      </Field>
      <Field label="Description" hint={DESCRIPTION_HINT} theme={theme}>
        <TextBox label="Description" value={description} placeholder="Optional" disabled={busy} onChangeText={setDescription} onSubmit={() => void save()} theme={theme} />
      </Field>
      <DialogActions error={error} action="Save" busy={busy && "Saving…"} onCancel={onCancel} onAction={() => void save()} theme={theme} />
    </View>
  );
}

const MODES: ReadonlyArray<{ value: PromptMode; label: string }> = [
  { value: "inherit", label: "As in Global" },
  { value: "append", label: "Add to Global" },
  { value: "replace", label: "Replace" },
];

function PromptEditor({ profile, onSaved, onCancel, theme }: EditorProps) {
  const edit = useRpc(profileEditRpc);
  const [draft, setDraft] = useState(profile.prompt);
  const { busy, error, submit } = useSubmit("The system prompt could not be saved.");
  const issueOf = (part: keyof typeof draft) => (draft[part].mode === "inherit" ? undefined : templateIssue(draft[part].text, PROMPT_VARIABLES));
  const invalid = issueOf("prefix") !== undefined || issueOf("suffix") !== undefined;
  const save = () => submit(async () => onSaved(await edit({ id: profile.id, version: profile.version, prompt: draft }), "System prompt saved. Running and new agents use it from their next request."));
  const part = (key: keyof typeof draft, label: string, hint: string) => {
    const { mode, text } = draft[key];
    return (
      <Field label={label} hint={hint} error={issueOf(key)} theme={theme}>
        <View style={{ gap: 8 }}>
          <Segmented label={label} options={MODES} value={mode} disabled={busy} onChange={(next) => setDraft({ ...draft, [key]: { mode: next, text } })} theme={theme} />
          {mode === "inherit" ? null : (
            <TextBox
              label={`${label} text`}
              value={text}
              multiline
              placeholder={mode === "append" ? "Text after Global's." : "Text in place of Global's. Empty means none."}
              invalid={issueOf(key) !== undefined}
              disabled={busy}
              onChangeText={(next) => setDraft({ ...draft, [key]: { mode, text: next } })}
              theme={theme}
            />
          )}
        </View>
      </Field>
    );
  };
  return (
    <View style={{ gap: 18 }}>
      {part("prefix", "Persona prefix", `Opens the prompt, before dsh's own guidance. ${PROMPT_VARIABLES.map((name) => `{{${name}}}`).join(" and ")} stand for the conversation's model and provider.`)}
      {part("suffix", "Persona suffix", "Follows dsh's own guidance.")}
      <DialogActions error={error} action="Save" busy={busy && "Saving…"} disabled={invalid} onCancel={onCancel} onAction={() => void save()} theme={theme} />
    </View>
  );
}

function EnvEditor({ profile, onSaved, onCancel, theme }: EditorProps) {
  const edit = useRpc(profileEditRpc);
  const toast = useToast();
  const [rows, setRows] = useState(() => [...envRows(profile.env), { name: "", value: "" }]);
  const { busy, error, submit } = useSubmit("The environment variables could not be saved.");
  const { env, problems, valid } = envFromRows(rows);
  const change = (index: number, next: Partial<(typeof rows)[number]>) => setRows(rows.map((row, at) => (at === index ? { ...row, ...next } : row)));
  const save = () => submit(async () => onSaved(await edit({ id: profile.id, version: profile.version, env }), "Environment variables saved. Agents use them from their next start."));
  const copyFolder = () =>
    copyText(profile.folder).then(
      () => toast.show("Folder copied."),
      (cause: unknown) => toast.error(describeError(cause, "The folder could not be copied.")),
    );
  return (
    <View style={{ gap: 14 }}>
      <Line text="Stored as plain text, and readable by every command an agent runs. Do not put API keys, tokens, or passwords here." tone="notice" theme={theme} />
      <View style={{ gap: 10 }}>
        {rows.map((row, index) => (
          <View key={index} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View style={{ flex: 2 }}>
                <TextBox label={`Variable ${index + 1} name`} value={row.name} placeholder="NAME" mono invalid={problems[index] !== undefined} disabled={busy} onChangeText={(name) => change(index, { name })} theme={theme} />
              </View>
              <View style={{ flex: 3 }}>
                <TextBox label={`Variable ${index + 1} value`} value={row.value} placeholder="value" mono disabled={busy} onChangeText={(value) => change(index, { value })} theme={theme} />
              </View>
              <IconButton icon="X" label={`Remove variable ${index + 1}`} disabled={busy} onPress={() => setRows(rows.filter((_, at) => at !== index))} theme={theme} />
            </View>
            {problems[index] ? <Line text={problems[index]} tone="error" theme={theme} /> : looksSecret(row.name) ? <Line text="This looks like a secret. It would be stored as plain text." tone="notice" theme={theme} /> : null}
          </View>
        ))}
        <View style={{ flexDirection: "row" }}>
          <Button label="Add a variable" theme={theme} disabled={busy} onPress={() => setRows([...rows, { name: "", value: "" }])} />
        </View>
      </View>
      <Field
        label="The profile's folder"
        hint="For variables that tell a plugin where to keep its files. Files in it belong to this profile, are copied when you duplicate it, and are deleted with it."
        trailing={<Button label="Copy" theme={theme} onPress={() => void copyFolder()} />}
        theme={theme}
      >
        <Line text={profile.folder} theme={theme} />
      </Field>
      <DialogActions error={error} action="Save" busy={busy && "Saving…"} disabled={!valid} onCancel={onCancel} onAction={() => void save()} theme={theme} />
    </View>
  );
}

/** Makes a profile: with only what Global has, or as a copy of another. */
export function NewProfile({ from, onCreated, onCancel, theme }: { from?: ProfileDetail; onCreated: (id: string) => void; onCancel: () => void; theme: PluginTheme }) {
  const create = useRpc(profileCreateRpc);
  const toast = useToast();
  const [name, setName] = useState("");
  const [description, setDescription] = useState(from?.description ?? "");
  const { busy, error, submit } = useSubmit("The profile could not be created.");
  const save = () =>
    submit(async () => {
      const created = await create({ name, description, ...(from ? { from: from.id } : {}) });
      toast.show(`Harness profile "${created.name}" created.`, { variant: "success" });
      onCreated(created.id);
    });
  return (
    <View style={{ gap: 14 }}>
      <Line text={from ? `Starts as a copy of ${from.name}.` : "Starts with what Global has. Add dsh plugins, Skills, and instructions to it afterwards."} theme={theme} />
      <Field label="Name" theme={theme}>
        <TextBox label="Name" value={name} placeholder="Research" disabled={busy} onChangeText={setName} onSubmit={() => void save()} theme={theme} />
      </Field>
      <Field label="Description" hint={DESCRIPTION_HINT} theme={theme}>
        <TextBox label="Description" value={description} placeholder="Optional" disabled={busy} onChangeText={setDescription} onSubmit={() => void save()} theme={theme} />
      </Field>
      <DialogActions error={error} action="Create" busy={busy && "Creating…"} disabled={name.trim() === ""} onCancel={onCancel} onAction={() => void save()} theme={theme} />
    </View>
  );
}

function DeleteProfile({ profile, onDeleted, onCancel, theme }: { profile: ProfileDetail; onDeleted: () => void; onCancel: () => void; theme: PluginTheme }) {
  const count = useRpc(profileAgentsRpc);
  const remove = useRpc(profileRemoveRpc);
  const toast = useToast();
  const [agents, setAgents] = useState<number | string | null>(null);
  const { busy, error, submit } = useSubmit("The profile could not be deleted.");
  useEffect(() => {
    void count({ id: profile.id }).then(
      (result) => setAgents(result.agents),
      (cause: unknown) => setAgents(describeError(cause, "The agents could not be counted.")),
    );
  }, [count, profile.id]);
  const usage =
    agents === null
      ? "Counting the agents that use it…"
      : typeof agents === "string"
        ? `How many agents use it is not known: ${agents}`
        : agents === 0
          ? "No agent uses it."
          : `${agents.toLocaleString("en-US")} ${agents === 1 ? "agent uses" : "agents use"} it. ${agents === 1 ? "It opens" : "They open"} in default from the next start.`;
  return (
    <View style={{ gap: 14 }}>
      <Line text={`This deletes "${profile.name}" with its dsh plugins, their settings, and everything in its folder. ${usage}`} theme={theme} />
      <Line text="Projects that use it as their default go back to default. Skills stay installed for other profiles." theme={theme} />
      <DialogActions
        error={error}
        action="Delete"
        danger
        busy={busy && "Deleting…"}
        disabled={agents === null}
        onCancel={onCancel}
        onAction={() =>
          void submit(async () => {
            await remove({ id: profile.id });
            toast.show(`Harness profile "${profile.name}" deleted.`, { variant: "success" });
            onDeleted();
          })
        }
        theme={theme}
      />
    </View>
  );
}
