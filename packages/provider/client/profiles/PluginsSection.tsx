import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { GLOBAL_SCOPE } from "../../shared/profile-rules";
import { pluginConfigureRpc, profilePluginsRpc, type IncompatibleVersionView, type PluginList, type PluginState, type Updates } from "../../shared/profiles";
import { Button } from "../controls";
import { Field, Line, MONO, TextBox } from "../models/kit";
import { fontSizes, leading } from "../typography";
import { describeError } from "../value";
import { DialogActions } from "./ProfileSettings";
import type { OperationControl } from "./use-operation";
import { sourceText } from "./view";

const INFO =
  "Plugins you add to dsh, such as tools, prompts, and Skills of their own. They run inside dsh with your account's rights, so add only ones you trust. Changes reach running agents, except an update, which an agent loads when it starts again.";

/** The dsh plugins of Global or of one Harness profile (ADR 66). */
export function PluginsSection({
  scope,
  name,
  control,
  updates,
  revision,
  onAdd,
  theme,
}: {
  scope: string;
  name: string;
  control: OperationControl;
  updates: Updates | undefined;
  /** Grows when a change ended, so that the list is read again. */
  revision: number;
  onAdd: () => void;
  theme: PluginTheme;
}) {
  const read = useRpc(profilePluginsRpc);
  const [list, setList] = useState<PluginList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useState<PluginState | null>(null);
  const [approving, setApproving] = useState<PluginState | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoadError(null);
    try {
      const next = await read({ scope });
      if (request === latest.current) setList(next);
    } catch (cause) {
      if (request === latest.current) setLoadError(describeError(cause, "dsh could not be asked for its plugins."));
    }
  }, [read, scope]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const { running, start } = control;
  const row = (plugin: PluginState) => {
    const update = updates?.plugins.find((candidate) => candidate.name === plugin.name);
    const problems = [plugin.problem, ...plugin.rows.map(({ problem }) => problem)].filter((problem) => problem !== undefined);
    const hint = [
      plugin.title === plugin.name ? undefined : plugin.name,
      plugin.description,
      [plugin.version ? `Version ${plugin.version}` : undefined, plugin.source ? `from ${sourceText(plugin.source)}` : plugin.official ? "ships with dsh" : undefined].filter(Boolean).join(" "),
      plugin.approved ? "Runs on this dsh version because you approved it." : undefined,
    ]
      .filter((part) => part)
      .join("\n");
    return (
      <SettingsRow key={plugin.name} label={plugin.title} hint={hint} error={problems.length > 0 ? problems.join("\n") : null}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
          {plugin.incompatible?.length ? <Button label="Approve…" theme={theme} disabled={running} onPress={() => setApproving(plugin)} /> : null}
          {update ? (
            <Button
              label={update.version === update.installed ? "Update to the newest commit" : `Update to ${update.version}`}
              tone="accent"
              theme={theme}
              disabled={running}
              onPress={() => void start({ kind: "update-plugin", scope, name: plugin.name, version: update.version, ...(update.spec ? { spec: update.spec } : {}) })}
            />
          ) : null}
          {plugin.rows.length > 0 ? <Button label="Settings" theme={theme} onPress={() => setSettings(plugin)} /> : null}
          <Button
            label={removing === plugin.name ? "Confirm removal" : "Remove"}
            tone="danger"
            theme={theme}
            disabled={running}
            onPress={() => {
              if (removing !== plugin.name) return setRemoving(plugin.name);
              setRemoving(null);
              void start({ kind: "remove-plugin", scope, name: plugin.name });
            }}
          />
        </View>
      </SettingsRow>
    );
  };

  return (
    <SettingsSection
      title="dsh plugins"
      info={INFO}
      trailing={
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Button label="Check for updates" theme={theme} disabled={running} onPress={() => void start({ kind: "check", scope })} />
          <Button label="Add…" tone="accent" theme={theme} disabled={running} onPress={onAdd} />
        </View>
      }
    >
      <SettingsCard>
        {list === null ? (
          loadError ? (
            <SettingsAction label="dsh could not be asked" error={loadError} actionLabel="Retry" onPress={() => void load()} />
          ) : (
            <SettingsRow label="Asking dsh for its plugins…" />
          )
        ) : (
          // A list, not a fragment: the card draws a line between its direct children.
          [
            list.problem ? <SettingsRow key=":problem" label="dsh does not start" error={list.problem} /> : null,
            ...list.plugins.map(row),
            list.plugins.length === 0 ? (
              <SettingsRow key=":none" label={scope === GLOBAL_SCOPE ? "No plugins yet" : `No plugins of ${name}'s own yet`} hint="Add one from npm, a Git repository, a tarball, or a folder on this computer." />
            ) : null,
            list.inherited.length > 0 ? <SettingsRow key=":inherited" label="Also from Global" hint={list.inherited.join(", ")} /> : null,
            ...list.available
              .filter((plugin) => !list.inherited.includes(plugin.name))
              .map((plugin) => (
                <SettingsRow key={plugin.name} label={plugin.title} hint={[plugin.description, "Ships with dsh. Off."].filter(Boolean).join("\n")}>
                  <Button label="Turn on" theme={theme} disabled={running} onPress={() => void start({ kind: "add", scope, plugins: [{ spec: plugin.name, name: plugin.name }], skills: [] })} />
                </SettingsRow>
              )),
          ]
        )}
      </SettingsCard>
      {list !== null && loadError ? <Line text={loadError} tone="error" theme={theme} /> : null}
      {settings === null ? null : (
        <Modal title={`${settings.title} settings`} open onOpenChange={(next) => !next && setSettings(null)}>
          <Modal.Content>
            <PluginSettings scope={scope} plugin={settings} onList={setList} onClose={() => setSettings(null)} theme={theme} />
          </Modal.Content>
        </Modal>
      )}
      {approving === null ? null : (
        <Modal title="Run it on this dsh version?" open onOpenChange={(next) => !next && setApproving(null)}>
          <Modal.Content>
            <View style={{ gap: 14 }}>
              <VersionWarning versions={approving.incompatible ?? []} theme={theme} />
              <DialogActions
                error={null}
                action="Run it anyway"
                busy={false}
                onCancel={() => setApproving(null)}
                onAction={() => {
                  const [version] = approving.incompatible ?? [];
                  setApproving(null);
                  if (version) void start({ kind: "approve", scope, plugin: version.plugin, runtime: version.runtime, approved: true });
                }}
                theme={theme}
              />
            </View>
          </Modal.Content>
        </Modal>
      )}
    </SettingsSection>
  );
}

