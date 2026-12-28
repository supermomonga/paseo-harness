import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { modelsApplyRpc, modelsViewRpc, type ModelsSnapshot, type ProviderRow } from "../../shared/models";
import { addableProvider, builtinRoute, listedProvider, providerLabel, removal } from "../../shared/models-logic";
import { quotaListRpc, quotaRefreshRpc, quotaSummary, quotaSupported, type QuotaReadingView } from "../../shared/quota";
import { Button } from "../controls";
import { fontSizes } from "../typography";
import { describeError } from "../value";
import { CustomProviderCard } from "./CustomProviderCard";
import { Field, Line, Segmented } from "./kit";
import { ProviderEditor } from "./ProviderEditor";
import { QuotaPanel } from "./QuotaPanel";

type AddMode = "catalog" | "custom";
type Dialog = { kind: "edit"; provider: string } | { kind: "add" } | null;

const STORAGE_INFO =
  "dsh checks each change and writes it into the settings file below. API keys go to dsh's own credentials file in the Harness Home and are never shown here; environment variables are not used. Running and new sessions use provider changes on their next request; proxy changes apply to sessions started afterwards.";

function deleteDescription(row: ProviderRow): string {
  const label = providerLabel(row);
  const plan = removal(row);
  if (builtinRoute(row)) {
    const parts = [plan?.removesKey ? "removes its stored API key" : undefined, plan?.resetsSettings ? "returns its settings to the defaults" : undefined].filter(Boolean);
    return `Deleting ${label} ${parts.join(" and ")}. The route stays built in, and you can add the key again later.`;
  }
  return plan?.removesKey
    ? `Deleting ${label} removes its configuration and stored API key.`
    : `Deleting ${label} removes its configuration. Any credential it uses is managed elsewhere and will be kept.`;
}

/** The key state a row shows beside its name. */
function KeyState({ row, theme }: { row: ProviderRow; theme: PluginTheme }) {
  if (row.provider === "deepseek-account") return <Status text="Signed in" color={theme.colors.statusSuccess} theme={theme} />;
  if (row.credential?.configured === true && row.credential.source === "file") return <Status text="API key set" color={theme.colors.statusSuccess} theme={theme} />;
  if (row.apiKeyEnv !== undefined && row.credential !== undefined) return <Status text="No API key" color={theme.colors.statusWarning} theme={theme} />;
  return null;
}

