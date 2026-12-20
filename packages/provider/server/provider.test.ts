import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROFILE_NAME } from "./protocol.js";
import { providerCommand } from "./provider.js";
import { managedLayout, OVERRIDE_ENV } from "./runtime/layout.js";

describe("provider command", () => {
  test("uses the Managed Runtime when it is installed", () => {
    const root = mkdtempSync(join(tmpdir(), "ph-provider-command-"));
    try {
      const environment = { XDG_DATA_HOME: root };
      const layout = managedLayout(environment)!;
      mkdirSync(join(layout.node.executable, ".."), { recursive: true });
      mkdirSync(join(layout.dsh.entry, ".."), { recursive: true });
      writeFileSync(layout.node.executable, "");
      writeFileSync(layout.dsh.entry, "");
      expect(providerCommand(environment)).toEqual([
        layout.node.executable,
        layout.dsh.entry,
        "--profile",
        PROFILE_NAME,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("uses the runtime override when both files exist", () => {
    const root = mkdtempSync(join(tmpdir(), "ph-provider-override-"));
    try {
      const node = join(root, "node");
      const dsh = join(root, "dsh.mjs");
      writeFileSync(node, "");
      writeFileSync(dsh, "");
      expect(
        providerCommand({ [OVERRIDE_ENV.node]: node, [OVERRIDE_ENV.dsh]: dsh }),
      ).toEqual([node, dsh, "--profile", PROFILE_NAME]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("falls back to the running Node.js before the runtime is installed, so status() reports setup", () => {
    const root = mkdtempSync(join(tmpdir(), "ph-provider-fallback-"));
    try {
      expect(providerCommand({ XDG_DATA_HOME: root })).toEqual([process.execPath]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
