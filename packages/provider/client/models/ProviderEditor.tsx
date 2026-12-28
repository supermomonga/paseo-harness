import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { modelsApplyRpc, modelsDiscoverRpc, type ModelsSnapshot, type NamespaceState, type ProviderRow } from "../../shared/models";
import {
  clone,
  fillRetryMode,
  formatCapacity,
  inputFallback,
  isPlainObject,
  keyView,
  catalogLayout,
  layoutOf,
  modelFailure,
  planApply,
  reasoningFailure,
  retryFailure,
  stringAt,
  type Candidate,
  type JsonObject,
  type KeyDraft,
  type ModelRowData,
} from "../../shared/models-logic";
import { protocolLabel, protocolReasoningLevels } from "../../shared/provider-rules";
import { Button } from "../controls";
import { fontSizes } from "../typography";
import { describeError } from "../value";
import { ApiKeyField } from "./ApiKeyField";
import { RouteModelList } from "./RouteModelList";
import { Check, Field, Fold, Line, Segmented, TextBox } from "./kit";
import { ModelListEditor } from "./ModelListEditor";
import { ProxyField, proxyDraftFailure, proxyStep, type ProxyDraft } from "./ProxyField";
import { RetryPolicyEditor } from "./RetryPolicyEditor";

export const CONFLICT = "Someone else changed these settings while this card was open. Close it and reopen to edit the current values.";

const arrayAt = (value: unknown, key: string): ModelRowData[] | undefined =>
  isPlainObject(value) && Array.isArray(value[key]) ? (value[key] as ModelRowData[]) : undefined;

/**
 * One provider's editor, as dsh Web's ProviderEditor: the API key, then customized settings (display
 * name and protocol for custom APIs, base URL, retry policy, and models). Apply writes only what
 * changed, through dsh.
 */