/** Why dsh refuses a plugin's version, and what approving it means. */
export function VersionWarning({ versions, theme }: { versions: readonly IncompatibleVersionView[]; theme: PluginTheme }) {
  return (
    <>
      {versions.map(({ plugin, runtime, requirements }) => (
        <Line
          key={plugin}
          text={`${plugin} says it supports ${Object.entries(requirements)
            .map(([name, range]) => `${name} ${range}`)
            .join(", ")}. This is dsh ${runtime}.`}
          theme={theme}
        />
      ))}
      <Line
        text="dsh does not load a plugin outside the versions it names, because it may not start, may give wrong results, or may stop the agents that use it. Your approval is for this version of the plugin on this version of dsh; after an update of either you are asked again."
        tone="notice"
        theme={theme}
      />
    </>
  );
}

/** The settings of a plugin's rows as YAML, checked by dsh when they are saved. */
function PluginSettings({ scope, plugin, onList, onClose, theme }: { scope: string; plugin: PluginState; onList: (list: PluginList) => void; onClose: () => void; theme: PluginTheme }) {
  const configure = useRpc(pluginConfigureRpc);
  const toast = useToast();
  const [rows, setRows] = useState(plugin.rows);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const font = fontSizes(theme);
  const changed = rows.filter((row) => (drafts[row.id] ?? row.yaml) !== row.yaml);

  const save = async () => {
    if (changed.length === 0) return onClose();
    setBusy(true);
    setError(null);
    try {
      for (const row of changed) {
        const list = await configure({ scope, row: row.id, yaml: drafts[row.id]!, version: row.version });
        onList(list);
        setRows(list.plugins.find((candidate) => candidate.name === plugin.name)?.rows ?? []);
        setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== row.id)));
      }
      toast.show(`${plugin.title} settings saved. Running agents use them from now on.`, { variant: "success" });
      onClose();
    } catch (cause) {
      setError(describeError(cause, "dsh did not accept these settings; they are left for you to correct."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 18 }}>
      <Line text="Settings are YAML and replace the plugin's own whole, so keep the ones you do not change. Stored as plain text: give API keys through the plugin's own way, when it has one." theme={theme} />
      {rows.map((row) => {
        const text = drafts[row.id] ?? row.yaml;
        return (
          <Field
            key={row.id}
            label={row.id}
            trailing={text.trim() === "" && row.base !== "" ? <Button label="Start from its own" theme={theme} disabled={busy} onPress={() => setDrafts({ ...drafts, [row.id]: row.base })} /> : null}
            theme={theme}
          >
            <TextBox label={`${row.id} settings`} value={text} multiline mono minHeight={140} placeholder="name: value" disabled={busy} onChangeText={(value) => setDrafts({ ...drafts, [row.id]: value })} theme={theme} />
            <Line text={row.base === "" ? "The plugin comes with no settings of its own." : "Empty uses the plugin's own settings:"} theme={theme} />
            {row.base === "" ? null : (
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontFamily: MONO, fontSize: font.code, lineHeight: leading(font.code), paddingHorizontal: 4 }}>
                {row.base.trimEnd()}
              </Text>
            )}
          </Field>
        );
      })}
      <DialogActions error={error} action="Save" busy={busy && "Checking…"} onCancel={onClose} onAction={() => void save()} theme={theme} />
    </View>
  );
}
