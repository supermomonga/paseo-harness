// Fixed downloads for the Managed Runtime (ADR 10). Clients can only ask the server to install
// these exact artifacts; they never supply URLs or versions.
export type ManagedPlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-x64"
  | "linux-arm64"
  | "win-x64"
  | "win-arm64";

export interface PinnedArchive {
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
}

export const MANAGED_NODE_VERSION = "24.22.3";

// Checksums come from nodejs.org SHASUMS256.txt for v24.22.3, whose signature was verified
// against the nodejs/release-keys keyring when the version was pinned.
const nodeArchive = (file: string, sha256: string, size: number): PinnedArchive => ({
  url: `https://nodejs.org/dist/v${MANAGED_NODE_VERSION}/${file}`,
  sha256,
  size,
});

export const MANAGED_NODE_ARCHIVES: Readonly<Record<ManagedPlatform, PinnedArchive>> = {
  "darwin-arm64": nodeArchive(
    `node-v${MANAGED_NODE_VERSION}-darwin-arm64.tar.gz`,
    "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd",
    53_084_299,
  ),
  "darwin-x64": nodeArchive(
    `node-v${MANAGED_NODE_VERSION}-darwin-x64.tar.gz`,
    "977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7",
    54_395_976,
  ),
  "linux-x64": nodeArchive(
    `node-v${MANAGED_NODE_VERSION}-linux-x64.tar.gz`,
    "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2",
    58_330_843,
  ),
  "linux-arm64": nodeArchive(
    `node-v${MANAGED_NODE_VERSION}-linux-arm64.tar.gz`,
    "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8",
    58_051_304,
  ),
  "win-x64": nodeArchive(
    `node-v${MANAGED_NODE_VERSION}-win-x64.zip`,
    "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f",
    37_762_649,
  ),
  "win-arm64": nodeArchive(
    `node-v${MANAGED_NODE_VERSION}-win-arm64.zip`,
    "b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14",
    33_802_073,
  ),
};

export const MANAGED_DSH_VERSION = "0.4.0-rc.2";

/**
 * The dsh package. Setup installs it with `npm ci` from the manifest and lock in
 * `runtime/dsh`, embedded in `generated/dsh-runtime-files.ts`: every package, dsh and each of its
 * dependencies, comes from the registry at its locked version and integrity (ADR 11, ADR 29).
 */
export const MANAGED_DSH_PACKAGE = {
  name: "@deepseek-ai/dsh",
  version: MANAGED_DSH_VERSION,
} as const;

/**
 * What installs dsh plugins and Skills (ADR 66): pnpm, which dsh's plugin manager runs, and the
 * `skills` CLI. Setup installs both with `npm ci` from the manifest and lock in `runtime/tools`,
 * apart from dsh, so that updating one leaves the other's lock and installation alone.
 */
export const MANAGED_TOOLS = { pnpm: "11.29.1", skills: "1.13.1" } as const;

export function managedPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ManagedPlatform | undefined {
  const key = `${platform === "win32" ? "win" : platform}-${arch}`;
  return Object.hasOwn(MANAGED_NODE_ARCHIVES, key) ? (key as ManagedPlatform) : undefined;
}
