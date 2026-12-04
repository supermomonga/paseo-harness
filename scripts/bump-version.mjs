// Sets the version of both packages: the Provider Plugin and the Bundle it embeds share one.
//   node scripts/bump-version.mjs patch|minor|major|<MAJOR.MINOR.PATCH>
// Prints the new version. Run `bun install` and `bun run build` afterwards.
import { readFile, writeFile } from "node:fs/promises";

const files = ["packages/provider/package.json", "packages/bundle/package.json"].map((path) => new URL(`../${path}`, import.meta.url));
const target = process.argv[2] ?? "";
const read = async (file) => JSON.parse(await readFile(file, "utf8"));

const current = (await read(files[0])).version;
const [major, minor, patch] = current.split(".").map(Number);
const next = /^\d+\.\d+\.\d+$/u.test(target)
  ? target
  : target === "major"
    ? `${major + 1}.0.0`
    : target === "minor"
      ? `${major}.${minor + 1}.0`
      : target === "patch"
        ? `${major}.${minor}.${patch + 1}`
        : undefined;
if (next === undefined) {
  console.error(`Usage: node scripts/bump-version.mjs patch|minor|major|MAJOR.MINOR.PATCH (got "${target}")`);
  process.exit(1);
}
for (const file of files) {
  const manifest = await read(file);
  manifest.version = next;
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
}
console.log(next);
