import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text } from "react-native";

export type Tone = "normal" | "accent" | "danger";

/** A small bordered button drawn from the theme. */
export function Button({
  label,
  onPress,
  theme,
  tone = "normal",
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  tone?: Tone;
  disabled?: boolean;
}) {
  const color = tone === "danger" ? theme.colors.statusDanger : tone === "accent" ? theme.colors.accentForeground : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: tone === "danger" ? theme.colors.statusDanger : tone === "accent" ? theme.colors.accent : theme.colors.border,
        backgroundColor: tone === "accent" ? theme.colors.accent : theme.colors.surface2,
        opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      <Text style={{ color, fontSize: 13, lineHeight: 18 }}>{label}</Text>
    </Pressable>
  );
}

/** A short colored tag, such as a row kind or a job status. */
export function Badge({ label, color, theme }: { label: string; color: string; theme: PluginTheme }) {
  return (
    <Text
      style={{
        color,
        borderColor: color,
        borderWidth: 1,
        borderRadius: 4,
        paddingHorizontal: 5,
        fontSize: 11,
        lineHeight: 16,
        overflow: "hidden",
        backgroundColor: theme.colors.surface1,
      }}
    >
      {label}
    </Text>
  );
}

export const formatDuration = (ms: number | undefined): string => {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes}m ${Math.round((ms % 60_000) / 1000)}s`;
};

export const formatTokens = (count: number): string => (count >= 10_000 ? `${(count / 1000).toFixed(1)}k` : String(count));
