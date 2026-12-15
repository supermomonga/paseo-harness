import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { View } from "react-native";
import type { KeyDraft, KeyView } from "../../shared/models-logic";
import { Button } from "../controls";
import { Field, Line, TextBox } from "./kit";

/**
 * The API key input. Stored keys never reach the screen: a saved key shows dsh's masked preview,
 * and removing it is staged with a button until Apply.
 */
export function ApiKeyField({
  label = "API key",
  view,
  value,
  onChange,
  disabled,
  theme,
}: {
  /** The field's label, such as "Exa API key". */
  label?: string;
  view: Pick<KeyView, "placeholder" | "hint" | "failure" | "helpRefs" | "saved">;
  value: KeyDraft;
  onChange: (key: KeyDraft) => void;
  disabled: boolean;
  theme: PluginTheme;
}) {
  const [reveal, setReveal] = useState(false);
  const typed = value.kind === "typed" ? value.text : "";
  const applied = value.kind === "removal" && value.applied;
  const line = view.failure
    ? { text: view.failure.text, tone: view.failure.requirement ? ("muted" as const) : ("error" as const) }
    : view.hint
      ? { text: view.hint.text, tone: view.hint.tone }
      : undefined;
  return (
    <Field
      label={label}
      info={
        view.helpRefs.length > 0
          ? `Saved credentials are used first. Environment fallbacks, in order: ${view.helpRefs.join(" / ")}. Sources are the launch environment, $cwd/.env, then $DSH_HOME/.env.`
          : undefined
      }
      theme={theme}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ flex: 1 }}>
          <TextBox
            label={label}
            value={typed}
            placeholder={view.placeholder}
            secure={!reveal}
            mono
            invalid={!!view.failure && !view.failure.requirement}
            disabled={disabled || applied}
            onChangeText={(text) => {
              if (text === "") setReveal(false);
              onChange(text === "" ? { kind: "untouched" } : { kind: "typed", text });
            }}
            theme={theme}
          />
        </View>
        {typed !== "" ? <Button label={reveal ? "Hide secret" : "Show secret"} theme={theme} disabled={disabled} onPress={() => setReveal(!reveal)} /> : null}
        {value.kind === "untouched" && view.saved?.writable ? (
          <Button label="Clear saved key" tone="danger" theme={theme} disabled={disabled} onPress={() => onChange({ kind: "removal", ref: view.saved!.ref, applied: false })} />
        ) : null}
        {value.kind === "removal" && !value.applied ? <Button label="Keep saved key" theme={theme} disabled={disabled} onPress={() => onChange({ kind: "untouched" })} /> : null}
      </View>
      {line ? <Line text={line.text} tone={line.tone} theme={theme} /> : null}
    </Field>
  );
}
