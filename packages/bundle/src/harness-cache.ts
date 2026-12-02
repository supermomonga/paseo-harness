import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Provider catalogs and plan readings the Bundle caches in the Harness Home, so a short-lived dsh process rarely waits on the network. */
const cacheDir = () => join(process.env.DSH_HOME || join(homedir(), ".dsh"), "cache", "paseo-harness");

/** A cached JSON file, or undefined when it is missing or unreadable. */
export async function readCache(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(cacheDir(), file), "utf8"));
  } catch {
    return undefined;
  }
}

/** Replaces a cached JSON file in one step, readable only by the user. */
export async function writeCache(file: string, value: unknown): Promise<void> {
  const path = join(cacheDir(), file);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, path);
}

/** Identifies a key in a cache without storing it. */
export const keyId = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 32);
