import type { PluginTheme } from "@getpaseo/plugin";

/**
 * Paseo's default font sizes, for hosts that predate `theme.fontSize` (Paseo 0.20.x).
 * `sm`/`base`/`lg` follow the Interface size, `content` the Content size, and `code` the Code size.
 */
export function fontSizes(theme: PluginTheme) {
  return {
    sm: theme.fontSize?.sm ?? 12,
    base: theme.fontSize?.base ?? 14,
    lg: theme.fontSize?.lg ?? 16,
    content: theme.fontSize?.content ?? 15,
    code: theme.fontSize?.code ?? 12,
  };
}

/** A line height that scales with the font size, using Paseo's ~1.4 ratio for text and code. */
export function leading(size: number): number {
  return Math.round(size * 1.4);
}
