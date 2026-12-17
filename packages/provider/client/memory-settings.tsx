import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import {
  memoryGlobalSettingsApplyRpc,
  memoryGlobalSettingsRpc,
  type MemorySettingsStateView,
} from "../shared/memory";
import { describeError } from "./value";

const INFO =
  "Auto memory gives each repository a small set of Markdown notes that paseo-harness agents can read and save. These switches apply to every paseo-harness agent and project on this machine.";

/** The Memory tab: the global auto-memory switches, with a pointer to the per-agent Memory panel. */
export function MemorySettingsTab({ layout }: PluginSurfaceProps) {
  const read = useRpc(memoryGlobalSettingsRpc);
  const apply = useRpc(memoryGlobalSettingsApplyRpc);
  const [settings, setSettings] = useState<MemorySettingsStateView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings(await read({}));
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The memory settings could not be read."));
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = async (changes: { autoMemoryEnabled?: boolean; autoExtractEnabled?: boolean }) => {
    if (settings === null) return;
    setBusy(true);
    try {
      setSettings(await apply({ ...changes, expectedRevision: settings.revision }));
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The memory settings could not be saved."));
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (settings === null) {
    return (
      <View style={{ gap: layout.compact ? 16 : 24, paddingBottom: 32 }}>
        <SettingsSection title="Auto memory" info={INFO}>
          <SettingsCard>
            {error !== null ? (
              <SettingsAction label="Memory settings" error={error} actionLabel="Retry" onPress={() => void load()} />
            ) : (
              <SettingsRow label="Reading the memory settings…" />
            )}
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  return (
    <View style={{ gap: layout.compact ? 16 : 24, paddingBottom: 32 }}>
      <SettingsSection title="Auto memory" info={INFO}>
        <SettingsCard>
          <SettingsSwitch
            label="Auto memory"
            hint="Let paseo-harness agents read this repository's auto memory and save durable notes through their memory tools. On by default."
            value={settings.values.autoMemoryEnabled}
            disabled={busy}
            onValueChange={(value) => void update({ autoMemoryEnabled: value })}
          />
          <SettingsSwitch
            label="Auto-save memories"
            hint="After a completed turn, ask the model to extract durable memories. Off by default; it makes an extra model request on the session's current Route and uses its quota. Skipped in Ask and Read only modes."
            value={settings.values.autoExtractEnabled}
            disabled={busy}
            onValueChange={(value) => void update({ autoExtractEnabled: value })}
          />
          {settings.warning !== undefined ? (
            <SettingsRow label="Settings file warning" error={settings.warning} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Managing memories">
        <SettingsCard>
          <SettingsRow
            label="Memory panel"
            hint="Open a paseo-harness agent and run /memory to browse, edit, create, or delete that repository's memory topics and see the last extraction result."
          />
          <SettingsRow
            label="Storage"
            hint="Memories are plain Markdown files in the Harness Home's memory/ directory, local to this computer. They are never shared with Claude Code."
          />
        </SettingsCard>
      </SettingsSection>
      {error !== null ? (
        <SettingsSection title="Last request">
          <SettingsAction label="Memory settings" error={error} actionLabel="Retry" onPress={() => void load()} />
        </SettingsSection>
      ) : null}
    </View>
  );
}