/** The usage of a provider whose subscription usage paseo-harness reads. */
function UsageChip({ reading, theme }: { reading: QuotaReadingView | undefined; theme: PluginTheme }) {
  const font = fontSizes(theme);
  const result = reading?.result;
  const worst = result?.status === "available" ? Math.max(0, ...result.windows.map((window) => (window.limited ? 100 : window.usedPct))) : undefined;
  const color =
    result === undefined
      ? theme.colors.foregroundMuted
      : result.status !== "available"
        ? theme.colors.statusWarning
        : worst !== undefined && worst >= 100
          ? theme.colors.statusDanger
          : worst !== undefined && worst >= 80
            ? theme.colors.statusWarning
            : theme.colors.foregroundMuted;
  const text = result?.status === "available" ? quotaSummary(reading) : result ? "Usage unavailable" : "Usage";
  return (
    <View accessibilityLabel={`Usage: ${quotaSummary(reading) ?? "not read yet"}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name="Gauge" size={13} color={color} />
      <Text style={{ color, fontSize: font.sm, fontVariant: ["tabular-nums"] }}>{text}</Text>
    </View>
  );
}

function Status({ text, color, theme }: { text: string; color: string; theme: PluginTheme }) {
  const font = fontSizes(theme);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ color, fontSize: font.sm }}>{text}</Text>
    </View>
  );
}

/**
 * The Models tab, after dsh Web's Models page: the configured providers with their key state, a
 * dialog to edit one, and a dialog to add a catalog provider or a custom API. Everything is read
 * and written by dsh in the Harness Home (ADR 17).
 */
export function ModelsTab({ theme, layout }: PluginSurfaceProps) {
  const fetchView = useRpc(modelsViewRpc);
  const fetchQuotas = useRpc(quotaListRpc);
  const refreshQuota = useRpc(quotaRefreshRpc);
  const [quotas, setQuotas] = useState<Record<string, QuotaReadingView>>({});
  const apply = useRpc(modelsApplyRpc);
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<ModelsSnapshot | null>(null);
  const [patchFile, setPatchFile] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [addMode, setAddMode] = useState<AddMode>("catalog");
  const [catalogTarget, setCatalogTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ row: ProviderRow; running: boolean; error: string | null } | null>(null);
  const muted = theme.colors.foregroundMuted;
  const font = fontSizes(theme);

  const loadQuotas = useCallback(async () => {
    try {
      const { providers } = await fetchQuotas({});
      setQuotas(Object.fromEntries(providers.flatMap((entry) => (entry.reading ? [[entry.provider, entry.reading]] : []))));
    } catch {
      // Usage is extra; the providers still load.
    }
  }, [fetchQuotas]);

  const load = useCallback(async () => {
    setLoading(true);
    void loadQuotas();
    try {
      const view = await fetchView({});
      if (view.status === "ready") {
        setSnapshot(view.snapshot);
        setPatchFile(view.patchFile);
        setLoadError(null);
      } else setLoadError(view.message);
    } catch (cause) {
      setLoadError(describeError(cause, "The provider request failed."));
    } finally {
      setLoading(false);
    }
  }, [fetchView, loadQuotas]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => (snapshot?.rows ?? []).filter((row) => listedProvider(row, snapshot?.namespaces ?? {})), [snapshot]);
  const addable = useMemo(() => (snapshot?.rows ?? []).filter((row) => addableProvider(row, snapshot?.namespaces ?? {})), [snapshot]);
  const piAi = snapshot?.namespaces["llm-pi-ai"];
  const catalogEnabled = addable.length > 0;
  const customEnabled = (piAi?.protocols.length ?? 0) > 0;
  const writable = snapshot?.writable ?? false;
  const ready = snapshot !== null && !loading;

  const closeDialog = () => {
    if (!dialogBusy) setDialog(null);
  };

  const saved = (row: ProviderRow | undefined, next: ModelsSnapshot | undefined, verb = "Saved") => {
    if (next) setSnapshot(next);
    else void load();
    setDialogBusy(false);
    setDialog(null);
    const now = row ? ((next?.rows ?? []).find((candidate) => candidate.provider === row.provider) ?? row) : undefined;
    // A changed key or endpoint may change what the usage reads.
    if (row && quotaSupported(row.provider))
      refreshQuota({ provider: row.provider }).then(
        (reading) => setQuotas((current) => ({ ...current, [reading.provider]: reading })),
        () => undefined,
      );
    toast.show(now ? `${verb} ${providerLabel(now)}.` : "Added the provider.", { variant: "success" });
  };

  const remove = async () => {
    if (!deleting) return;
    const { row } = deleting;
    const plan = removal(row);
    if (!plan) return setDeleting(null);
    setDeleting({ row, running: true, error: null });
    // A deleted provider's proxy goes with it (ADR 26).
    const proxy = snapshot?.proxies?.[row.provider] !== undefined ? [{ kind: "proxy" as const, provider: row.provider, url: null }] : [];
    try {
      const result = await apply({ steps: [...plan.steps, ...proxy], versions: {} });
      setSnapshot(result.snapshot);
      if (result.failure) setDeleting({ row, running: false, error: result.failure.message });
      else {
        setDeleting(null);
        toast.show(`Deleted ${providerLabel(row)}.`, { variant: "success" });
      }
    } catch (cause) {
      setDeleting({ row, running: false, error: describeError(cause, "The provider could not be deleted.") });
    }
  };

  const openAdd = () => {
    setCatalogTarget(addable[0]?.provider ?? null);
    setAddMode(catalogEnabled ? "catalog" : "custom");
    setDialog({ kind: "add" });
  };

  const copyPath = async () => {
    if (!patchFile) return;
    try {
      await copyText(patchFile);
      toast.show("Copied the path.", { variant: "success" });
    } catch (cause) {
      toast.error(describeError(cause, "The path could not be copied."));
    }
  };

  if (snapshot === null)
    return (
      <View style={{ paddingBottom: 32 }}>
        <SettingsSection title="Model providers" info={STORAGE_INFO}>
          <SettingsCard>
            {loadError ? (
              <SettingsAction label="dsh could not be asked" error={`Loading the provider directory failed: ${loadError}`} actionLabel="Retry" onPress={() => void load()} />
            ) : (
              <SettingsRow label="Asking dsh for its providers…" />
            )}
          </SettingsCard>
        </SettingsSection>
      </View>
    );

  const editRow = dialog?.kind === "edit" ? rows.find((row) => row.provider === dialog.provider) : undefined;
  const catalogRow = addable.find((row) => row.provider === catalogTarget) ?? addable[0];
  const canAdd = writable && ready && (catalogEnabled || customEnabled);

  return (
    <View style={{ gap: layout.compact ? 20 : 28, paddingBottom: 40 }}>
      <SettingsSection
        title="Model providers"
        info={STORAGE_INFO}
        trailing={<Button label="Add provider" tone="accent" theme={theme} disabled={!canAdd} onPress={openAdd} />}
      >
        {!writable ? <Line text="The settings document is read-only in this deployment." tone="notice" theme={theme} /> : null}
        {loadError ? <Line text={`Loading the provider directory failed: ${loadError}`} tone="error" theme={theme} /> : null}
        {snapshot.credentialError ? <Line text={`API key states could not be read: ${snapshot.credentialError}`} tone="notice" theme={theme} /> : null}
        <SettingsCard>
          {rows.length === 0 ? <SettingsRow label="No providers yet" hint="Add a provider to use its models." /> : null}
          {rows.map((row) => {
            const account = row.provider === "deepseek-account";
            const details = [row.displayName !== row.provider && !account ? row.provider : undefined, row.declared ? "Custom API" : undefined].filter(Boolean).join(" · ");
            return (
              <SettingsRow
                key={row.provider}
                label={account ? "DeepSeek Account" : row.displayName}
                hint={details || undefined}
                error={row.error}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  {quotaSupported(row.provider) ? <UsageChip reading={quotas[row.provider]} theme={theme} /> : null}
                  <KeyState row={row} theme={theme} />
                  {account ? null : (
                    <Button
                      label="Edit"
                      theme={theme}
                      disabled={!ready}
                      onPress={() => setDialog({ kind: "edit", provider: row.provider })}
                    />
                  )}
                  {removal(row) ? (
                    <Button label="Delete" tone="danger" theme={theme} disabled={!writable || !ready} onPress={() => setDeleting({ row, running: false, error: null })} />
                  ) : null}
                </View>
              </SettingsRow>
            );
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Settings file" info="Request headers and other fields this tab does not show are edited in this file. dsh keeps its comments but may reformat values it rewrites.">
        <SettingsCard>
          <SettingsRow label="Location">
            <View style={{ alignItems: "flex-end", gap: 6, flexShrink: 1 }}>
              <Text selectable style={{ color: muted, fontSize: font.sm, textAlign: "right" }}>
                {patchFile}
              </Text>
              <Button label="Copy path" theme={theme} disabled={!patchFile} onPress={() => void copyPath()} />
            </View>
          </SettingsRow>
          <SettingsAction
            label="Reload"
            hint="Read the providers from dsh again, for example after editing the file."
            actionLabel={loading ? "Reloading…" : "Reload"}
            disabled={loading}
            onPress={() => void load()}
          />
        </SettingsCard>
      </SettingsSection>

      {editRow ? (
        <Modal title={`Edit ${providerLabel(editRow)}`} open onOpenChange={(open) => !open && closeDialog()}>
          <Modal.Content>
            <ProviderEditor
              key={`${editRow.provider}:${snapshot.namespaces[editRow.settingsNs]?.version ?? ""}`}
              row={editRow}
              namespace={snapshot.namespaces[editRow.settingsNs]}
              writable={writable}
              proxy={snapshot.proxies?.[editRow.provider]}
              embedded
              extra={
                quotaSupported(editRow.provider) ? (
                  <QuotaPanel
                    provider={editRow.provider}
                    reading={quotas[editRow.provider]}
                    onReading={(reading) => setQuotas((current) => ({ ...current, [reading.provider]: reading }))}
                    theme={theme}
                  />
                ) : undefined
              }
              onDone={(next) => saved(editRow, next)}
              onSnapshot={setSnapshot}
              onCancel={closeDialog}
              onBusy={setDialogBusy}
              theme={theme}
            />
          </Modal.Content>
        </Modal>
      ) : null}

      {dialog?.kind === "add" ? (
        <Modal title="Add model provider" open onOpenChange={(open) => !open && closeDialog()}>
          <Modal.Content>
            {catalogEnabled && piAi ? (
              <Field label="What to add" theme={theme}>
                <Segmented
                  label="What to add"
                  value={addMode}
                  disabled={dialogBusy}
                  options={[
                    { value: "catalog", label: "Provider from the catalog", disabled: !catalogEnabled },
                    { value: "custom", label: "Custom model API", disabled: !customEnabled },
                  ]}
                  onChange={setAddMode}
                  theme={theme}
                />
              </Field>
            ) : null}
            <Line
              text={
                addMode === "catalog"
                  ? "Pick OpenAI, Anthropic, Kimi, or another provider from pi-ai's built-in catalog and enter its API key."
                  : "Connect a relay, a self-hosted server, or any other OpenAI-, Anthropic-, or Gemini-compatible endpoint by its base URL, protocol, and models."
              }
              theme={theme}
            />
            {addMode === "catalog" && catalogRow ? (
              <View style={{ gap: 12 }}>
                <SettingsCard>
                  <SettingsSelect
                    label="Provider"
                    value={catalogRow.provider}
                    disabled={dialogBusy}
                    options={addable.map((row) => ({ value: row.provider, label: row.displayName }))}
                    onValueChange={setCatalogTarget}
                  />
                </SettingsCard>
                <ProviderEditor
                  key={`add:${catalogRow.provider}`}
                  row={catalogRow}
                  namespace={snapshot.namespaces[catalogRow.settingsNs]}
                  writable={writable}
                  proxy={snapshot.proxies?.[catalogRow.provider]}
                  embedded
                  applyLabel="Add provider"
                  requireKey={builtinRoute(catalogRow) || (catalogRow.nativeAuth?.env.length ?? 0) > 0}
                  onDone={(next) => saved(catalogRow, next, "Added")}
                  onSnapshot={setSnapshot}
                  onCancel={closeDialog}
                  onBusy={setDialogBusy}
                  theme={theme}
                />
              </View>
            ) : null}
            {addMode === "custom" && piAi ? (
              <CustomProviderCard
                namespace={piAi}
                taken={snapshot.rows.map((row) => row.provider)}
                writable={writable}
                onDone={(next) => saved(undefined, next)}
                onCancel={closeDialog}
                onBusy={setDialogBusy}
                theme={theme}
              />
            ) : null}
          </Modal.Content>
        </Modal>
      ) : null}

      {deleting ? (
        <Modal title={`Delete ${providerLabel(deleting.row)}?`} open onOpenChange={(open) => !open && !deleting.running && setDeleting(null)}>
          <Modal.Content>
            <Text style={{ color: theme.colors.foreground, fontSize: font.base }}>
              {deleteDescription(deleting.row)}
            </Text>
            {deleting.error ? <Line text={deleting.error} tone="error" theme={theme} /> : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Button label="Cancel" theme={theme} disabled={deleting.running} onPress={() => setDeleting(null)} />
              <Button
                label={deleting.running ? `Deleting ${providerLabel(deleting.row)}…` : `Delete ${providerLabel(deleting.row)}`}
                tone="danger"
                theme={theme}
                disabled={deleting.running}
                onPress={() => void remove()}
              />
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}
