import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { deepseekKeyRpc, modelsViewRpc, type ModelsView } from "../shared/models";
import { describeError, Value } from "./value";

export function ModelsTab({ theme, layout }: PluginSurfaceProps) {
  const fetchView = useRpc(modelsViewRpc);
  const changeKey = useRpc(deepseekKeyRpc);
  const [view, setView] = useState<ModelsView | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const compact = layout.compact;
  const muted = theme.colors.foregroundMuted;

  const refresh = useCallback(async () => {
    try {
      setView(await fetchView({}));
      setError(null);
    } catch (cause) {
      setError(describeError(cause, "The models request failed."));
    }
  }, [fetchView]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = useCallback(
    async (input: Parameters<typeof changeKey>[0], done: string) => {
      setPending(true);
      setMessage(null);
      try {
        await changeKey(input);
        setMessage(done);
        setDraft("");
      } catch (cause) {
        setError(describeError(cause, "The key could not be changed."));
      } finally {
        setPending(false);
        await refresh();
      }
    },
    [changeKey, refresh],
  );

  if (view === null)
    return (
      <SettingsSection title="Models">
        <Text style={{ color: error ? theme.colors.statusDanger : muted }}>{error ?? "Asking dsh for its Routes…"}</Text>
      </SettingsSection>
    );
  if (view.status === "unavailable")
    return (
      <SettingsSection title="Models">
        <SettingsCard>
          <SettingsRow label="Status" error={view.message}>
            <Value color={theme.colors.statusWarning} compact={compact}>
              Install the runtime first
            </Value>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    );

  const key = view.deepseek;
  return (
    <View style={{ gap: compact ? 16 : 24 }}>
      <SettingsSection title="DeepSeek API key">
        <SettingsCard>
          <SettingsRow
            label="Status"
            hint="Needed only for the deepseek-official Route. Stored by dsh in the Harness Home's credentials file, never in Paseo."
          >
            <Value color={key.configured ? theme.colors.statusSuccess : muted} compact={compact}>
              {key.configured ? `Configured${key.masked ? ` (${key.masked})` : ""}${key.source ? ` from ${key.source}` : ""}` : "Not configured"}
            </Value>
          </SettingsRow>
          <SettingsInput
            label="New key"
            placeholder="sk-…"
            secureTextEntry
            disabled={pending || !key.writable}
            onChangeText={setDraft}
          />
        </SettingsCard>
        <SettingsAction
          label="Save key"
          hint={message ?? (key.writable ? undefined : "The credentials file is not writable.")}
          actionLabel={pending ? "Saving…" : "Save"}
          disabled={pending || draft.trim() === "" || !key.writable}
          onPress={() => void act({ action: "set", value: draft.trim() }, "Saved. New sessions use this key.")}
        />
        {key.configured ? (
          <SettingsAction
            label="Remove key"
            actionLabel="Remove"
            disabled={pending}
            onPress={() => void act({ action: "unset" }, "Removed.")}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title="Routes">
        <SettingsCard>
          {view.routes.length === 0 ? (
            <SettingsRow label="None yet" hint="Save a DeepSeek API key, or configure another Route below.">
              <Value color={muted} compact={compact}>
                dsh lists no models
              </Value>
            </SettingsRow>
          ) : (
            view.routes.map((route) => (
              <SettingsRow key={route.id} label={route.label} hint={route.images ? "Accepts images" : undefined}>
                <Value color={muted} compact={compact}>
                  {route.id}
                </Value>
              </SettingsRow>
            ))
          )}
          <SettingsRow label="Other providers" hint="Add Anthropic, OpenAI, or gateway Routes with the llm-pi-ai row in this file.">
            <Value color={muted} compact={compact}>
              {view.patchFile}
            </Value>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}