export function ProviderEditor({
  row,
  namespace,
  writable,
  embedded,
  onDone,
  onSnapshot,
  onCancel,
  onBusy,
  applyLabel = "Apply",
  requireKey = false,
  extra,
  proxy,
  theme,
}: {
  row: ProviderRow;
  namespace: NamespaceState | undefined;
  writable: boolean;
  /** Under a row's own heading, or inside the add card: no title. */
  embedded?: boolean;
  /** Applied: the providers as they now stand. */
  onDone: (snapshot: ModelsSnapshot | undefined) => void;
  /** A partly applied save changed dsh's state. */
  onSnapshot: (snapshot: ModelsSnapshot) => void;
  onCancel: () => void;
  onBusy?: (busy: boolean) => void;
  /** The submit button: "Apply" for an edit, "Add provider" when adding. */
  applyLabel?: string;
  /** Adding a provider that serves nothing without a key (the official DeepSeek route). */
  requireKey?: boolean;
  /** Shown after the settings, before the buttons, such as the provider's usage limits. */
  extra?: ReactNode;
  /** The provider's saved proxy, with its password hidden (ADR 26). */
  proxy?: string | undefined;
  theme: PluginTheme;
}) {
  const apply = useRpc(modelsApplyRpc);
  const discover = useRpc(modelsDiscoverRpc);
  const layout = layoutOf(row.settingsNs);
  const font = fontSizes(theme);
  const declared = row.declared === true;
  const effective = row.profile.value;
  const base = row.profile.base;
  const modes = namespace?.retryModes ?? [];
  const [draft, setDraft] = useState<JsonObject>(() => fillRetryMode(clone(isPlainObject(row.profile.user) ? row.profile.user : {}), modes, base));
  const [committed, setCommitted] = useState<unknown>(() => row.profile.user);
  const [version, setVersion] = useState(namespace?.version);
  const [key, setKey] = useState<KeyDraft>({ kind: "untouched" });
  const [proxyDraft, setProxyDraft] = useState<ProxyDraft>({ kind: "untouched" });
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<Candidate[] | undefined>();
  const [catalogState, setCatalogState] = useState<"idle" | "loading" | "failed">("idle");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const disabled = !writable || applying;

  // A catalog route's installed models give the input types of rows that declare none.
  const catalogProvider = layout === "pi-ai" && !declared ? row.provider : undefined;
  useEffect(() => {
    if (catalogProvider === undefined) return;
    let stopped = false;
    setCatalogState("loading");
    discover({ settingsNs: row.settingsNs, request: { provider: catalogProvider } }).then(
      ({ models }) => {
        if (stopped) return;
        setCatalog(models);
        setCatalogState("idle");
      },
      (cause: unknown) => {
        if (stopped) return;
        setCatalogState("failed");
        setCatalogError(describeError(cause, "The installed catalog could not be read."));
      },
    );
    return () => {
      stopped = true;
    };
  }, [catalogProvider, discover, row.settingsNs]);

  useEffect(() => onBusy?.(applying), [applying, onBusy]);

  const computed = keyView({ layout, row, draft, effective, base, key });
  const keyMissing = requireKey && computed.saved === undefined && !(key.kind === "typed" && key.text.trim() !== "");
  // A required key asks for the key itself; environment variables are not used (ADR 62).
  const view = requireKey
    ? {
        ...computed,
        ...(computed.saved === undefined ? { placeholder: "Enter your API key", hint: undefined } : {}),
        failure: computed.failure ?? (keyMissing ? { text: "Enter an API key to continue.", requirement: true } : undefined),
      }
    : computed;
  const overridden = Object.hasOwn(draft, "models");
  const shownModels = overridden ? (arrayAt(draft, "models") ?? []) : (arrayAt(base, "models") ?? []);
  const protocol = stringAt(draft, "api") ?? stringAt(effective, "api");
  const levels = protocolReasoningLevels(protocol, namespace?.reasoningLevels ?? []);
  // Every pi-ai route's models edit reasoning levels, catalog and hand-declared alike: the adapter
  // reads a model's `reasoningEfforts` the same way on both.
  const editsReasoning = layout === "pi-ai" && levels.levels.length > 0;
  const modelProblem = useMemo(() => {
    // Command Code's chosen models are IDs from its catalog, not model rows.
    if (catalogLayout(layout)) return undefined;
    if (overridden) return modelFailure(shownModels) ?? (editsReasoning ? reasoningFailure(shownModels, levels.levels, levels.levelsOnly) : undefined);
    if (editsReasoning && levels.levelsOnly) return reasoningFailure(arrayAt(effective, "models") ?? [], levels.levels, levels.levelsOnly);
    return undefined;
  }, [layout, overridden, shownModels, editsReasoning, levels, effective]);
  const retryProblem = retryFailure(draft.retryPolicy, modes, base);
  const canApply = writable && !applying && layout !== "unknown" && !modelProblem && !retryProblem && !view.failure && !proxyDraftFailure(proxyDraft);

  // Command Code's switches and chosen models: the draft's, else the lower layers'.
  const flagBase = (field: "zdr" | "zdrOnly") => (isPlainObject(base) && typeof base[field] === "boolean" ? (base[field] as boolean) : field === "zdr");
  const flag = (field: "zdr" | "zdrOnly") => (typeof draft[field] === "boolean" ? (draft[field] as boolean) : flagBase(field));
  const chosenModels = (Array.isArray(draft.models) ? draft.models : isPlainObject(base) && Array.isArray(base.models) ? base.models : []).filter(
    (id): id is string => typeof id === "string",
  );

  const setField = (field: string, value: unknown) =>
    setDraft((current) => {
      const next = { ...current };
      if (value === undefined) delete next[field];
      else next[field] = value;
      return next;
    });

  const run = async () => {
    const plan = planApply({ layout, row, draft, committed, effective, base, key, view });
    // The proxy goes last, so a failure in the settings or key steps leaves it unchanged.
    const proxy = proxyStep(row.provider, proxyDraft);
    const steps = proxy ? [...plan.steps, proxy] : plan.steps;
    if (steps.length === 0) return onDone(undefined);
    setApplying(true);
    setError(null);
    try {
      const result = await apply({ steps, versions: plan.settingsStep !== undefined && version !== undefined ? { [row.settingsNs]: version } : {} });
      if (result.failure === undefined) return onDone(result.snapshot);
      onSnapshot(result.snapshot);
      const failed = result.failure.step;
      if (key.kind === "removal" && plan.removalStep !== undefined && failed > plan.removalStep) setKey({ ...key, applied: true });
      if (plan.settingsStep !== undefined && failed > plan.settingsStep) {
        const now = result.snapshot.rows.find((candidate) => candidate.provider === row.provider);
        setCommitted(now?.profile.user);
        setVersion(result.snapshot.namespaces[row.settingsNs]?.version);
        setDraft(plan.next);
      }
      setError(result.failure.conflict ? CONFLICT : result.failure.message);
    } catch (cause) {
      setError(describeError(cause, "dsh could not apply the settings."));
    } finally {
      setApplying(false);
    }
  };

  const baseUrlPlaceholder = (() => {
    if (layout === "deepseek") return "https://api.deepseek.com/anthropic (Default to use DEEPSEEK_BASE_URL)";
    const url = stringAt(effective, "baseURL") ?? row.defaultBaseURL;
    if (url) return url;
    return (row.baseURLEnv ?? []).length > 0 ? "Provider-configured endpoint" : "No default endpoint";
  })();
  const baseUrlHint =
    layout === "deepseek"
      ? "Use an API endpoint compatible with Anthropic Messages."
      : !stringAt(effective, "baseURL") && !row.defaultBaseURL && (row.baseURLEnv ?? []).length > 0
        ? `Provider endpoint configuration: ${(row.baseURLEnv ?? []).join(", ")}`
        : undefined;

  const capacity = (value: unknown, fallback: string) => formatCapacity(value) || fallback;
  const placeholders =
    layout === "deepseek"
      ? {
          context: capacity(isPlainObject(effective) ? effective.defaultContextWindow : undefined, "Uses the provider default"),
          maxTokens: capacity(isPlainObject(effective) ? effective.maxTokens : undefined, "Uses the provider default"),
        }
      : { context: "1M", maxTokens: "128K" };

  const typedKey = key.kind === "typed" ? key.text.trim() : "";
  const fetchBlocked = key.kind === "removal" ? "Apply to clear the saved API key first." : view.failure?.text;

  if (layout === "unknown")
    return (
      <View style={{ gap: 8 }}>
        <Line text={`Other fields live in cordis.patch.yml; edit that section directly. (${row.settingsNs})`} theme={theme} />
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button label="Close" theme={theme} onPress={onCancel} />
        </View>
      </View>
    );

  return (
    <View style={{ gap: 12 }}>
      {embedded ? null : (
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" }}>{row.displayName}</Text>
          {row.displayName !== row.provider ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font.sm }}>{row.provider}</Text> : null}
        </View>
      )}
      {view.hidden ? null : <ApiKeyField view={view} value={key} onChange={setKey} disabled={disabled} theme={theme} />}
      <Fold title="Customized settings" open={open} onToggle={() => setOpen(!open)} theme={theme}>
        {layout === "pi-ai" && declared ? (
          <Field label="Display name" theme={theme}>
            <TextBox
              label="Display name"
              value={typeof draft.displayName === "string" ? draft.displayName : ""}
              placeholder={stringAt(base, "displayName") ?? row.provider}
              disabled={disabled}
              onChangeText={(text) => setField("displayName", text.trim() === "" ? undefined : text)}
              theme={theme}
            />
          </Field>
        ) : null}
        {layout === "commandcode" ? (
          <Field
            label="Zero data retention"
            info="Command Code routes a request with the x-cmd-zdr header only to providers that keep no data. Command Code's model catalog says which models support it."
            theme={theme}
          >
            {(["zdr", "zdrOnly"] as const).map((field) => {
              const fallback = flagBase(field);
              const value = flag(field);
              return (
                <Check
                  key={field}
                  label={field === "zdr" ? "Use zero data retention on models that support it" : "List only models that support zero data retention"}
                  checked={value}
                  disabled={disabled}
                  onToggle={() => setField(field, !value === fallback ? undefined : !value)}
                  theme={theme}
                />
              );
            })}
          </Field>
        ) : layout === "explabs" || layout === "sakura-ai-engine" || layout === "mistral-vibe" || layout === "fireworks-nexus" || layout === "vercel-token-pass" || layout === "routerplus-pass" ? null : (
          <Field label="Base URL" hint={baseUrlHint} theme={theme}>
            <TextBox
              label="Base URL"
              value={typeof draft.baseURL === "string" ? draft.baseURL : ""}
              placeholder={baseUrlPlaceholder}
              mono
              disabled={disabled}
              onChangeText={(text) => setField("baseURL", text.trim() === "" ? undefined : text)}
              theme={theme}
            />
          </Field>
        )}
        <ProxyField provider={row.provider} current={proxy} value={proxyDraft} onChange={setProxyDraft} disabled={disabled} theme={theme} />
        {layout === "pi-ai" && declared ? (
          <Field label="API protocol" theme={theme}>
            <Segmented
              label="API protocol"
              value={protocol ?? ""}
              disabled={disabled}
              options={[
                ...(protocol === undefined ? [{ value: "", label: "Not selected" }] : []),
                ...(namespace?.protocols ?? []).map((value) => ({ value, label: protocolLabel(value) })),
              ]}
              onChange={(value) => value !== "" && setField("api", value)}
              theme={theme}
            />
          </Field>
        ) : null}
        {modes.length > 0 ? (
          <RetryPolicyEditor
            modes={modes}
            base={base}
            policy={draft.retryPolicy}
            onChange={(policy) => setField("retryPolicy", policy)}
            disabled={disabled}
            failure={retryProblem}
            theme={theme}
          />
        ) : null}
        {catalogLayout(layout) ? (
          <RouteModelList
            provider={row.provider}
            chosen={chosenModels}
            zdrOnly={layout === "commandcode" && flag("zdrOnly")}
            typedKey={key.kind === "typed" ? key.text.trim() : ""}
            onChange={(chosen) => setField("models", chosen)}
            disabled={disabled}
            theme={theme}
          />
        ) : (
        <ModelListEditor
          rows={shownModels}
          overridden={overridden}
          onChange={(rows) => setField("models", rows)}
          onReset={() => setField("models", undefined)}
          layout={layout}
          reasoning={editsReasoning ? { offered: levels.levels, levelsOnly: levels.levelsOnly } : undefined}
          inputFallback={(id) =>
            inputFallback({ layout, declared, catalogInput: catalog?.find((model) => model.id === id)?.inputModalities, effective })
          }
          catalogLoading={catalogState === "loading"}
          capacityPlaceholders={placeholders}
          fetch={
            layout === "pi-ai"
              ? {
                  blocked: fetchBlocked,
                  run: async () => {
                    const baseURL = stringAt(draft, "baseURL") ?? stringAt(effective, "baseURL");
                    const { models } = await discover({
                      settingsNs: row.settingsNs,
                      request: {
                        provider: row.provider,
                        ...(baseURL ? { baseURL: baseURL.trim() } : {}),
                        ...(protocol ? { api: protocol } : {}),
                        ...(typedKey ? { apiKey: typedKey } : {}),
                      },
                    });
                    if (catalogProvider !== undefined) setCatalog(models);
                    return models;
                  },
                }
              : undefined
          }
          disabled={disabled}
          theme={theme}
        />
        )}
        {catalogError ? <Line text={catalogError} tone="error" theme={theme} /> : null}
      </Fold>
      {extra}
      {error ? <Line text={error} tone="error" theme={theme} /> : null}
      {modelProblem ? <Line text={modelProblem} theme={theme} /> : null}
      {retryProblem && !open ? <Line text={retryProblem.message} tone="error" theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label={key.kind === "removal" && key.applied ? "Close" : "Cancel"} theme={theme} disabled={applying} onPress={onCancel} />
        <Button label={applying ? "Applying…" : applyLabel} tone="accent" theme={theme} disabled={!canApply} onPress={() => void run()} />
      </View>
    </View>
  );
}
