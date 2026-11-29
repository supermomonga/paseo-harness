import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { View } from "react-native";
import {
  inheritedRetryMode,
  inheritedRetryValue,
  isPlainObject,
  parseRetryNumber,
  RETRY_CODE_LABELS,
  RETRY_LABELS,
  RETRY_MODE_LABELS,
  switchRetryMode,
  type JsonObject,
  type RetryMode,
} from "../../shared/models-logic";
import type { RetryFieldSpec } from "../../shared/models";
import { Button } from "../controls";
import { Check, Field, Fold, Line, Segmented, TextBox } from "./kit";

const label = (key: string) => RETRY_LABELS[key] ?? key;
const modeLabel = (mode: string) => RETRY_MODE_LABELS[mode] ?? mode;

function setAt(root: JsonObject, path: readonly string[], value: unknown): JsonObject {
  const [head, ...rest] = path;
  if (head === undefined) return root;
  const next = { ...root };
  if (rest.length === 0) {
    if (value === undefined) delete next[head];
    else next[head] = value;
    return next;
  }
  const child = setAt(isPlainObject(next[head]) ? (next[head] as JsonObject) : {}, rest, value);
  // An emptied object goes too, so it inherits again.
  if (Object.keys(child).length === 0) delete next[head];
  else next[head] = child;
  return next;
}

function getAt(root: unknown, path: readonly string[]): unknown {
  let node = root;
  for (const key of path) node = isPlainObject(node) ? node[key] : undefined;
  return node;
}

/**
 * dsh's retry policy for one provider: Default (inherit), Transient errors, or All errors, with
 * each field left empty to inherit.
 */
export function RetryPolicyEditor({
  modes,
  base,
  policy,
  onChange,
  disabled,
  failure,
  theme,
}: {
  modes: readonly RetryMode[];
  base: unknown;
  policy: unknown;
  onChange: (policy: JsonObject | undefined) => void;
  disabled: boolean;
  failure?: { path: string[]; message: string } | undefined;
  theme: PluginTheme;
}) {
  const [buffers, setBuffers] = useState<Record<string, string>>({});
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({ backoff: isPlainObject(policy) && isPlainObject(policy.backoff) }));
  const [extraCodes, setExtraCodes] = useState<string[]>([]);
  const [customCode, setCustomCode] = useState("");
  const inherited = inheritedRetryMode(modes, base);
  const stored = isPlainObject(policy) && modes.some((mode) => mode.mode === policy.mode) ? String(policy.mode) : "";
  const branch = modes.find((mode) => mode.mode === stored);
  const current: JsonObject = isPlainObject(policy) ? policy : {};

  const chooseMode = (mode: string) => {
    setBuffers({});
    const next = modes.find((candidate) => candidate.mode === mode);
    onChange(next ? switchRetryMode(policy, next) : undefined);
  };

  const renderField = (field: RetryFieldSpec, path: string[]) => {
    const key = path.join(".");
    const failed = failure?.path.join(".") === key;
    if (field.kind === "group") {
      return (
        <Fold key={key} title={label(field.key)} open={!!openGroups[key]} onToggle={() => setOpenGroups({ ...openGroups, [key]: !openGroups[key] })} theme={theme}>
          {(field.fields ?? []).map((child) => renderField(child, [...path, child.key]))}
        </Fold>
      );
    }
    if (field.kind === "number") {
      const own = getAt(current, path);
      const text = buffers[key] ?? (own === undefined ? "" : String(own));
      const inheritedValue = inheritedRetryValue(base, path, field);
      return (
        <Field key={key} label={label(field.key)} error={failed ? failure?.message : undefined} theme={theme}>
          <TextBox
            label={label(field.key)}
            value={text}
            placeholder={inheritedValue === undefined ? undefined : String(inheritedValue)}
            numeric={field.integer ? "integer" : "decimal"}
            invalid={failed}
            disabled={disabled}
            onChangeText={(value) => {
              setBuffers({ ...buffers, [key]: value });
              onChange(setAt(current, path, parseRetryNumber(value)));
            }}
            theme={theme}
          />
        </Field>
      );
    }
    // Error codes.
    const own = getAt(current, path);
    const inheritedCodes = (inheritedRetryValue(base, path, field) as string[] | undefined) ?? [];
    const checked: string[] = Array.isArray(own) ? (own as string[]) : inheritedCodes;
    const choices = [...(field.choices ?? [])];
    for (const code of [...inheritedCodes, ...checked, ...extraCodes]) if (!choices.includes(code)) choices.push(code);
    const commit = (codes: string[]) => {
      const same = codes.length === inheritedCodes.length && codes.every((code) => inheritedCodes.includes(code));
      onChange(setAt(current, path, same ? undefined : codes));
    };
    const toggle = (code: string) => {
      const set = new Set(checked);
      if (set.has(code)) set.delete(code);
      else set.add(code);
      commit(choices.filter((choice) => set.has(choice)));
    };
    const add = () => {
      const code = customCode.trim();
      if (code === "") return;
      setCustomCode("");
      if (!choices.includes(code)) setExtraCodes([...extraCodes, code]);
      if (!checked.includes(code)) commit([...checked, code]);
    };
    return (
      <Field key={key} label={label(field.key)} error={failed ? failure?.message : undefined} theme={theme}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 4 }}>
          {choices.map((code) => (
            <Check
              key={code}
              label={RETRY_CODE_LABELS[code] ?? code}
              checked={checked.includes(code)}
              disabled={disabled || (checked.length === 1 && checked.includes(code))}
              onToggle={() => toggle(code)}
              theme={theme}
            />
          ))}
        </View>
        {field.custom ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ flex: 1 }}>
              <TextBox label="Custom error code" placeholder="Custom error code" value={customCode} onChangeText={setCustomCode} onSubmit={add} disabled={disabled} mono theme={theme} />
            </View>
            <Button label="Add" theme={theme} disabled={disabled || customCode.trim() === ""} onPress={add} />
          </View>
        ) : null}
      </Field>
    );
  };

  return (
    <Field label="Retry policy" theme={theme}>
      <Segmented
        label="Retry policy"
        value={stored}
        disabled={disabled}
        onChange={chooseMode}
        options={[{ value: "", label: `Default (${modeLabel(inherited ?? "normal")})` }, ...modes.map((mode) => ({ value: mode.mode, label: modeLabel(mode.mode) }))]}
        theme={theme}
      />
      {stored === "always" ? <Line text="Failed requests retry until they succeed or the turn is stopped." theme={theme} /> : null}
      {branch ? <View style={{ gap: 10, marginTop: 4 }}>{branch.fields.map((field) => renderField(field, [field.key]))}</View> : null}
    </Field>
  );
}
