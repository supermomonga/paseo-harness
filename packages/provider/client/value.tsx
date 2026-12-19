import type { PluginTheme } from "@getpaseo/plugin";
import { Text } from "react-native";
import { fontSizes, leading } from "./typography";

export function Value({ children, color, theme }: { children: string; color: string; theme: PluginTheme }) {
  const font = fontSizes(theme);
  return (
    <Text selectable style={{ color, fontSize: font.base, lineHeight: leading(font.base) }}>
      {children}
    </Text>
  );
}

export const describeError = (cause: unknown, fallback: string): string =>
  cause instanceof Error ? cause.message : fallback;
