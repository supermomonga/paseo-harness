import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedRuntimeInstaller, type SetupState } from "./installer.js";
import { managedLayout } from "./layout.js";

test("setup is running from the moment it starts, so that the settings screen follows it", async () => {
  const data = await mkdtemp(join(tmpdir(), "ph-installer-"));
  try {
    const layout = managedLayout({ XDG_DATA_HOME: data }, "linux-x64")!;
    const installer = new ManagedRuntimeInstaller({
      layout,
      fetch: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch,
      provisionProfile: async () => {},
    });
    const states: SetupState[] = [];
    installer.subscribe((state) => states.push(state));
    expect(installer.start()).toBe(true);
    expect(installer.state()).toEqual({ state: "running", step: "node", phase: "verify" });
    expect(installer.start()).toBe(false);
    await installer.settled();
    expect(states.map(({ state }) => state)).toEqual(["running", "running", "failed"]);
    expect(installer.state()).toMatchObject({ code: "RUNTIME_SETUP_FAILED", message: expect.stringContaining("HTTP 503") });
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});
