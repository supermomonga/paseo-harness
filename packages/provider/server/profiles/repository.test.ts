import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseAddress, parsePinned, pinnedSpec, scanFolder } from "./repository.js";

const COMMIT = "811e97c35211f1fb1e360588c7380316aa0a6d94";

describe("parseAddress", () => {
  const github = (path: string, ref?: string) => ({ kind: "repository", url: `https://github.com/${path}.git`, ...(ref ? { ref } : {}) });
  test("a GitHub repository, in each form people copy", () => {
    for (const address of ["acme/kit", "github:acme/kit", "https://github.com/acme/kit", "https://github.com/acme/kit.git", "git+https://github.com/acme/kit.git", "https://github.com/acme/kit/", "https://github.com/acme/kit/issues?q=1"])
      expect(parseAddress(address), address).toEqual(github("acme/kit") as never);
    expect(parseAddress("acme/kit#v1.2")).toEqual(github("acme/kit", "v1.2") as never);
    expect(parseAddress("https://github.com/acme/kit/tree/main/packages/tool")).toEqual(github("acme/kit", "main") as never);
    expect(parseAddress("https://github.com/acme/kit/commit/811e97c")).toEqual(github("acme/kit", "811e97c") as never);
  });

  test("other repositories, folders, tarballs, and npm packages", () => {
    expect(parseAddress("git@example.com:team/kit.git")).toEqual({ kind: "repository", url: "git@example.com:team/kit.git" });
    expect(parseAddress("ssh://git@example.com/team/kit#main")).toEqual({ kind: "repository", url: "ssh://git@example.com/team/kit", ref: "main" });
    expect(parseAddress("file:///srv/kit")).toEqual({ kind: "repository", url: "file:///srv/kit" });
    expect(parseAddress("/srv/kit")).toEqual({ kind: "folder", path: "/srv/kit" });
    expect(parseAddress("~/kit", "/home/a")).toEqual({ kind: "folder", path: join("/home/a", "kit") });
    for (const spec of ["/srv/kit.tgz", "https://example.com/kit-1.0.0.tgz", "dsh-kit", "dsh-kit@1.2.3", "@acme/kit", "@acme/kit@latest"]) expect(parseAddress(` ${spec} `)).toEqual({ kind: "package", spec });
  });

  test("what git or pnpm could run or read as an option is refused", () => {
    for (const address of ["", "-u", "--upload-pack=x", "ext::sh -c id", "https://-oProxyCommand=x/a", "acme/kit#--force", "acme/kit#a b", "javascript:alert(1)", "a\nb", "git@host:-x", "./kit", "http://"]) expect(() => parseAddress(address), JSON.stringify(address)).toThrow();
  });
});

test("a pinned address names the same repository, commit, and folder again", () => {
  const spec = pinnedSpec("https://github.com/acme/kit.git", COMMIT, "packages/tool");
  expect(spec).toBe(`git+https://github.com/acme/kit.git#${COMMIT}&path:/packages/tool`);
  expect(parsePinned(spec)).toEqual({ url: "https://github.com/acme/kit.git", commit: COMMIT, path: "packages/tool" });
  expect(parsePinned(pinnedSpec("git@example.com:team/kit.git", COMMIT, ""))).toEqual({ url: "ssh://git@example.com/team/kit.git", commit: COMMIT, path: "" });
  expect(parsePinned(`github:acme/kit#${COMMIT}`)).toEqual({ url: "https://github.com/acme/kit.git", commit: COMMIT, path: "" });
  expect(["1.2.3", "github:acme/kit#main", "file:../kit"].map(parsePinned)).toEqual([undefined, undefined, undefined]);
});

describe("scanFolder", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "ph-scan-"));
    const write = async (path: string, text: string) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    };
    const manifest = (name: string, dsh?: object) => JSON.stringify({ name, version: "1.0.0", description: `About ${name}`, ...(dsh ? { dsh } : {}) });
    const skill = (name: string) => `---\nname: ${name}\ndescription: About ${name}\n---\n`;
    await write("package.json", manifest("root"));
    await write("packages/tool/package.json", manifest("tool", { bundle: { patch: "./cordis.patch.yml" } }));
    await write("packages/tool/skills/inner/SKILL.md", skill("inner"));
    await write("packages/library/package.json", manifest("library"));
    await write("skills/notes/SKILL.md", skill("notes"));
    await write(".claude/skills/notes/SKILL.md", skill("notes"));
    await write("node_modules/other/package.json", manifest("other", { bundle: {} }));
    await write(".hidden/SKILL.md", skill("hidden"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  test("finds plugins and Skills, without a plugin's own Skills, copies, and packages of others", async () => {
    expect(await scanFolder(root)).toEqual({
      plugins: [{ name: "tool", version: "1.0.0", description: "About tool", path: "packages/tool" }],
      skills: [{ name: "notes", description: "About notes", path: ".claude/skills/notes" }],
    });
  });
});
