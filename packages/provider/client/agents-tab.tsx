import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { goalSettingsApplyRpc, goalSettingsRpc, parseRoundLimit, type GoalSettingsView } from "../shared/agent-settings";
import { Button } from "./controls";
import { TextBox } from "./models/kit";
import { describeError } from "./value";

const GOALS_INFO =
  "A goal keeps running round after round until the agent finishes it. The round limit stops a goal that does not finish. dsh writes it into the profile's settings file.";

/** Settings for how agents behave: the round limit of goals (ADR 21). */
export function AgentsTab({ theme, layout }: PluginSurfaceProps) {
  const read = useRpc(goalSettingsRpc);
  const apply = useRpc(goalSettingsApplyRpc);
  const toast = useToast();
  const [settings, setSettings] = useState<GoalSettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setSettings(await read({}));
    } catch (cause) {
      setLoadError(describeError(cause, "dsh could not be asked for the goal settings."));
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (value: number | null) => {
    if (settings === null || saving) return;
    if (value === (settings.custom ?? null)) {
      setDraft(null);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const next = await apply({ maxRounds: value, version: settings.version });
      setSettings(next);
      setDraft(null);
      toast.show(value === null ? `New goals use dsh's default of ${next.base} rounds.` : `New goals stop after ${next.value} rounds.`, { variant: "success" });
    } catch (cause) {
      setSaveError(describeError(cause, "The round limit could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  const text = draft ?? (settings?.custom !== undefined ? String(settings.custom) : "");
  const parsed = parseRoundLimit(text);
  const commit = () => {
    if (draft !== null && parsed.ok) void save(parsed.value);
  };

  return (
    <View style={{ gap: layout.compact ? 20 : 28, paddingBottom: 40 }}>
      <SettingsSection title="Goals" info={GOALS_INFO}>
        <SettingsCard>
          {settings === null ? (
            loadError ? (
              <SettingsAction label="dsh could not be asked" error={loadError} actionLabel="Retry" onPress={() => void load()} />
            ) : (
              <SettingsRow label="Asking dsh for the goal settings…" />
            )
          ) : !settings.available ? (
            <SettingsRow label="Round limit" hint="dsh's goal plugin is not loaded in this profile." />
          ) : (
            <SettingsRow
              label="Round limit"
              hint={`New goals stop after this many rounds. Leave it empty for dsh's default (${settings.base}). Agents started after a change use it; a goal keeps the limit it started with.`}
              error={!parsed.ok ? "Enter a whole number of 1 or more." : saveError}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ width: 96 }}>
                  <TextBox
                    label="Round limit for new goals"
                    value={text}
                    placeholder={String(settings.base)}
                    numeric="integer"
                    invalid={!parsed.ok}
                    disabled={saving}
                    onChangeText={(next) => {
                      setDraft(next);
                      setSaveError(null);
                    }}
                    onBlur={commit}
                    onSubmit={commit}
                    theme={theme}
                  />
                </View>
                {settings.custom !== undefined ? <Button label="Use default" theme={theme} disabled={saving} onPress={() => void save(null)} /> : null}
              </View>
            </SettingsRow>
          )}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
