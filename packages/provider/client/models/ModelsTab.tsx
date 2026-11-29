import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Modal, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { modelsApplyRpc, modelsViewRpc, type ModelsSnapshot, type ProviderRow } from "../../shared/models";
import { deleteCredentialRef, needsSetup, providerLabel, providerUsable } from "../../shared/models-logic";
import { Badge, Button } from "../controls";
import { describeError, Value } from "../value";
import { CustomProviderCard } from "./CustomProviderCard";
import { Field, Line, Panel, Segmented } from "./kit";
import { ProviderEditor } from "./ProviderEditor";

type AddMode = "catalog" | "custom";

/**
 * The Models tab, after dsh Web's Models page: every configured provider with its key state, an
 * editor per provider, and adding a catalog provider or a custom API. Everything is read and
 * written by dsh in the Harness Home (ADR 17).
 */
export function ModelsTab({ theme, layout }: PluginSurfaceProps) {
  const fetchView = useRpc(modelsViewRpc);
  const apply = useRpc(modelsApplyRpc);
  const [snapshot, setSnapshot] = useState<ModelsSnapshot | null>(null);
  const [patchFile, setPatchFile] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addMode, setAddMode] = useState<AddMode>("catalog");
  const [catalogTarget, setCatalogTarget] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState<{ row: ProviderRow; running: boolean; error: string | null } | null>(null);
  const muted = theme.colors.foregroundMuted;

  const load = useCallback(async () => {
    setLoading(true);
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
  }, [fetchView]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(
    () => (snapshot?.rows ?? []).filter((row) => row.configured && row.settingsNs !== "" && (row.provider === "deepseek-account" || snapshot?.namespaces[row.settingsNs])),
    [snapshot],
  );
  const anyUsable = (snapshot?.rows ?? []).some(providerUsable);
  const addable = useMemo(() => (snapshot?.rows ?? []).filter((row) => !row.configured && row.settingsNs !== "" && snapshot?.namespaces[row.settingsNs]), [snapshot]);
  const piAi = snapshot?.namespaces["llm-pi-ai"];
  const catalogEnabled = addable.length > 0;
  const customEnabled = (piAi?.protocols.length ?? 0) > 0;
  const writable = snapshot?.writable ?? false;
  const ready = snapshot !== null && !loading;

  const finish = (row: ProviderRow | undefined, next: ModelsSnapshot | undefined) => {
    if (next) setSnapshot(next);
    else void load();
    setEditing(null);
    setAdding(false);
    if (row) {
      const now = (next?.rows ?? []).find((candidate) => candidate.provider === row.provider) ?? row;
      setSaved(`Saved ${providerLabel(now)}.`);
      setDismissed(new Set([...dismissed, row.provider]));
    }
  };

  const remove = async () => {
    if (!deleting) return;
    const { row } = deleting;
    setDeleting({ row, running: true, error: null });
    const credential = deleteCredentialRef(row);
    try {
      const result = await apply({
        steps: [...(credential ? [{ kind: "credential.unset" as const, ref: credential }] : []), { kind: "settings", ns: row.settingsNs, ops: [{ op: "unset", path: row.settingsPath }] }],
        versions: {},
      });
      setSnapshot(result.snapshot);
      if (result.failure) setDeleting({ row, running: false, error: result.failure.message });
      else setDeleting(null);
    } catch (cause) {
      setDeleting({ row, running: false, error: describeError(cause, "The provider could not be deleted.") });
    }
  };

  const openAdd = () => {
    setSaved(null);
    setEditing(null);
    setCatalogTarget(addable[0]?.provider ?? null);
    setAddMode(catalogEnabled ? "catalog" : "custom");
    setAdding(true);
  };

  const intro = (
    <View style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: "600" }}>Models</Text>
      <Text style={{ color: muted, fontSize: 13 }}>Enter your API keys to use models from the following providers.</Text>
    </View>
  );

  if (snapshot === null)
    return (
      <View style={{ gap: 12 }}>
        {intro}
        {loadError ? (
          <>
            <Line text={`Loading the provider directory failed: ${loadError}`} tone="error" theme={theme} />
            <View style={{ flexDirection: "row" }}>
              <Button label="Retry" theme={theme} onPress={() => void load()} />
            </View>
          </>
        ) : (
          <Line text="Asking dsh for its providers…" theme={theme} />
        )}
      </View>
    );

  const catalogRow = addable.find((row) => row.provider === catalogTarget) ?? addable[0];
  return (
    <View style={{ gap: layout.compact ? 12 : 16 }}>
      {intro}
      {!writable ? <Line text="The settings document is read-only in this deployment." tone="notice" theme={theme} /> : null}
      {loadError ? <Line text={`Loading the provider directory failed: ${loadError}`} tone="error" theme={theme} /> : null}
      {snapshot.credentialError ? <Line text={`API key states could not be read: ${snapshot.credentialError}`} tone="notice" theme={theme} /> : null}
      {saved ? <Line text={saved} tone="success" theme={theme} /> : null}

      {rows.map((row) => {
        const namespace = snapshot.namespaces[row.settingsNs];
        const setup = needsSetup(row, anyUsable) && !dismissed.has(row.provider);
        const open = setup || editing === row.provider;
        const account = row.provider === "deepseek-account";
        return (
          <Panel key={row.provider} theme={theme} highlight={open}>
            {setup ? null : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{account ? "DeepSeek Account" : row.displayName}</Text>
                  {row.displayName !== row.provider && !account ? <Text style={{ color: muted, fontSize: 12 }}>{row.provider}</Text> : null}
                  {row.declared ? <Badge label="Custom" color={muted} theme={theme} /> : null}
                  {account ? <Badge label="Signed in" color={theme.colors.statusSuccess} theme={theme} /> : null}
                  {!account && row.credential?.configured ? <Badge label="API key configured" color={theme.colors.statusSuccess} theme={theme} /> : null}
                  {!account && !row.credential?.configured && row.apiKeyEnv !== undefined && row.credential?.configured === false ? (
                    <Badge label="API key missing" color={theme.colors.statusWarning} theme={theme} />
                  ) : null}
                </View>
                {account ? null : (
                  <Button
                    label={open ? "Close" : "Edit"}
                    theme={theme}
                    disabled={!open && !ready}
                    onPress={() => {
                      setSaved(null);
                      setAdding(false);
                      setEditing(open ? null : row.provider);
                    }}
                  />
                )}
                {row.removable ? (
                  <Button label="Delete" tone="danger" theme={theme} disabled={!writable || !ready} onPress={() => setDeleting({ row, running: false, error: null })} />
                ) : null}
              </View>
            )}
            {row.error ? <Line text={row.error} tone="error" theme={theme} /> : null}
            {open ? (
              <ProviderEditor
                key={`${row.provider}:${namespace?.version ?? ""}:${setup}`}
                row={row}
                namespace={namespace}
                writable={writable}
                embedded={!setup}
                onDone={(next) => finish(row, next)}
                onSnapshot={setSnapshot}
                onCancel={() => {
                  setEditing(null);
                  if (setup) setDismissed(new Set([...dismissed, row.provider]));
                }}
                theme={theme}
              />
            ) : null}
          </Panel>
        );
      })}

      {catalogEnabled || piAi ? (
        adding ? (
          <Panel theme={theme} highlight>
            {catalogEnabled && piAi ? (
              <Field label="How to add" theme={theme}>
                <Segmented
                  label="How to add"
                  value={addMode}
                  disabled={addBusy}
                  options={[
                    { value: "catalog", label: "Third-party model provider", disabled: !catalogEnabled },
                    { value: "custom", label: "Custom model API", disabled: !customEnabled },
                  ]}
                  onChange={setAddMode}
                  theme={theme}
                />
              </Field>
            ) : (
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{catalogEnabled ? "Third-party model provider" : "Custom model API"}</Text>
            )}
            <Line
              text={
                addMode === "catalog"
                  ? "Pick OpenAI, Anthropic, Kimi, or another provider from the built-in catalog and enter its API key."
                  : "Connect a relay, a self-hosted server, or any other OpenAI-, Anthropic-, or Gemini-compatible endpoint by its base URL, protocol, and models."
              }
              theme={theme}
            />
            {addMode === "catalog" && catalogRow ? (
              <View style={{ gap: 12 }}>
                <SettingsSelect
                  label="Provider"
                  value={catalogRow.provider}
                  disabled={addBusy}
                  options={addable.map((row) => ({ value: row.provider, label: row.displayName }))}
                  onValueChange={setCatalogTarget}
                />
                <ProviderEditor
                  key={`add:${catalogRow.provider}`}
                  row={catalogRow}
                  namespace={snapshot.namespaces[catalogRow.settingsNs]}
                  writable={writable}
                  embedded
                  onDone={(next) => finish(catalogRow, next)}
                  onSnapshot={setSnapshot}
                  onCancel={() => setAdding(false)}
                  onBusy={setAddBusy}
                  theme={theme}
                />
              </View>
            ) : null}
            {addMode === "custom" && piAi ? (
              <CustomProviderCard
                namespace={piAi}
                taken={(snapshot.rows ?? []).map((row) => row.provider)}
                writable={writable}
                onDone={(next) => finish(undefined, next)}
                onCancel={() => setAdding(false)}
                onBusy={setAddBusy}
                theme={theme}
              />
            ) : null}
          </Panel>
        ) : (
          <Button label="Add model provider" theme={theme} disabled={!writable || !ready || (!catalogEnabled && !customEnabled)} onPress={openAdd} />
        )
      ) : null}

      <View style={{ gap: 4 }}>
        <Text style={{ color: muted, fontSize: 12 }}>
          dsh stores these settings in the Harness Profile and API keys in its own credentials file. Sessions started after a change use it. Other fields, such as request headers, live in:
        </Text>
        {patchFile ? (
          <Value color={muted} compact={layout.compact}>
            {patchFile}
          </Value>
        ) : null}
        <View style={{ flexDirection: "row" }}>
          <Button label={loading ? "Reloading…" : "Reload"} theme={theme} disabled={loading} onPress={() => void load()} />
        </View>
      </View>

      {deleting ? (
        <Modal title={`Delete ${providerLabel(deleting.row)}?`} open onOpenChange={(open) => !open && !deleting.running && setDeleting(null)}>
          <Modal.Content>
            <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>
              {deleteCredentialRef(deleting.row)
                ? `Deleting ${providerLabel(deleting.row)} removes its configuration and stored API key.`
                : `Deleting ${providerLabel(deleting.row)} removes its configuration. Any credential it uses is managed elsewhere and will be kept.`}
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
