import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import { proxyUrlFailure } from "../../shared/provider-rules";
import { Button } from "../controls";
import { Field, Line, TextBox } from "./kit";

/** A provider's proxy as the dialog edits it: unchanged, replaced with a typed URL, or removed. */
export type ProxyDraft = { kind: "untouched" } | { kind: "typed"; text: string } | { kind: "removal" };

/** The step that saves a proxy draft, or none when it is unchanged. */
export function proxyStep(provider: string, draft: ProxyDraft): { kind: "proxy"; provider: string; url: string | null } | undefined {
  if (draft.kind === "typed") return draft.text.trim() === "" ? undefined : { kind: "proxy", provider, url: draft.text.trim() };
  if (draft.kind === "removal") return { kind: "proxy", provider, url: null };
  return undefined;
}

/** Why the draft cannot be saved, or undefined. */
export const proxyDraftFailure = (draft: ProxyDraft): string | undefined =>
  draft.kind === "typed" && draft.text.trim() !== "" ? proxyUrlFailure(draft.text) : undefined;

/**
 * A provider's proxy (ADR 26): the URL its requests go through, kept in dsh's credentials file
 * with the password hidden here.
 */
export function ProxyField({
  provider,
  current,
  value,
  onChange,
  disabled,
  theme,
}: {
  provider: string;
  /** The saved proxy, with its password hidden. */
  current: string | undefined;
  value: ProxyDraft;
  onChange: (draft: ProxyDraft) => void;
  disabled: boolean;
  theme: PluginTheme;
}) {
  const failure = proxyDraftFailure(value);
  const deepseek = provider === "deepseek-official";
  const info = [
    "Requests to this provider go through this HTTP or HTTPS proxy, such as http://user:password@proxy.example:8080. Without one, dsh connects as its environment says (HTTPS_PROXY and the like).",
    deepseek ? "DeepSeek's adapter cannot mark its requests, so every request to its API host goes through this proxy, including web search there." : "",
    "The URL is kept in dsh's credentials file, not in the settings file. Agents started after a change use it.",
  ]
    .filter(Boolean)
    .join(" ");
  if (value.kind === "removal")
    return (
      <Field label="Proxy" info={info} theme={theme}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Line text="The proxy is removed when you apply; requests then connect directly." tone="notice" theme={theme} />
          </View>
          <Button label="Undo" theme={theme} disabled={disabled} onPress={() => onChange({ kind: "untouched" })} />
        </View>
      </Field>
    );
  return (
    <Field label="Proxy" info={info} error={failure} hint={current && value.kind === "untouched" ? `Now: ${current}` : undefined} theme={theme}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <TextBox
            label="Proxy URL"
            value={value.kind === "typed" ? value.text : ""}
            placeholder={current ? "Type a new URL to replace it" : "No proxy (http://host:port)"}
            mono
            invalid={failure !== undefined}
            disabled={disabled}
            onChangeText={(text) => onChange(text === "" ? { kind: "untouched" } : { kind: "typed", text })}
            theme={theme}
          />
        </View>
        {current ? <Button label="Remove" theme={theme} disabled={disabled} onPress={() => onChange({ kind: "removal" })} /> : null}
      </View>
    </Field>
  );
}
