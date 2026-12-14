// Embeds the Managed Runtime's dsh manifest and lock into the Provider Plugin's source (ADR 29).
// Paseo evaluates a plugin's server code without a file path (ADR 12), so setup writes these
// files into the runtime directory and installs exactly the locked packages with `npm ci`.
//
//   bun scripts/embed-dsh-lock.ts           embed packages/provider/runtime/dsh
//   bun scripts/embed-dsh-lock.ts --check   fail if the embedded copy, the pin, or the approvals are out of date
//   bun scripts/embed-dsh-lock.ts --update  resolve the lock afresh for the pinned dsh, approve its install scripts, then embed
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MANAGED_DSH_PACKAGE } from "../packages/provider/server/runtime/pins.ts";

/**
 * The reviewed install scripts of dsh's dependencies (ADR 31). npm 11.19 and later runs a
 * dependency's install scripts only when the manifest's `allowScripts` approves them. `true` runs
 * them, approved at the locked version; `false` skips them. node-pty and koffi check that their
 * prebuilt binaries load and build from source only when none does, dsh-subprocess-local restores
 * the executable bit of node-pty's helper, and protobufjs checks its dependents' version scheme.
 */
const INSTALL_SCRIPTS: Readonly<Record<string, boolean>> = {
  "@deepseek-ai/dsh-subprocess-local": true,
  koffi: true,
  "node-pty": true,
  protobufjs: true,
};

const root = join(import.meta.dir, "..");
const directory = join(root, "packages", "provider", "runtime", "dsh");
const target = join(root, "packages", "provider", "server", "generated", "dsh-runtime-files.ts");
const check = process.argv.includes("--check");

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

interface LockEntry {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  hasInstallScript?: boolean;
}

/** The manifest's `allowScripts` for a lock: each package with install scripts, approved at its version or denied. */
function approvals(lock: { packages: Record<string, LockEntry> }): Record<string, boolean> {
  const scripted = Object.entries(lock.packages)
    .filter(([path, entry]) => path !== "" && entry.hasInstallScript)
    .map(([path, entry]) => ({ name: entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length), version: entry.version }));
  const unreviewed = [...new Set(scripted.filter(({ name }) => !Object.hasOwn(INSTALL_SCRIPTS, name)).map(({ name, version }) => `${name}@${version}`))];
  if (unreviewed.length > 0)
    fail(`Dependencies in the dsh lock have install scripts nobody reviewed: ${unreviewed.join(", ")}. Read them, then add each to INSTALL_SCRIPTS in scripts/embed-dsh-lock.ts.`);
  const entries = scripted.map(({ name, version }): [string, boolean] => (INSTALL_SCRIPTS[name] ? [`${name}@${version}`, true] : [name, false]));
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

if (process.argv.includes("--update")) {
  // The Managed Runtime's Node.js 24 runs npm 11, which records each native package's libc; npm 10
  // leaves it out, so npm ci would install both the glibc and the musl builds.
  const npmVersion = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
  if (Number(npmVersion.split(".")[0]) < 11) fail(`Resolve the dsh lock with npm 11 or later (Node.js 24), not npm ${npmVersion}.`);
  const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  manifest.dependencies = { [MANAGED_DSH_PACKAGE.name]: MANAGED_DSH_PACKAGE.version };
  await writeFile(join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  // Resolves afresh from the registry's metadata only: no package is installed and no script runs.
  await rm(join(directory, "package-lock.json"), { force: true });
  execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: directory, stdio: "inherit" });
  manifest.allowScripts = approvals(JSON.parse(await readFile(join(directory, "package-lock.json"), "utf8")));
  await writeFile(join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

const files = { "package.json": await readFile(join(directory, "package.json"), "utf8"), "package-lock.json": await readFile(join(directory, "package-lock.json"), "utf8") };
const manifest = JSON.parse(files["package.json"]);
const lock = JSON.parse(files["package-lock.json"]) as { packages: Record<string, LockEntry> };
const locked = lock.packages?.[`node_modules/${MANAGED_DSH_PACKAGE.name}`];
if (manifest.dependencies?.[MANAGED_DSH_PACKAGE.name] !== MANAGED_DSH_PACKAGE.version || locked?.version !== MANAGED_DSH_PACKAGE.version)
  fail(`packages/provider/runtime/dsh does not lock dsh ${MANAGED_DSH_PACKAGE.version}. Run: bun run lock:dsh`);
if (JSON.stringify(lock.packages[""].dependencies) !== JSON.stringify(manifest.dependencies))
  fail("packages/provider/runtime/dsh/package-lock.json does not match its package.json. Run: bun run lock:dsh");
const unlocked = Object.entries(lock.packages).filter(
  ([path, entry]) => path !== "" && !entry.link && !(entry.integrity && entry.resolved?.startsWith("https://registry.npmjs.org/")),
);
if (unlocked.length > 0) fail(`Packages without a registry source and integrity in the dsh lock: ${unlocked.map(([path]) => path).join(", ")}`);
if (JSON.stringify(manifest.allowScripts) !== JSON.stringify(approvals(lock)))
  fail("allowScripts in packages/provider/runtime/dsh/package.json does not cover the lock's install scripts as INSTALL_SCRIPTS decides. Run: bun run lock:dsh");

// Both files decide what npm ci installs and which scripts it runs.
const checksum = createHash("sha256").update(files["package.json"]).update("\0").update(files["package-lock.json"]).digest("hex");
const output = [
  "// Generated by scripts/embed-dsh-lock.ts from packages/provider/runtime/dsh. Do not edit.",
  `/** The SHA-256 of the manifest and the lock below; an install that recorded another one is not this release's. */`,
  `export const DSH_RUNTIME_CHECKSUM = ${JSON.stringify(checksum)};`,
  `export const DSH_LOCKED_PACKAGES = ${Object.keys(lock.packages).length - 1};`,
  `export const DSH_RUNTIME_FILES: Readonly<Record<"package.json" | "package-lock.json", string>> = ${JSON.stringify(files, null, 2)};`,
  "",
].join("\n");
if (check) {
  const current = await readFile(target, "utf8").catch(() => "");
  if (current !== output) fail("packages/provider/server/generated/dsh-runtime-files.ts is out of date. Run: bun run embed");
} else {
  await writeFile(target, output);
  console.log(`Embedded the dsh ${MANAGED_DSH_PACKAGE.version} lock (${Object.keys(lock.packages).length - 1} packages) into ${target}`);
}
