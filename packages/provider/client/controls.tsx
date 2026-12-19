import type { PluginTheme } from "@getpaseo/plugin";
import { useEffect, useRef } from "react";
import { Animated, Easing, Pressable, Text } from "react-native";
import { fontSizes, leading } from "./typography";

export type Tone = "normal" | "accent" | "danger";

/** `#rgb`, `#rrggbb` or `#rrggbbaa` as red, green and blue, or undefined for any other form. */
const rgbOf = (color: string): [number, number, number] | undefined => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim())?.[1];
  if (!hex) return undefined;
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex.slice(0, 6);
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
};

/** `from` moved `share` of the way to `to`, or `fallback` when either is not a hex color. */
const mixColors = (from: string, to: string, share: number, fallback: string): string => {
  const a = rgbOf(from);
  const b = rgbOf(to);
  if (!a || !b) return fallback;
  const [red, green, blue] = a.map((channel, at) => Math.round(channel + (b[at]! - channel) * share));
  return `rgb(${red}, ${green}, ${blue})`;
};

/**
 * An on/off switch drawn like Paseo's own: the size, colors, and slide of the app's `Switch`
 * (pointer size). The plugin theme has no `surface3`, the app's off track, so the off track mixes
 * `surface2` with a fifth of `foregroundMuted`, which matches it in Paseo's themes.
 */
export function Toggle({
  value,
  onValueChange,
  theme,
  label,
  disabled = false,
}: {
  value: boolean;
  onValueChange: (value: boolean) => void;
  theme: PluginTheme;
  label: string;
  disabled?: boolean;
}) {
  const progress = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    const slide = Animated.timing(progress, { toValue: value ? 1 : 0, duration: 180, easing: Easing.inOut(Easing.ease), useNativeDriver: false });
    slide.start();
    return () => slide.stop();
  }, [progress, value]);

  const trackOff = mixColors(theme.colors.surface2, theme.colors.foregroundMuted, 0.2, theme.colors.border);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onValueChange(!value)}
      style={{ justifyContent: "center", opacity: disabled ? 0.5 : 1 }}
    >
      <Animated.View
        style={{
          width: 34,
          height: 20,
          borderRadius: 10,
          padding: 2,
          justifyContent: "center",
          backgroundColor: progress.interpolate({ inputRange: [0, 1], outputRange: [trackOff, theme.colors.accent] }),
        }}
      >
        <Animated.View
          style={{
            width: 16,
            height: 16,
            borderRadius: 8,
            backgroundColor: progress.interpolate({ inputRange: [0, 1], outputRange: ["#ffffff", theme.colors.accentForeground] }),
            transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, 14] }) }],
            shadowColor: "rgba(0, 0, 0, 0.25)",
            shadowOffset: { width: 0, height: 1 },
            shadowRadius: 2,
            shadowOpacity: 1,
            elevation: 2,
          }}
        />
      </Animated.View>
    </Pressable>
  );
}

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
  const font = fontSizes(theme);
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
      <Text style={{ color, fontSize: font.base, lineHeight: leading(font.base) }}>{label}</Text>
    </Pressable>
  );
}

/** A short colored tag, such as a row kind or a job status. */
export function Badge({ label, color, theme }: { label: string; color: string; theme: PluginTheme }) {
  const font = fontSizes(theme);
  return (
    <Text
      style={{
        color,
        borderColor: color,
        borderWidth: 1,
        borderRadius: 4,
        paddingHorizontal: 5,
        fontSize: font.sm,
        lineHeight: leading(font.sm),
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
