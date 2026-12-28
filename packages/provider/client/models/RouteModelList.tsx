import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { routeModelsRpc, type RouteModelsView } from "../../shared/models";
import { adoptChosen, chosenPicked, chosenProblem, commandCodeCandidates } from "../../shared/models-logic";
import { Button } from "../controls";
import { fontSizes } from "../typography";
import { describeError } from "../value";
import { Field, IconButton, Line, MONO } from "./kit";
import { ModelPicker, type PickerState } from "./ModelListEditor";

/**
 * Which of a bundled route's models Paseo lists (ADR 20, ADR 27, ADR 39): every model the key may
 * use, or the ones the user chose, in order. Command Code's models outside the plan are offered
 * nowhere; Experiential Labs and Sakura AI Engine list only what the key may call.
 */
export function RouteModelList({
  provider,
  chosen,
  zdrOnly,
  typedKey,
  onChange,
  disabled,
  theme,
}: {
  /** The route: commandcode, explabs, sakura-ai-engine, mistral-vibe, fireworks-nexus, vercel-token-pass, or routerplus-pass. */
  provider: string;
  /** The chosen model IDs; empty lists every model the plan includes. */
  chosen: readonly string[];
  zdrOnly: boolean;
  /** A key typed into the form and not applied yet, to read the plan with. */
  typedKey: string;
  /** Undefined lists every model. */
  onChange: (chosen: string[] | undefined) => void;
  disabled: boolean;
  theme: PluginTheme;
}) {
  const font = fontSizes(theme);
  const read = useRpc(routeModelsRpc);
  const [data, setData] = useState<{ view: RouteModelsView; key: string } | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const gated = provider === "commandcode";
  const sakura = provider === "sakura-ai-engine";
  const vibe = provider === "mistral-vibe";
  const nexus = provider === "fireworks-nexus";
  const tokenPass = provider === "vercel-token-pass";
  const routerPlusPass = provider === "routerplus-pass";
  const listed = sakura || vibe || nexus || tokenPass || routerPlusPass;
  const label = gated
    ? "Command Code"
    : sakura
      ? "Sakura AI Engine"
      : vibe
        ? "Mistral Vibe"
        : nexus
          ? "Fireworks Nexus"
          : tokenPass
            ? "Vercel Token Pass"
            : routerPlusPass
              ? "RouterPlus Pass"
              : "Experiential Labs";
  const possessive = tokenPass || routerPlusPass ? `${label}'s` : `${label}${label.endsWith("s") ? "'" : "'s"}`;

  const load = async (key: string): Promise<RouteModelsView | undefined> => {
    setLoading(true);
    setError(null);
    try {
      const view = await read({ provider, ...(key ? { apiKey: key } : {}) });
      setData({ view, key });
      return view;
    } catch (cause) {
      setError(describeError(cause, `${possessive} models could not be read.`));
      return undefined;
    } finally {
      setLoading(false);
    }
  };

  // The stored key's plan, read once the editor opens.
  useEffect(() => {
    void load("");
  }, []);

  const view = data?.view;
  const candidates = view ? commandCodeCandidates(view.models, zdrOnly) : [];
  const included = view ? view.models.filter((model) => model.included).length : 0;
  const nameOf = (id: string) => view?.models.find((model) => model.id === id)?.name;

  const openPicker = async () => {
    // A typed key may be on another plan than the stored one.
    const current = data && data.key === typedKey ? data.view : await load(typedKey);
    if (!current) return;
    const offered = commandCodeCandidates(current.models, zdrOnly);
    if (offered.length === 0) setError(`${label} listed no models for ${gated ? "this plan" : "this key"}.`);
    else setPicker({ candidates: offered, picked: chosenPicked(chosen, offered), search: "" });
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= chosen.length) return;
    const next = [...chosen];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };

  const planLine = (() => {
    if (!view)
      return loading ? (gated ? "Reading your plan…" : listed ? `Loading ${possessive} models…` : "Reading the models your key may call…") : undefined;
    if (!view.catalog)
      return gated
        ? "Command Code's model catalog could not be read; the list follows it once it can."
        : `${possessive} model list could not be read. Enter or check the API key; the list follows it once it can.`;
    if (!gated) return listed ? `${label} lists ${view.models.length} models.` : `Your key may call ${view.models.length} models.`;
    if (view.plan === undefined) return "The plan could not be read, so every model is listed. Enter or check the API key.";
    if (view.plan === null) return "No plan is active, so every model is listed.";
    const left = view.models.length - included;
    return `${view.plan.label} plan: it includes ${included} of ${view.models.length} models.${left > 0 ? ` The other ${left} need a higher plan and are not offered.` : ""}`;
  })();

  return (
    <Field
      label="Models"
      info={
        gated
          ? "Paseo's model list shows the models your Command Code plan includes. Choose models to list only those, in the order shown here. Models your plan does not include are left out of both."
          : sakura
            ? `Paseo's model list shows the ${label} models that support tool calls. Choose models to list only those, in the order shown here.`
            : vibe
              ? `Paseo's model list shows the models in Mistral Vibe's catalog. Choose models to list only those, in the order shown here.`
              : nexus
                ? `Paseo's model list shows Nexus Auto and, when your Nexus plan allows choosing open models, Fireworks' coding models. Choose models to list only those, in the order shown here.`
                : tokenPass
                  ? "Paseo's model list shows the models Vercel Token Pass covers. Choose models to list only those, in the order shown here."
                  : routerPlusPass
                    ? "Paseo's model list shows the model RouterPlus Pass covers. Choose models to list only those, in the order shown here."
                    : `Paseo's model list shows every model your ${label} key may call. Choose models to list only those, in the order shown here.`
      }
      theme={theme}
    >
      <View style={{ gap: 8 }}>
        {planLine ? <Line text={planLine} theme={theme} /> : null}
        {error ? <Line text={error} tone="error" theme={theme} /> : null}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button label={loading ? "Reading…" : "Choose models"} theme={theme} disabled={disabled || loading} onPress={() => void openPicker()} />
          {chosen.length > 0 ? <Button label="List all models" theme={theme} disabled={disabled} onPress={() => onChange(undefined)} /> : null}
        </View>
        {picker ? (
          <ModelPicker
            picker={picker}
            wouldEmpty={picker.candidates.every((candidate) => !picker.picked.has(candidate.id))}
            note={
              gated
                ? "These are the models your plan includes. Checked models make up Paseo's list."
                : sakura
                  ? `These are the ${label} models. Checked models make up Paseo's list.`
                  : vibe
                    ? "These are the Mistral Vibe models. Checked models make up Paseo's list."
                    : nexus
                      ? "These are the Fireworks Nexus models. Checked models make up Paseo's list."
                      : tokenPass
                        ? "These are the Vercel Token Pass models. Checked models make up Paseo's list."
                        : routerPlusPass
                          ? "These are the RouterPlus Pass models. Checked models make up Paseo's list."
                          : "These are the models your key may call. Checked models make up Paseo's list."
            }
            onChange={setPicker}
            onAdopt={() => {
              onChange(adoptChosen(chosen, picker.candidates, picker.picked));
              setPicker(null);
            }}
            theme={theme}
          />
        ) : null}
        {chosen.length === 0 ? (
          <Line
            text={
              listed
                ? `Paseo lists every ${label} model${view?.catalog ? ` (${candidates.length})` : ""}.`
                : `Paseo lists every model your ${gated ? "plan includes" : "key may call"}${zdrOnly ? " that supports zero data retention" : ""}${view?.catalog ? ` (${candidates.length})` : ""}.`
            }
            theme={theme}
          />
        ) : (
          <View style={{ gap: 4 }}>
            {chosen.map((id, index) => {
              const problem = chosenProblem(id, view?.catalog ? view.models : undefined, zdrOnly, provider);
              const name = nameOf(id);
              return (
                <View
                  key={id}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 6, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 }}
                >
                  <IconButton icon="ChevronUp" label={`Move ${id} up`} disabled={disabled || index === 0} onPress={() => move(index, -1)} theme={theme} />
                  <IconButton icon="ChevronDown" label={`Move ${id} down`} disabled={disabled || index === chosen.length - 1} onPress={() => move(index, 1)} theme={theme} />
                  <View style={{ flex: 1, gap: 1 }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: font.base }}>
                      {name ?? id}
                    </Text>
                    {name && name !== id ? (
                      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: font.code, fontFamily: MONO }}>
                        {id}
                      </Text>
                    ) : null}
                    {problem ? <Line text={problem} tone="notice" theme={theme} /> : null}
                  </View>
                  <IconButton
                    icon="Trash2"
                    label={`Remove ${id}`}
                    disabled={disabled}
                    onPress={() => {
                      const next = chosen.filter((candidate) => candidate !== id);
                      onChange(next.length === 0 ? undefined : next);
                    }}
                    theme={theme}
                  />
                </View>
              );
            })}
          </View>
        )}
      </View>
    </Field>
  );
}
