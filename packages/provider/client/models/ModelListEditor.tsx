import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  adoptPicked,
  changedLevelValue,
  defaultPicked,
  effortEntries,
  formatCapacity,
  initialEfforts,
  nextLevel,
  parseCapacity,
  reasoningDefault,
  reasoningRowFailure,
  type Candidate,
  type JsonObject,
  type Layout,
  type ModelRowData,
} from "../../shared/models-logic";
import { Button } from "../controls";
import { fontSizes } from "../typography";
import { Check, Field, IconButton, Line, MONO, Segmented, TextBox } from "./kit";

export interface FetchSource {
  /** Why fetching is blocked, or undefined. */
  blocked?: string | undefined;
  run: () => Promise<Candidate[]>;
}

export interface ModelListProps {
  rows: readonly ModelRowData[];
  /** Editors: whether the user layer owns the list (null for the create card). */
  overridden: boolean | null;
  onChange: (rows: ModelRowData[]) => void;
  onReset?: (() => void) | undefined;
  layout: Layout;
  /** The levels a pi-ai route's models may declare; undefined hides reasoning levels. */
  reasoning?: { offered: readonly string[]; levelsOnly: boolean } | undefined;
  inputFallback: (id: string) => string[];
  catalogLoading: boolean;
  capacityPlaceholders: { context: string; maxTokens: string };
  fetch?: FetchSource | undefined;
  disabled: boolean;
  theme: PluginTheme;
}

let nextKey = 0;
const freshKeys = (count: number) => Array.from({ length: count }, () => `m${nextKey++}`);

