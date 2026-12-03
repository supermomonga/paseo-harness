import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_PROTOCOL_VERSION } from "@supermomonga/paseo-harness-protocol";
import { HarnessProcess, isProfileRace, startupTurn } from "./harness-process.js";

const home = mkdtempSync(join(tmpdir(), "ph-harness-process-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** A stand-in for dsh: fails as dsh does when it reads a half-written profile root, `failures` times, then reports ready. */
function fakeDsh(name: string, failures: number): string {
  const script = join(home, `${name}.mjs`);
  const counter = join(home, `${name}.count`);
  writeFileSync(counter, "0");
  writeFileSync(
    script,
    `import { readFileSync, writeFileSync } from "node:fs";
const count = Number(readFileSync(${JSON.stringify(counter)}, "utf8")) + 1;
writeFileSync(${JSON.stringify(counter)}, String(count));
if (count <= ${failures}) {
  process.stderr.write("ConfigFileError: failed to validate config file cordis.yml\\nTypeError: config file must be a top-level array\\n");
  process.exit(1);
}
process.stdout.write(JSON.stringify({ type: "ready", protocol: ${HARNESS_PROTOCOL_VERSION}, bundleVersion: "test" }) + "\\n");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
`,
  );
  return script;
}

describe("starting dsh", () => {
  test("starts again when dsh read the profile while another dsh rewrote it", async () => {
    const harness = HarnessProcess.spawn({ node: process.execPath, entry: fakeDsh("race-once", 1), home }, { role: "admin", cwd: home, env: {} });
    expect((await harness.ready).bundleVersion).toBe("test");
    expect(harness.stderr()).toContain("starting it again");
    await harness.close(2_000);
  });

  test("gives up after a few lost races, and reports the exit", async () => {
    const harness = HarnessProcess.spawn({ node: process.execPath, entry: fakeDsh("race-always", 9), home }, { role: "admin", cwd: home, env: {} });
    await expect(harness.ready).rejects.toThrow(/top-level array/);
    expect(harness.alive).toBe(false);
  });

  test("lets one start finish before the next begins", async () => {
    const order: string[] = [];
    const first = await startupTurn();
    const second = startupTurn().then((release) => {
      order.push("second");
      release();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    order.push("first done");
    first();
    await second;
    expect(order).toEqual(["first done", "second"]);
    expect(isProfileRace("TypeError: config file must be a top-level array")).toBe(true);
    expect(isProfileRace("some other failure")).toBe(false);
  });
});
