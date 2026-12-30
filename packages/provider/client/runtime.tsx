import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { type PluginSurfaceProps, useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { runtimeInstallRpc, runtimeRemoveRpc, runtimeStatusRpc, type RuntimeStatus } from "../shared/runtime";
import { fontSizes } from "./typography";
import { describeError, Value } from "./value";

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

const STEP_NAMES: Record<Extract<RuntimeStatus["setup"], { state: "running" }>["step"], string> = { node: "Node.js", dsh: "dsh", tools: "pnpm and skills", profile: "Harness Profile" };

function setupLabel(setup: RuntimeStatus["setup"]): string {
  switch (setup.state) {
    case "idle":
      return "Not started";
    case "succeeded":
      return "Completed";
    case "failed":
      return `Failed (${setup.code})`;
    case "running": {
      const name = STEP_NAMES[setup.step];
      if (setup.phase !== "download") return `${name}: ${setup.phase}ing`;
      const received = setup.receivedBytes ?? 0;
      return setup.totalBytes
        ? `${name}: downloading ${Math.floor((received / setup.totalBytes) * 100)}% of ${megabytes(setup.totalBytes)}`
        : `${name}: downloading ${megabytes(received)}`;
    }
  }
}

export function RuntimeTab({ theme, layout }: PluginSurfaceProps) {
  const fetchStatus = useRpc(runtimeStatusRpc);
  const install = useRpc(runtimeInstallRpc);
  const remove = useRpc(runtimeRemoveRpc);
  const [status, setStatus] = useState<RuntimeStatus | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pending, setPending] = useState(false);
  const compact = layout.compact;
  const font = fontSizes(theme);

  const refresh = useCallback(async () => {
    try {
      setStatus(await fetchStatus({}));
      setRequestError(null);
    } catch (cause) {
      setRequestError(describeError(cause, "The runtime request failed."));
    }
  }, [fetchStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = status?.setup.state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  const act = useCallback(
    async (action: () => Promise<unknown>) => {
      setPending(true);
      try {
        await action();
      } catch (cause) {
        setRequestError(describeError(cause, "The runtime request failed."));
      } finally {
        setPending(false);
        await refresh();
      }
    },
    [refresh],
  );

  if (status === null)
    return (
      <SettingsSection title="Runtime">
        <SettingsCard>
          <SettingsRow label="Status">
            <Value color={theme.colors.foregroundMuted} theme={theme}>
              {requestError ?? "Checking the runtime…"}
            </Value>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    );

  const busy = pending || running;
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ gap: compact ? 16 : 24 }}>
      <SettingsSection title="Runtime">
        <SettingsCard>
          <SettingsRow label="Status" error={status.ready ? null : (status.problem ?? null)}>
            <Value color={status.ready ? theme.colors.statusSuccess : theme.colors.statusWarning} theme={theme}>
              {status.ready ? "Ready" : "Not ready"}
            </Value>
          </SettingsRow>
          <SettingsRow label="Pinned" hint="Installed by this plugin release">
            <Value color={theme.colors.foreground} theme={theme}>
              {`dsh ${status.pinned.dsh}, Node.js ${status.pinned.node}, pnpm ${status.pinned.pnpm}, skills ${status.pinned.skills}`}
            </Value>
          </SettingsRow>
          <SettingsRow label="Installed">
            <Value color={muted} theme={theme}>
              {status.installed.dsh || status.installed.node
                ? `dsh ${status.installed.dsh ?? "—"}, Node.js ${status.installed.node ?? "—"}, pnpm and skills${status.installed.tools ? "" : " —"}`
                : "Nothing yet"}
            </Value>
          </SettingsRow>
          {status.source === "override" ? (
            <SettingsRow label="Environment override" hint="Unset both variables and restart the daemon to use the Managed Runtime.">
              <Value color={theme.colors.statusWarning} theme={theme}>
                PASEO_HARNESS_NODE and PASEO_HARNESS_DSH are set, so sessions use them.
              </Value>
            </SettingsRow>
          ) : null}
          <SettingsRow label="Harness Home" hint="The DSH_HOME of this plugin. Your own ~/.dsh is not used.">
            <Value color={muted} theme={theme}>
              {status.home}
            </Value>
          </SettingsRow>
          <SettingsRow label="Bundle">
            <Value color={muted} theme={theme}>
              {status.bundleVersion ?? "Not installed"}
            </Value>
          </SettingsRow>
          <SettingsRow label="Downloads from">
            <Value color={muted} theme={theme}>
              nodejs.org and registry.npmjs.org, verified against a pinned checksum and the plugin's lockfile
            </Value>
          </SettingsRow>
          <SettingsRow label="Progress" error={status.setup.state === "failed" ? status.setup.message : null}>
            <Value color={status.setup.state === "failed" ? theme.colors.statusDanger : muted} theme={theme}>
              {setupLabel(status.setup)}
            </Value>
          </SettingsRow>
        </SettingsCard>
        <SettingsAction
          label={status.ready ? "Runtime ready" : "Install or repair"}
          hint={
            status.ready
              ? "Rewrites the Harness Profile's Bundle from this plugin release. Your cordis.patch.yml is kept."
              : "Downloads about 60 MB, then installs dsh, pnpm, and skills with npm (about 1.1 GB on disk)."
          }
          actionLabel={running ? "Installing…" : status.ready ? "Reinstall profile" : "Install"}
          disabled={busy}
          onPress={() => void act(() => install({}))}
        />
      </SettingsSection>
      {status.output ? (
        <SettingsSection title="Setup output">
          <Text selectable style={{ color: muted, fontSize: font.code, fontFamily: "monospace" }}>
            {status.output}
          </Text>
        </SettingsSection>
      ) : null}
      <SettingsSection title="Remove">
        <SettingsAction
          label="Managed Runtime"
          hint="Deletes the installed Node.js, dsh, pnpm, and skills. The Harness Home, with its Routes, keys, Harness profiles, and sessions, is kept."
          actionLabel={confirmRemove ? "Confirm removal" : "Remove"}
          disabled={busy}
          onPress={() => {
            if (!confirmRemove) {
              setConfirmRemove(true);
              return;
            }
            setConfirmRemove(false);
            void act(() => remove({}));
          }}
        />
      </SettingsSection>
      {requestError === null ? null : (
        <SettingsSection title="Last request">
          <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: font.base }}>
            {requestError}
          </Text>
        </SettingsSection>
      )}
    </View>
  );
}