/** The model list of a provider, as dsh Web's ModelListEditor. */
export function ModelListEditor(props: ModelListProps) {
  const { rows, overridden, onChange, onReset, layout, reasoning, disabled, theme } = props;
  const font = fontSizes(theme);
  const [keys, setKeys] = useState(() => freshKeys(rows.length));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [buffers, setBuffers] = useState<Record<string, string>>({});
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const keysRef = useRef(keys);
  keysRef.current = keys;

  // Rows replaced from outside (restore defaults, picker) get new keys.
  useEffect(() => {
    if (keysRef.current.length !== rows.length) setKeys(freshKeys(rows.length));
  }, [rows.length]);

  const inputField = layout === "deepseek" ? "inputModalities" : "input";
  const update = (index: number, patch: (row: JsonObject) => JsonObject) => onChange(rows.map((row, i) => (i === index ? patch({ ...row }) : row)));
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[index], next[target]] = [next[target]!, next[index]!];
    const nextKeys = [...keys];
    [nextKeys[index], nextKeys[target]] = [nextKeys[target]!, nextKeys[index]!];
    setKeys(nextKeys);
    onChange(next);
  };
  const remove = (index: number) => {
    setKeys(keys.filter((_, i) => i !== index));
    onChange(rows.filter((_, i) => i !== index));
  };
  const add = () => {
    setKeys([...keys, ...freshKeys(1)]);
    onChange([...rows, { id: "" }]);
  };

  const runFetch = async () => {
    if (!props.fetch) return;
    setFetching(true);
    setFetchError(null);
    try {
      const listed = await props.fetch.run();
      const seen = new Set<string>();
      const candidates = listed.filter((candidate) => !seen.has(candidate.id) && seen.add(candidate.id));
      if (candidates.length === 0) setFetchError("The provider listed no models. Add them by hand.");
      else setPicker({ candidates, picked: defaultPicked(rows, candidates), search: "" });
    } catch (cause) {
      setFetchError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setFetching(false);
    }
  };

  const capacityText = (key: string, field: "contextWindow" | "maxTokens", value: unknown) => buffers[`${key}:${field}`] ?? formatCapacity(value);

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" }}>Models</Text>
        {overridden !== null ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: font.sm }}>{overridden ? "Customized model catalog" : "Using the adapter defaults"}</Text>
        ) : null}
      </View>
      {(overridden && onReset) || props.fetch ? (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {props.fetch ? (
            <Button label={fetching ? "Asking the provider…" : "Fetch available models"} theme={theme} disabled={disabled || fetching || props.fetch.blocked !== undefined} onPress={() => void runFetch()} />
          ) : null}
          {overridden && onReset ? <Button label="Restore defaults" theme={theme} disabled={disabled} onPress={onReset} /> : null}
        </View>
      ) : null}
      {props.fetch?.blocked ? <Line text={props.fetch.blocked} theme={theme} /> : null}
      {fetchError ? <Line text={fetchError} tone="error" theme={theme} /> : null}
      {picker ? (
        <ModelPicker
          picker={picker}
          wouldEmpty={rows.length > 0 && adoptPicked(rows, picker.candidates, picker.picked).length === 0}
          onChange={setPicker}
          onAdopt={() => {
            onChange(adoptPicked(rows, picker.candidates, picker.picked));
            setPicker(null);
          }}
          theme={theme}
        />
      ) : null}
      {rows.length === 0 ? <Line text="No models will be shown in the selector. Unlisted IDs can still be sent directly." theme={theme} /> : null}
      {rows.map((row, index) => {
        const key = keys[index] ?? `i${index}`;
        const open = !!expanded[key];
        const id = typeof row.id === "string" ? row.id : "";
        const declaredInput = Array.isArray(row[inputField]) && (row[inputField] as unknown[]).length > 0 ? (row[inputField] as string[]) : undefined;
        const shownInput = declaredInput ?? props.inputFallback(id);
        const setInput = (type: string) => {
          const set = new Set(shownInput);
          if (set.has(type)) set.delete(type);
          else set.add(type);
          const next = ["text", "image"].filter((candidate) => set.has(candidate));
          update(index, (copy) => {
            copy[inputField] = next;
            if (layout === "deepseek" && !next.includes("image")) {
              delete copy.imagePixelBudget;
              delete copy.imageTargetBytes;
            }
            return copy;
          });
        };
        const setCapacity = (field: "contextWindow" | "maxTokens", text: string) => {
          setBuffers({ ...buffers, [`${key}:${field}`]: text });
          const value = parseCapacity(text);
          update(index, (copy) => {
            if (value === undefined) delete copy[field];
            else copy[field] = value;
            return copy;
          });
        };
        const respell = (field: "contextWindow" | "maxTokens") => {
          if (layout !== "deepseek") return;
          const value = row[field];
          if (value === undefined || (typeof value === "number" && Number.isFinite(value))) {
            const next = { ...buffers };
            delete next[`${key}:${field}`];
            setBuffers(next);
          }
        };
        return (
          <View key={key} style={{ gap: 8, padding: 8, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface0 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <IconButton icon="ChevronUp" label={`Move model ${index + 1} up`} disabled={disabled || index === 0} onPress={() => move(index, -1)} theme={theme} />
              <IconButton icon="ChevronDown" label={`Move model ${index + 1} down`} disabled={disabled || index === rows.length - 1} onPress={() => move(index, 1)} theme={theme} />
              <View style={{ flex: 1 }}>
                <TextBox
                  label={`Model ID ${index + 1}`}
                  placeholder="Model ID"
                  value={id}
                  mono
                  disabled={disabled}
                  onChangeText={(text) => update(index, (copy) => ({ ...copy, id: text }))}
                  onBlur={() => {
                    if (layout === "deepseek" && id !== id.trim()) update(index, (copy) => ({ ...copy, id: id.trim() }));
                  }}
                  theme={theme}
                />
              </View>
              <IconButton icon={open ? "ChevronsDownUp" : "Settings2"} label={`Model options ${index + 1}`} onPress={() => setExpanded({ ...expanded, [key]: !open })} theme={theme} />
              <IconButton icon="Trash2" label={`Delete model ${index + 1}`} disabled={disabled} onPress={() => remove(index)} theme={theme} />
            </View>
            {open ? (
              <View style={{ gap: 10 }}>
                <Field label="Display name" theme={theme}>
                  <TextBox
                    label={`Display name ${index + 1}`}
                    placeholder="Display name"
                    value={typeof row.name === "string" ? row.name : ""}
                    disabled={disabled}
                    onChangeText={(text) =>
                      update(index, (copy) => {
                        if (text === "") delete copy.name;
                        else copy.name = text;
                        return copy;
                      })
                    }
                    theme={theme}
                  />
                </Field>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Field label="Context window" theme={theme}>
                      <TextBox
                        label={`Context window ${index + 1}`}
                        placeholder={props.capacityPlaceholders.context}
                        value={capacityText(key, "contextWindow", row.contextWindow)}
                        disabled={disabled}
                        onChangeText={(text) => setCapacity("contextWindow", text)}
                        onBlur={() => respell("contextWindow")}
                        theme={theme}
                      />
                    </Field>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Field label="Max output tokens" theme={theme}>
                      <TextBox
                        label={`Max output tokens ${index + 1}`}
                        placeholder={props.capacityPlaceholders.maxTokens}
                        value={capacityText(key, "maxTokens", row.maxTokens)}
                        disabled={disabled}
                        onChangeText={(text) => setCapacity("maxTokens", text)}
                        onBlur={() => respell("maxTokens")}
                        theme={theme}
                      />
                    </Field>
                  </View>
                </View>
                <Field label="Input types" theme={theme}>
                  <View style={{ flexDirection: "row", gap: 14 }}>
                    {(["text", "image"] as const).map((type) => (
                      <Check
                        key={type}
                        label={type === "text" ? "Text" : "Image"}
                        checked={shownInput.includes(type)}
                        disabled={disabled || props.catalogLoading || (shownInput.length === 1 && shownInput.includes(type))}
                        onToggle={() => setInput(type)}
                        theme={theme}
                      />
                    ))}
                  </View>
                </Field>
                {reasoning && reasoning.offered.length > 0 ? (
                  <ReasoningLevels
                    index={index}
                    value={row.reasoningEfforts}
                    offered={reasoning.offered}
                    levelsOnly={reasoning.levelsOnly}
                    disabled={disabled}
                    onChange={(value) =>
                      update(index, (copy) => {
                        if (value === undefined) delete copy.reasoningEfforts;
                        else copy.reasoningEfforts = value;
                        return copy;
                      })
                    }
                    theme={theme}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
      <View style={{ flexDirection: "row" }}>
        <Button label="Add model" theme={theme} disabled={disabled} onPress={add} />
      </View>
    </View>
  );
}

function ReasoningLevels({
  index,
  value,
  offered,
  levelsOnly,
  disabled,
  onChange,
  theme,
}: {
  index: number;
  value: unknown;
  offered: readonly string[];
  levelsOnly: boolean;
  disabled: boolean;
  onChange: (value: JsonObject | undefined) => void;
  theme: PluginTheme;
}) {
  const entries = effortEntries(value);
  const [buffers, setBuffers] = useState<Record<number, string>>({});
  const failure = reasoningRowFailure(value, offered, levelsOnly);
  const write = (next: Array<[string, unknown]>) => onChange(Object.fromEntries(next));
  return (
    <Field
      label="Reasoning levels"
      info="The API value is sent in the request's reasoning-effort field, such as OpenAI's reasoning_effort. It defaults to the level name; where the provider's API documentation specifies a different value, follow it. Add Off only for a model that can turn reasoning off; it needs no value."
      error={failure}
      trailing={<Check label="On" checked={entries !== undefined} disabled={disabled} onToggle={() => onChange(entries === undefined ? initialEfforts(offered) : undefined)} theme={theme} />}
      theme={theme}
    >
      {entries === undefined ? (
        <Line text="Off: a model in the installed catalog keeps the catalog's levels; any other model does not reason, and the model picker offers it no level." theme={theme} />
      ) : (
        <View style={{ gap: 6 }}>
          {entries.map(([level, api], i) => {
            const used = entries.map(([candidate]) => candidate);
            const choices = [...(offered.includes(level) ? [] : [level]), ...offered.filter((candidate) => candidate === level || !used.includes(candidate))];
            const fixed = level === "off" || levelsOnly;
            return (
              <View key={`${level}:${i}`} style={{ gap: 4, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
                <Segmented
                  label={`Level ${i + 1} of model ${index + 1}`}
                  value={level}
                  disabled={disabled}
                  options={choices.map((choice) => ({ value: choice, label: choice }))}
                  onChange={(newLevel) => write(entries.map((entry, j) => (j === i ? [newLevel, changedLevelValue(level, api, newLevel, levelsOnly)] : entry)))}
                  theme={theme}
                />
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ flex: 1 }}>
                    <TextBox
                      label={`${level} API value`}
                      placeholder={level === "off" ? "Turns reasoning off" : level}
                      value={buffers[i] ?? (typeof api === "string" ? api : "")}
                      disabled={disabled || fixed}
                      mono
                      onChangeText={(text) => {
                        setBuffers({ ...buffers, [i]: text });
                        write(entries.map((entry, j) => (j === i ? [level, text.trim() === "" ? reasoningDefault(level) : text.trim()] : entry)));
                      }}
                      onBlur={() => {
                        const next = { ...buffers };
                        delete next[i];
                        setBuffers(next);
                      }}
                      theme={theme}
                    />
                  </View>
                  <IconButton icon="Trash2" label={`Delete level ${level}`} disabled={disabled} onPress={() => write(entries.filter((_, j) => j !== i))} theme={theme} />
                </View>
              </View>
            );
          })}
          <View style={{ flexDirection: "row" }}>
            <Button
              label="Add level"
              theme={theme}
              disabled={disabled || nextLevel(entries.map(([level]) => level), offered) === undefined}
              onPress={() => {
                const level = nextLevel(entries.map(([candidate]) => candidate), offered);
                if (level !== undefined) write([...entries, [level, reasoningDefault(level)]]);
              }}
            />
          </View>
        </View>
      )}
    </Field>
  );
}

export interface PickerState {
  candidates: Candidate[];
  picked: Set<string>;
  search: string;
}

/** A searchable checklist of a provider's models; the checked ones make up the list. */
export function ModelPicker({
  picker,
  wouldEmpty,
  note = "These are the models this provider has available. Checked models make up the list.",
  onChange,
  onAdopt,
  theme,
}: {
  picker: PickerState;
  /** Adopting would leave the list empty. */
  wouldEmpty: boolean;
  note?: string;
  onChange: (picker: PickerState | null) => void;
  onAdopt: () => void;
  theme: PluginTheme;
}) {
  const font = fontSizes(theme);
  const query = picker.search.trim().toLowerCase();
  const visible = useMemo(
    () => picker.candidates.filter((candidate) => query === "" || candidate.id.toLowerCase().includes(query) || (candidate.name ?? "").toLowerCase().includes(query)),
    [picker.candidates, query],
  );
  const allVisible = visible.length > 0 && visible.every((candidate) => picker.picked.has(candidate.id));
  const toggleAll = () => {
    const picked = new Set(picker.picked);
    for (const candidate of visible) {
      if (allVisible) picked.delete(candidate.id);
      else picked.add(candidate.id);
    }
    onChange({ ...picker, picked });
  };
  return (
    <View style={{ gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.accent, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" }}>Choose models</Text>
      <Line text={note} theme={theme} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <TextBox label="Search models" placeholder="Search models" value={picker.search} onChangeText={(search) => onChange({ ...picker, search })} theme={theme} />
        </View>
        <Button label={allVisible ? "Deselect all" : "Select all"} theme={theme} disabled={visible.length === 0} onPress={toggleAll} />
      </View>
      {visible.length === 0 ? <Line text="No matching models." theme={theme} /> : null}
      <ScrollView style={{ maxHeight: 320 }} nestedScrollEnabled>
        <View style={{ gap: 2 }}>
          {visible.map((candidate) => (
            <View key={candidate.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Check
                label={candidate.id}
                checked={picker.picked.has(candidate.id)}
                onToggle={() => {
                  const picked = new Set(picker.picked);
                  if (picked.has(candidate.id)) picked.delete(candidate.id);
                  else picked.add(candidate.id);
                  onChange({ ...picker, picked });
                }}
                theme={theme}
              />
              {candidate.name && candidate.name !== candidate.id ? (
                <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font.code, fontFamily: MONO }}>
                  {candidate.name}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      </ScrollView>
      {wouldEmpty ? <Line text="Keep at least one model checked." tone="notice" theme={theme} /> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button label="Cancel" theme={theme} onPress={() => onChange(null)} />
        <Button label="Update list" tone="accent" theme={theme} disabled={wouldEmpty} onPress={onAdopt} />
      </View>
    </View>
  );
}
