import { describe, expect, test } from "bun:test";
import type { PluginTheme } from "@getpaseo/plugin";
import { fontSizes, leading } from "./typography";

describe("typography", () => {
  test("falls back to Paseo's default sizes on hosts without theme.fontSize", () => {
    const theme = { colors: {} } as unknown as PluginTheme;
    expect(fontSizes(theme)).toEqual({ sm: 12, base: 14, lg: 16, content: 15, code: 12 });
    expect(leading(14)).toBe(20);
  });

  test("follows the host's Interface, Content, and Code sizes when present", () => {
    const theme = {
      colors: {},
      fontSize: { sm: 13, base: 15, lg: 17, xl: 19, "2xl": 21, "3xl": 23, "4xl": 27, content: 17, code: 14 },
    } as unknown as PluginTheme;
    expect(fontSizes(theme)).toEqual({ sm: 13, base: 15, lg: 17, content: 17, code: 14 });
  });
});
