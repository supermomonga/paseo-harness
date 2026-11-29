import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { modelsApplyRpc, modelsDiscoverRpc, type ModelsSnapshot, type NamespaceState } from "../../shared/models";
import { modelFailure, reasoningFailure, routeCheck, type KeyDraft, type ModelRowData } from "../../shared/models-logic";
import {
  apiKeyFailure,
  deriveKeyRef,
  endpointFailure,
  endpointPlaceholder,
  protocolLabel,
  protocolNeedsKey,
  protocolReasoningLevels,
} from "../../shared/provider-rules";
import { Button } from "../controls";
import { describeError } from "../value";
import { ApiKeyField } from "./ApiKeyField";
import { Field, Line, Segmented, TextBox } from "./kit";
import { ModelListEditor } from "./ModelListEditor";
import { CONFLICT } from "./ProviderEditor";

/**
 * "Custom model API", as dsh Web's CustomProviderCard: a relay, a self-hosted server, or any
 * OpenAI-, Anthropic-, or Gemini-compatible endpoint, declared as a pi-ai route.
 */
export function CustomProviderCard({
  namespace,
  taken,
  writable,
  onDone,
  onCancel,
  onBusy,
  theme,
}: {
  namespace: NamespaceState;
  taken: readonly string[];
  writable: boolean;
  /** Created (or committed and then closed): the providers as they now stand. */
  onDone: (snapshot: ModelsSnapshot | undefined) => void;
  onCancel: () => void;
  onBusy?: (busy: boolean) => void;
  theme: PluginTheme;
}) {
  const apply = useRpc(modelsApplyRpc);
  const discover = useRpc(modelsDiscoverRpc);
  const [openedAt] = useState(namespace.version);
  const [route, setRoute] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [baseURL, setBaseURL] = useState("");
  const [protocol, setProtocol] = useState(namespace.protocols[0] ?? "openai-completions");
  const [key, setKey] = useState<KeyDraft>({ kind: "untouched" });
  const [models, setModels] = useState<ModelRowData[]>([]);
  const [committed, setCommitted] = useState<ModelsSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => onBusy?.(busy), [busy, onBusy]);

  const typed = key.kind === "typed" ? key.text : "";
  const routeState = routeCheck(route, taken);
  const urlError = endpointFailure(baseURL);
  const keyShape = apiKeyFailure(typed);
  const keyFailure =
    keyShape === "keyBlank"
      ? { text: "Enter the API key, or leave the field empty if this provider authenticates another way.", requirement: false }
      : keyShape
        ? { text: "This API key is not in a valid format. Please check it.", requirement: false }
        : protocolNeedsKey(protocol) && typed.trim() === ""
          ? { text: "Enter an API key to continue.", requirement: true }
          : undefined;
  const levels = protocolReasoningLevels(protocol, namespace.reasoningLevels);
  const modelProblem = modelFailure(models) ?? reasoningFailure(models, levels.levels, levels.levelsOnly);
  const locked = !writable || busy || committed !== null;
  const ready =
    writable && !busy && route !== "" && routeState.error === undefined && baseURL.trim() !== "" && !urlError && models.length > 0 && !modelProblem && !keyFailure;
  const bottomHint =
    !ready && route !== "" && !routeState.error && !urlError && !keyFailure
      ? baseURL.trim() === ""
        ? "A custom provider needs a base URL."
        : (modelProblem ?? (models.length === 0 ? "A custom provider needs at least one model." : undefined))
      : undefined;

  const create = async () => {
    setBusy(true);
    setError(null);
    const keyValue = typed.trim();
    const ref = deriveKeyRef(route);
    const steps =
      committed !== null
        ? []
        : [
            {
              kind: "settings" as const,
              ns: namespace.ns,
              ops: [
                {
                  op: "set" as const,
                  path: ["providers", route],
                  value: {
                    ...(displayName === "" ? {} : { displayName }),
                    ...(keyValue === "" ? {} : { apiKeyEnv: ref }),
                    api: protocol,
                    baseURL: baseURL.trim(),
                    models: models.map((model) => ({ ...model })),
                  },
                },
              ],
            },
          ];
    const all = keyValue === "" ? steps : [...steps, { kind: "credential.set" as const, ref, value: keyValue }];
    try {
      if (all.length === 0) return onDone(committed ?? undefined);
      const result = await apply({ steps: all, versions: committed === null ? { [namespace.ns]: openedAt } : {} });
      if (result.failure === undefined) return onDone(result.snapshot);
      if (committed === null && steps.length > 0 && result.failure.step > 0) setCommitted(result.snapshot);
      setError(result.failure.conflict ? CONFLICT : result.failure.message);
    } catch (cause) {
      setError(describeError(cause, "dsh could not create the provider."));
    } finally {
      setBusy(false);
    }
  };

  const fetchBlocked = baseURL.trim() === "" ? "Enter the base URL first, then fetch." : (urlError ?? keyFailure?.text);

  return (
    <View style={{ gap: 12 }}>
      <Field label="Provider ID" error={routeState.error} hint={routeState.hint} theme={theme}>
        <TextBox label="Provider ID" placeholder="acme-gateway" value={route} mono invalid={!!routeState.error} disabled={locked} onChangeText={setRoute} theme={theme} />
      </Field>
      <Field label="Display name" theme={theme}>
        <TextBox label="Display name" placeholder={route || "Display name"} value={displayName} disabled={locked} onChangeText={setDisplayName} theme={theme} />
      </Field>
      <Field label="Base URL" error={urlError} theme={theme}>
        <TextBox label="Base URL" placeholder={endpointPlaceholder(protocol)} value={baseURL} mono invalid={!!urlError} disabled={locked} onChangeText={setBaseURL} theme={theme} />
      </Field>
      <Field label="API protocol" theme={theme}>
        <Segmented
          label="API protocol"
          value={protocol}
          disabled={locked}
          options={namespace.protocols.map((value) => ({ value, label: protocolLabel(value) }))}
          onChange={setProtocol}
          theme={theme}
        />
      </Field>
      <ApiKeyField
        view={{ placeholder: "Enter your API key", hint: undefined, failure: keyFailure, helpRefs: [], saved: undefined }}
        value={key}
        onChange={setKey}
        disabled={!writable || busy}
        theme={theme}
      />
      <ModelListEditor
        rows={models}
        overridden={null}
        onChange={setModels}
        layout="pi-ai"
        reasoning={{ offered: levels.levels, levelsOnly: levels.levelsOnly }}
        inputFallback={() => ["text"]}
        catalogLoading={false}
        capacityPlaceholders={{ context: "1M", maxTokens: "128K" }}
        fetch={{
          blocked: fetchBlocked,
          run: async () =>
            (
              await discover({
                settingsNs: namespace.ns,
                request: { baseURL: baseURL.trim(), api: protocol, ...(typed.trim() ? { apiKey: typed.trim() } : {}) },
              })
            ).models,
        }}
        disabled={locked}
        theme={theme}
      />
      {error ? <Line text={error} tone="error" theme={theme} /> : null}
      {bottomHint ? <Line text={bottomHint} theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} disabled={busy} onPress={() => (committed ? onDone(committed) : onCancel())} />
        <Button label={busy ? "Creating…" : "Create provider"} tone="accent" theme={theme} disabled={!ready && committed === null} onPress={() => void create()} />
      </View>
    </View>
  );
}
