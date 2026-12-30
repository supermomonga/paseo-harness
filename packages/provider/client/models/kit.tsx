import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, SettingsSection, TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { fontSizes, leading } from "../typography";

export type Tone = "muted" | "success" | "notice" | "error";

export const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

export function toneColor(theme: PluginTheme, tone: Tone): string {
  switch (tone) {
    case "success":
      return theme.colors.statusSuccess;
    case "notice":
      return theme.colors.statusWarning;
    case "error":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

/** One line of status or validation text. */
export function Line({ text, tone = "muted", theme }: { text: string; tone?: Tone; theme: PluginTheme }) {
  const font = fontSizes(theme);
  return (
    <Text accessibilityRole={tone === "error" ? "alert" : undefined} style={{ color: toneColor(theme, tone), fontSize: font.sm, lineHeight: leading(font.sm) }}>
      {text}
    </Text>
  );
}

/** A labelled control with an optional explanation, and a hint or error under it. */
export function Field({
  label,
  info,
  hint,
  hintTone = "muted",
  error,
  trailing,
  children,
  theme,
}: {
  label: string;
  /** An explanation behind an info icon beside the label. */
  info?: string | undefined;
  hint?: string | undefined;
  hintTone?: Tone;
  error?: string | undefined;
  trailing?: ReactNode;
  children: ReactNode;
  theme: PluginTheme;
}) {
  const font = fontSizes(theme);
  if (info)
    // Paseo's own section heading draws its info tooltip above everything; a plugin cannot.
    return (
      <SettingsSection title={label} info={info} trailing={trailing}>
        <View style={{ gap: 4 }}>
          {children}
          {error ? <Line text={error} tone="error" theme={theme} /> : hint ? <Line text={hint} tone={hintTone} theme={theme} /> : null}
        </View>
      </SettingsSection>
    );
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {/* Matches the headings of Paseo's settings sections, which fields with an explanation use. */}
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: font.sm, paddingHorizontal: 4 }}>{label}</Text>
        {trailing}
      </View>
      {children}
      {error ? <Line text={error} tone="error" theme={theme} /> : hint ? <Line text={hint} tone={hintTone} theme={theme} /> : null}
    </View>
  );
}

/** A controlled single-line text input drawn from the theme. */
export function TextBox({
  value,
  onChangeText,
  placeholder,
  secure,
  disabled,
  invalid,
  numeric,
  mono,
  onBlur,
  onSubmit,
  multiline,
  minHeight,
  label,
  theme,
}: {
  value: string;
  onChangeText: (text: string) => void;
  /** Several lines of prose, such as a prompt; Enter starts a new line. */
  multiline?: boolean;
  /** The minimum height of a multiline box in pixels; 96 when omitted. */
  minHeight?: number;
  placeholder?: string | undefined;
  secure?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  numeric?: "integer" | "decimal";
  mono?: boolean;
  onBlur?: () => void;
  onSubmit?: () => void;
  label: string;
  theme: PluginTheme;
}) {
  const font = fontSizes(theme);
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={theme.colors.foregroundMuted}
      secureTextEntry={secure}
      editable={!disabled}
      accessibilityLabel={label}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={numeric === "integer" ? "number-pad" : numeric === "decimal" ? "decimal-pad" : "default"}
      onBlur={onBlur}
      onSubmitEditing={multiline ? undefined : onSubmit}
      multiline={multiline}
      style={{
        ...(multiline ? { minHeight: minHeight ?? 96, textAlignVertical: "top" as const } : {}),
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface2,
        borderColor: invalid ? theme.colors.statusDanger : theme.colors.border,
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 8,
        paddingVertical: 6,
        fontSize: mono ? font.code : font.base,
        opacity: disabled ? 0.6 : 1,
        ...(mono ? { fontFamily: MONO } : {}),
      }}
    />
  );
}

export function Check({
  label,
  description,
  checked,
  onToggle,
  disabled,
  prose = false,
  theme,
}: {
  label: string;
  /** A muted second line under the label: an ID, unless `prose` says it is a sentence. */
  description?: string | undefined;
  prose?: boolean;
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
  theme: PluginTheme;
}) {
  const font = fontSizes(theme);
  const lines = description !== undefined && description !== "";
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={lines ? `${label}, ${description}` : label}
      accessibilityState={{ checked, disabled: !!disabled }}
      aria-checked={checked}
      disabled={disabled}
      onPress={onToggle}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: lines ? 4 : 2, opacity: disabled ? 0.5 : 1 }}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 3,
          borderWidth: 1,
          borderColor: checked ? theme.colors.accent : theme.colors.border,
          backgroundColor: checked ? theme.colors.accent : theme.colors.surface2,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {checked ? <Icon name="Check" size={12} color={theme.colors.accentForeground} /> : null}
      </View>
      {lines ? (
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: font.base }}>{label}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, ...(prose ? { fontSize: font.sm, lineHeight: leading(font.sm) } : { fontSize: font.code, fontFamily: MONO }) }}>{description}</Text>
        </View>
      ) : (
        <Text style={{ color: theme.colors.foreground, fontSize: font.base }}>{label}</Text>
      )}
    </Pressable>
  );
}

/** A row of mutually exclusive options. */
export function Segmented<Value extends string>({
  options,
  value,
  onChange,
  disabled,
  label,
  theme,
}: {
  options: ReadonlyArray<{ value: Value; label: string; disabled?: boolean }>;
  value: Value;
  onChange: (value: Value) => void;
  disabled?: boolean;
  label: string;
  theme: PluginTheme;
}) {
  const font = fontSizes(theme);
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {options.map((option) => {
        const selected = option.value === value;
        const off = disabled || option.disabled;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected, disabled: !!off }}
            aria-checked={selected}
            disabled={off}
            onPress={() => onChange(option.value)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: selected ? theme.colors.accent : theme.colors.border,
              backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1,
              opacity: off ? 0.5 : 1,
            }}
          >
            <Text style={{ color: selected ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: font.base }}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A collapsible section. */
export function Fold({ title, open, onToggle, children, theme }: { title: string; open: boolean; onToggle: () => void; children: ReactNode; theme: PluginTheme }) {
  const font = fontSizes(theme);
  return (
    <View style={{ gap: 8 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={title} onPress={onToggle} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foreground, fontSize: font.base, fontWeight: "600" }}>{title}</Text>
      </Pressable>
      {open ? <View style={{ gap: 12, paddingLeft: 8, borderLeftWidth: 1, borderLeftColor: theme.colors.border }}>{children}</View> : null}
    </View>
  );
}

/** A bordered box for one editor or row. */
export function Panel({ children, theme, highlight }: { children: ReactNode; theme: PluginTheme; highlight?: boolean }) {
  return (
    <View
      style={{
        gap: 12,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: highlight ? theme.colors.accent : theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {children}
    </View>
  );
}

/** A small icon-only button. */
export function IconButton({ icon, label, onPress, disabled, theme }: { icon: string; label: string; onPress: () => void; disabled?: boolean; theme: PluginTheme }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ padding: 4, borderRadius: 4, opacity: disabled ? 0.35 : pressed ? 0.6 : 1 })}
    >
      <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}
