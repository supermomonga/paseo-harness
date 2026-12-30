// End-to-end tests of Harness profiles (ADR 65, ADR 66): the Provider Plugin prepares the profiles and
// changes their dsh plugins and Skills with the real dsh, pnpm, and `skills`, each test in a Harness
// Home of its own. The tools come from this package's development dependencies.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { startMockLlmServer } from "@deepseek-ai/dsh-llm-mock-server";
import { HarnessProcess } from "../../provider/server/harness-process.js";
import { ProfileOperations } from "../../provider/server/profiles/operations.js";
import { scopeDirectory, skillsDirectory } from "../../provider/server/profiles/files.js";
import { HarnessProfiles } from "../../provider/server/profiles/service.js";
import { SkillLibrary } from "../../provider/server/profiles/skills.js";
import { emptyPrompt, profileVersion } from "../../provider/server/profiles/store.js";
import { MANAGED_TOOLS } from "../../provider/server/runtime/pins.js";
import type { ProfileOperation, ProfileOperationInput } from "../../provider/shared/profiles.js";
import { BUILT_IN_TOOLS } from "../src/modes.js";
import { available, CONTEXT, entry, node, Session, writeDeepSeekKey } from "./support.js";

const run = promisify(execFile);
const PACKAGE = join(import.meta.dir, "..");
const ECHO = join(import.meta.dir, "fixtures", "echo-plugin");
const MODEL = "deepseek-official/deepseek-flash";
/** Each test starts dsh many times, and shares the cores with the others: on a CI runner that can take minutes. */
const TIMEOUT_MS = 180_000;

const until = async <T>(read: () => T | undefined | false | Promise<T | undefined | false>, message: string, timeoutMs = 30_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${message}`);
    await Bun.sleep(50);
  }
};

interface LlmRequest {
  readonly tools: Array<{ name: string; description: string }>;
  readonly text: string;
}

/** The mock LLM server, behind a proxy that keeps what dsh sent. */
async function startLlm(sequence: string[], tool?: { name: string; arguments: object }) {
  const requests: LlmRequest[] = [];
  const mock = await startMockLlmServer({
    apiKey: "mock-key",
    sequence: sequence as never,
    repeatLast: true,
    successText: "Done.",
    ...(tool ? { toolName: tool.name, toolArguments: JSON.stringify(tool.arguments) } : {}),
  });
  const front: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const text = Buffer.concat(chunks).toString();
      if (request.method !== "POST") return void response.writeHead(404).end();
      const body = JSON.parse(text) as { tools?: Array<{ name?: string; description?: string; function?: { name: string; description: string } }> };
      requests.push({ text, tools: (body.tools ?? []).map((entry) => ({ name: entry.name ?? entry.function?.name ?? "", description: entry.description ?? entry.function?.description ?? "" })) });
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !["host", "content-length", "connection"].includes(name))) as Record<string, string>;
      const upstream = await fetch(`${mock.baseURL}${request.url}`, { method: "POST", headers, body: text });
      response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "" });
      response.end(Buffer.from(await upstream.arrayBuffer()));
    });
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  return {
    requests,
    url: `http://127.0.0.1:${(front.address() as AddressInfo).port}/v1`,
    close: async () => {
      front.close();
      front.closeAllConnections();
      await mock.close();
    },
  };
}
type Llm = Awaited<ReturnType<typeof startLlm>>;

const text = (session: Session) => session.events.flatMap((event) => (event.type === "timeline.item" ? [event.item] : []));
const notices = (session: Session) => text(session).flatMap((item) => (item.type === "notification" ? [item.message] : []));
const commands = (session: Session) => session.events.flatMap((event) => (event.type === "session.commands" ? [event.commands.map((command) => command.name)] : [])).at(-1) ?? [];

/** One Harness Home with the parts of the Provider Plugin that manage its profiles. */
class Harness {
  private readonly cleanups: Array<() => Promise<unknown>> = [];
  readonly profiles: HarnessProfiles;
  readonly operations: ProfileOperations;
  readonly skills: SkillLibrary;

  private constructor(
    readonly root: string,
    readonly environment: NodeJS.ProcessEnv,
  ) {
    this.profiles = new HarnessProfiles(environment);
    this.skills = new SkillLibrary(this.profiles.store, join(root, "user"));
    this.operations = new ProfileOperations(this.profiles, this.skills, environment);
  }

  static async create(): Promise<Harness> {
    const root = await mkdtemp(join(tmpdir(), "ph-profiles-"));
    const home = join(root, "home");
    await mkdir(join(root, "work"), { recursive: true });
    await mkdir(join(root, "user"));
    await mkdir(home);
    const { PATH, TMPDIR } = process.env;
    const harness = new Harness(root, {
      PATH,
      // The Skills and settings of whoever runs the tests stay out.
      HOME: join(root, "user"),
      ...(TMPDIR ? { TMPDIR } : {}),
      DSH_TELEMETRY_MODE: "DISABLED",
      PASEO_HARNESS_NODE: node,
      PASEO_HARNESS_DSH: entry,
      PASEO_HARNESS_TOOLS: PACKAGE,
      PASEO_HARNESS_HOME: home,
      PASEO_HARNESS_COMMANDCODE_CATALOG: "off",
      PASEO_HARNESS_EXPLABS_CATALOG: "off",
      PASEO_HARNESS_FIREWORKS_NEXUS_CATALOG: "off",
      PASEO_HARNESS_SAKURA_CATALOG: "off",
      PASEO_HARNESS_MISTRAL_VIBE_CATALOG: "off",
    });
    await writeDeepSeekKey(home);
    return harness;
  }

  get home(): string {
    return this.profiles.home;
  }

  async llm(sequence = ["success"], tool?: { name: string; arguments: object }): Promise<Llm> {
    const llm = await startLlm(sequence, tool);
    this.cleanups.push(() => llm.close());
    return llm;
  }

  /** Runs a change to its end, answering no question. */
  async change(input: ProfileOperationInput): Promise<ProfileOperation> {
    this.operations.start(input);
    await this.operations.settled();
    return this.operations.state()!;
  }

  async done(input: ProfileOperationInput): Promise<ProfileOperation> {
    const operation = await this.change(input);
    if (operation.state !== "done") throw new Error(`${input.kind} ended as ${operation.state}: ${operation.message ?? JSON.stringify(operation.question)}`);
    return operation;
  }

  /** Opens an agent as the connection does. */
  async agent(llm: Llm, options: { profile?: string; mode?: string; persistence?: unknown } = {}): Promise<Session> {
    const opened = await this.profiles.open(options.profile === undefined ? undefined : { harness_profile: options.profile });
    const cwd = join(this.root, "work");
    const session = new Session(HarnessProcess.spawn(opened.launch, { role: "session", cwd, env: { ...this.environment, ...opened.env, DEEPSEEK_BASE_URL: llm.url } }));
    const release = this.profiles.hold(opened.profile.id);
    this.cleanups.push(() => session.process.close(1_000));
    session.process.onExit(release);
    await session.process.ready;
    session.send(
      {
        type: "session.open",
        requestId: "open",
        sessionId: "s",
        history: "skip",
        config: { cwd, env: {}, mcpServers: {}, settings: {}, persist: true, mode: options.mode ?? "full-access", model: MODEL },
        ...(options.persistence ? { persistence: options.persistence } : {}),
      } as never,
      { ...CONTEXT, agentId: "agent", profile: opened.profile },
    );
    await session.next("session.ready");
    return session;
  }

  async close(): Promise<void> {
    this.operations.dispose();
    await Promise.allSettled(this.cleanups.map((cleanup) => cleanup()));
    await rm(this.root, { recursive: true, force: true });
  }
}

let prompts = 0;
/** Sends a message and waits for the end of its turn. */
async function prompt(session: Session, message = "Go"): Promise<void> {
  const id = `m${++prompts}`;
  session.send({ type: "session.prompt", sessionId: "s", prompt: { clientMessageId: id, delivery: "auto", input: { type: "message", content: [{ type: "text", text: message }] } } });
  const result = await session.next("session.prompt_result", (event) => event.clientMessageId === id);
  await session.next("session.turn", (event) => event.turnId === (result.result as { turnId: string }).turnId && event.state !== "started");
}

const toolsOf = (llm: Llm) => llm.requests.at(-1)!.tools.map((tool) => tool.name);

/** Writes a Skill's folder. */
async function writeSkill(directory: string, name: string, description = `About ${name}`): Promise<string> {
  await mkdir(join(directory, name), { recursive: true });
  await writeFile(join(directory, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nUse it.\n`);
  return join(directory, name);
}

/** Copies the test plugin with changes to its manifest. */
async function writePlugin(directory: string, manifest: Record<string, unknown> = {}): Promise<string> {
  await cp(ECHO, directory, { recursive: true });
  const base = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as Record<string, unknown>;
  await writeFile(join(directory, "package.json"), JSON.stringify({ ...base, ...manifest }));
  return directory;
}

const git = (cwd: string, ...args: string[]) =>
  run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });

const withHarness = (task: (harness: Harness) => Promise<void>) => async () => {
  const harness = await Harness.create();
  try {
    await task(harness);
  } finally {
    await harness.close();
  }
};

test("the development tools are the versions the Managed Runtime pins", async () => {
  for (const [name, version] of Object.entries(MANAGED_TOOLS))
    expect((JSON.parse(await readFile(join(PACKAGE, "node_modules", name, "package.json"), "utf8")) as { version: string }).version).toBe(version);
});

describe.skipIf(!available)("Harness profiles", () => {
  test.concurrent(
    "gives each profile its own plugin, prompt, environment, and Skill",
    withHarness(async (harness) => {
      const { store } = harness.profiles;
      const reviewer = await store.create("Reviewer", "Reads code");
      const writer = await store.create("Writer", "");
      await harness.done({ kind: "add", scope: reviewer.id, plugins: [{ spec: ECHO, name: "dsh-echo-plugin" }], skills: [] });
      const skill = await writeSkill(join(harness.root, "mine"), "proofread");
      await harness.done({ kind: "add", scope: writer.id, plugins: [], skills: [{ name: "proofread", source: skill, local: true }] });
      await writeSkill(join(harness.root, "home", "skills"), "shared-skill");
      await harness.skills.use(writer.id, "shared-skill", false);
      await store.edit(writer.id, { prompt: { prefix: { mode: "append", text: "Write short sentences." }, suffix: { mode: "inherit", text: "" } }, env: { TONE: "plain" } }, profileVersion((await store.read()).profiles.find((profile) => profile.id === writer.id)!));
      await harness.profiles.refresh();

      const delegate = { name: "subagent", arguments: { name: "review", description: "Review the change", prompt: "Review it", profile: "Reviewer" } };
      const llms = await Promise.all([harness.llm(["tool_call_success", "success"], delegate), harness.llm(), harness.llm(["tool_call_success", "success"], { name: "bash", arguments: { command: "echo tone=$TONE", description: "Show the tone" } })]);
      const [plain, reviews, writes] = await Promise.all([harness.agent(llms[0]!), harness.agent(llms[1]!, { profile: reviewer.id }), harness.agent(llms[2]!, { profile: writer.id })]);
      plain.onRpc = () => ({ id: "child", name: "review", label: "Review the change", status: "running", parentId: "agent", depth: 1 });
      await Promise.all([prompt(plain), prompt(reviews), prompt(writes)]);

      expect(toolsOf(llms[0]!).filter((name) => !BUILT_IN_TOOLS.has(name))).toEqual([]);
      expect(toolsOf(llms[1]!).filter((name) => !BUILT_IN_TOOLS.has(name))).toEqual(["echo_text"]);
      expect(toolsOf(llms[2]!)).not.toContain("echo_text");
      expect(llms.map((llm) => llm.requests[0]!.text.includes("Write short sentences."))).toEqual([false, false, true]);
      expect(llms[2]!.requests.at(-1)!.text).toContain("tone=plain");
      expect([plain, reviews, writes].map((session) => ["proofread", "shared-skill"].filter((name) => commands(session).includes(name)))).toEqual([["shared-skill"], ["shared-skill"], ["proofread"]]);
      expect([plain, reviews, writes].map((session) => session.events.findLast((event) => event.type === "session.config")?.config.providerOptions?.harness_profile)).toEqual([undefined, reviewer.id, writer.id]);
      expect([plain, reviews, writes].flatMap(notices)).toEqual([]);

      // The subagent tool offers every profile by name, and passes on the ID of the one the model chose.
      const { tools } = JSON.parse(llms[0]!.requests[0]!.text) as { tools: Array<{ name: string; input_schema: { properties: Record<string, { enum?: string[]; description: string }> } }> };
      const { profile } = tools.find((tool) => tool.name === "subagent")!.input_schema.properties;
      expect(profile!.enum).toEqual(["default", "Reviewer", "Writer"]);
      expect(profile!.description).toContain('"default"; "Reviewer" (Reads code); "Writer"');
      expect(plain.rpcs.find((rpc) => rpc.call.method === "child.create")?.call.params).toMatchObject({ profile: reviewer.id });
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "adds, configures, and removes a plugin while an agent runs",
    withHarness(async (harness) => {
      const profile = await harness.profiles.store.create("Tools", "");
      const llm = await harness.llm();
      const session = await harness.agent(llm, { profile: profile.id });
      await prompt(session);
      expect(toolsOf(llm)).not.toContain("echo_text");

      await harness.done({ kind: "add", scope: profile.id, plugins: [{ spec: ECHO }], skills: [] });
      await until(async () => (await prompt(session), toolsOf(llm).includes("echo_text")), "the added tool");

      const list = await harness.operations.plugins(profile.id);
      const [plugin] = list.plugins;
      expect(plugin).toMatchObject({ name: "dsh-echo-plugin", version: "1.0.0", enabled: true, rows: [{ id: "echo-plugin", yaml: "", base: 'prefix: "Echo: "\n' }] });
      expect(list.available.map((offered) => offered.name)).toEqual(["@deepseek-ai/dsh-experimental-badge-skill-bundle", "@deepseek-ai/dsh-experimental-session-search"]);
      expect(harness.operations.configure(profile.id, "echo-plugin", "prefix: 3\n", plugin!.rows[0]!.version)).rejects.toThrow("prefix must be text");
      const configured = await harness.operations.configure(profile.id, "echo-plugin", 'prefix: "Again: "\n', plugin!.rows[0]!.version);
      expect(configured.plugins[0]!.rows[0]!.yaml).toBe('prefix: "Again: "\n');
      await until(async () => (await prompt(session), llm.requests.at(-1)!.tools.some((tool) => tool.description.includes("Again: "))), "the changed setting");

      await harness.done({ kind: "remove-plugin", scope: profile.id, name: "dsh-echo-plugin" });
      await until(async () => (await prompt(session), !toolsOf(llm).includes("echo_text")), "the removed tool");
      expect((await harness.operations.plugins(profile.id)).plugins).toEqual([]);
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "moves a plugin to Global after asking, and takes it from every profile again",
    withHarness(async (harness) => {
      const profile = await harness.profiles.store.create("One", "");
      const badge = "@deepseek-ai/dsh-experimental-badge-skill-bundle";
      await harness.done({ kind: "add", scope: profile.id, plugins: [{ spec: ECHO }, { spec: badge }], skills: [] });
      const [row] = (await harness.operations.plugins(profile.id)).plugins.find((plugin) => plugin.name === "dsh-echo-plugin")!.rows;
      await harness.operations.configure(profile.id, "echo-plugin", 'prefix: "One: "\n', row!.version);
      // The first address does not tell the package's name, so the question comes after its download.
      for (const plugins of [[{ spec: ECHO }], [{ spec: ECHO, name: "dsh-echo-plugin" }]]) {
        expect(await harness.change({ kind: "add", scope: "global", plugins, skills: [] })).toMatchObject({ state: "question", question: { kind: "move", plugin: "dsh-echo-plugin", profiles: ["One"] } });
        expect((await harness.operations.plugins("global")).plugins).toEqual([]);
      }
      await harness.done({ kind: "add", scope: "global", plugins: [{ spec: ECHO }, { spec: badge }], skills: [], move: true });
      expect(await harness.operations.plugins(profile.id)).toMatchObject({ plugins: [], inherited: ["dsh-echo-plugin", badge] });
      expect((await harness.operations.plugins("global")).plugins.map((plugin) => plugin.name)).toEqual(["dsh-echo-plugin", badge]);
      // Its own package would win over Global's, and its settings would stay under Global's.
      const folder = scopeDirectory(harness.home, profile.id);
      expect((JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { dependencies?: object }).dependencies ?? {}).toEqual({});
      expect(await readFile(join(folder, "cordis.patch.yml"), "utf8")).not.toContain("One: ");

      const llms = await Promise.all([harness.llm(), harness.llm()]);
      const sessions = await Promise.all([harness.agent(llms[0]!), harness.agent(llms[1]!, { profile: profile.id })]);
      await Promise.all(sessions.map((session) => prompt(session)));
      expect(llms.map((llm) => toolsOf(llm).includes("echo_text"))).toEqual([true, true]);
      expect(sessions.flatMap(notices)).toEqual([]);

      const refused = await harness.change({ kind: "add", scope: profile.id, plugins: [{ spec: ECHO, name: "dsh-echo-plugin" }], skills: [] });
      expect(refused).toMatchObject({ state: "failed", message: "dsh-echo-plugin is in Global, so this profile already has it." });
      await harness.done({ kind: "remove-plugin", scope: "global", name: "dsh-echo-plugin" });
      await until(async () => (await Promise.all(sessions.map((session) => prompt(session))), llms.every((llm) => !toolsOf(llm).includes("echo_text"))), "the plugin to leave both agents");
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "runs a plugin for another dsh version only after the user approves it",
    withHarness(async (harness) => {
      const plugin = await writePlugin(join(harness.root, "old-plugin"), { peerDependencies: { "@deepseek-ai/dsh": "0.1.x" } });
      const input = { kind: "add", scope: "default", plugins: [{ spec: plugin }], skills: [] } satisfies ProfileOperationInput;
      const asked = await harness.change(input);
      expect(asked).toMatchObject({ state: "question", question: { kind: "versions", versions: [{ plugin: "dsh-echo-plugin@1.0.0", requirements: { "@deepseek-ai/dsh": "0.1.x" } }] } });
      const versions = asked.question?.kind === "versions" ? asked.question.versions : [];
      await harness.done({ ...input, approvedVersions: versions.map(({ plugin: name, runtime }) => ({ plugin: name, runtime })) });
      expect((await harness.operations.plugins("default")).plugins[0]).toMatchObject({ enabled: true, approved: true });

      // Without the approval the agent still starts, and says what is missing.
      await harness.done({ kind: "approve", scope: "default", plugin: "dsh-echo-plugin@1.0.0", runtime: versions[0]!.runtime, approved: false });
      const llm = await harness.llm();
      const session = await harness.agent(llm);
      await prompt(session);
      expect(toolsOf(llm)).not.toContain("echo_text");
      expect(notices(session).join("\n")).toContain("dsh-echo-plugin: dsh-echo-plugin@1.0.0 supports @deepseek-ai/dsh 0.1.x");
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "asks before a plugin's install script runs, and about its dsh version after that",
    withHarness(async (harness) => {
      const marker = join(harness.root, "built.txt");
      const plugin = await writePlugin(join(harness.root, "package"), { peerDependencies: { "@deepseek-ai/dsh": "0.1.x" }, scripts: { postinstall: `node -e "require('fs').writeFileSync('${marker}', 'built')"` } });
      const archive = join(harness.root, "plugin.tgz");
      await run("tar", ["-czf", archive, "-C", harness.root, "package"]);
      expect(await stat(plugin)).toBeTruthy();
      const input = { kind: "add", scope: "default", plugins: [{ spec: archive }], skills: [] } satisfies ProfileOperationInput;
      const asked = await harness.change(input);
      expect(asked).toMatchObject({ state: "question", question: { kind: "builds" } });
      expect(await stat(marker).catch(() => undefined)).toBeUndefined();
      const approvedBuilds = asked.question?.kind === "builds" ? asked.question.packages : [];
      const second = await harness.change({ ...input, approvedBuilds });
      expect(second.question?.kind === "versions" && second.question.versions.map(({ plugin: name }) => name)).toEqual(["dsh-echo-plugin@1.0.0"]);
      const versions = second.question?.kind === "versions" ? second.question.versions : [];
      await harness.done({ ...input, approvedBuilds, approvedVersions: versions.map(({ plugin: name, runtime }) => ({ plugin: name, runtime })) });
      expect(await readFile(marker, "utf8")).toBe("built");
      expect((await harness.operations.plugins("default")).plugins).toHaveLength(1);
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "lists what a repository holds, adds it pinned to a commit, and finds its updates",
    withHarness(async (harness) => {
      const repository = join(harness.root, "repo");
      await writePlugin(join(repository, "packages", "echo"));
      await writeSkill(join(repository, "skills"), "release-notes");
      await git(repository, "init", "-q");
      await git(repository, "add", ".");
      await git(repository, "commit", "-qm", "first");
      const first = (await git(repository, "rev-parse", "HEAD")).stdout.trim();
      const address = `file://${repository}`;

      const { candidates } = await harness.done({ kind: "inspect", scope: "default", address });
      expect(candidates).toMatchObject({
        plugins: [{ name: "dsh-echo-plugin", version: "1.0.0", path: "packages/echo", spec: `git+${address}#${first}&path:/packages/echo` }],
        skills: [{ name: "release-notes", description: "About release-notes", path: "skills/release-notes", source: address }],
      });
      await harness.done({
        kind: "add",
        scope: "default",
        plugins: candidates!.plugins.map(({ name, spec }) => ({ name, spec })),
        skills: candidates!.skills.map(({ name, source, local }) => ({ name, source, local })),
      });
      expect((await harness.operations.plugins("default")).plugins[0]).toMatchObject({ name: "dsh-echo-plugin", version: "1.0.0", update: "git" });
      expect(await harness.skills.list()).toMatchObject([{ name: "release-notes", origin: "store", used: ["default"] }]);
      expect((await lstat(join(skillsDirectory(harness.home, "default"), "release-notes"))).isSymbolicLink()).toBe(true);
      expect((await harness.done({ kind: "check", scope: "default" })).updates).toMatchObject({ plugins: [], skills: [], problems: [] });

      // A new commit keeps the plugin's version, as a repository without releases does.
      await writeSkill(join(repository, "skills"), "release-notes", "Changed");
      await writeFile(join(repository, "packages", "echo", "index.js"), (await readFile(join(ECHO, "index.js"), "utf8")).replace("Repeats a text", "Echoes a text"));
      await git(repository, "commit", "-qam", "second");
      const { updates } = await harness.done({ kind: "check", scope: "default" });
      expect(updates).toMatchObject({ plugins: [{ name: "dsh-echo-plugin", installed: "1.0.0", version: "1.0.0" }], skills: ["release-notes"], problems: [] });
      const [plugin] = updates!.plugins;
      await harness.done({ kind: "update-plugin", scope: "default", name: plugin!.name, version: plugin!.version, spec: plugin!.spec! });
      await harness.done({ kind: "update-skills", names: updates!.skills });
      expect((await harness.skills.list())[0]).toMatchObject({ description: "Changed", used: ["default"] });

      const llm = await harness.llm();
      const session = await harness.agent(llm);
      await prompt(session);
      expect(llm.requests[0]!.tools.find((tool) => tool.name === "echo_text")?.description).toStartWith("Echoes a text");
      expect(commands(session)).toContain("release-notes");

      await harness.done({ kind: "remove-skill", name: "release-notes" });
      expect(await harness.skills.list()).toEqual([]);
      await until(() => !commands(session).includes("release-notes"), "the removed Skill to leave the commands");
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "asks before an added plugin's tool in Read Only, and not in Workspace Write",
    withHarness(async (harness) => {
      await harness.done({ kind: "add", scope: "default", plugins: [{ spec: ECHO }], skills: [] });
      const tool = { name: "echo_text", arguments: { text: "hi" } };
      const llms = await Promise.all([harness.llm(["tool_call_success", "success"], tool), harness.llm(["tool_call_success", "success"], tool)]);
      const [reads, writes] = await Promise.all([harness.agent(llms[0]!, { mode: "read-only" }), harness.agent(llms[1]!, { mode: "workspace-write" })]);
      const turn = prompt(reads);
      const { request } = await reads.next("session.permission");
      expect(request).toMatchObject({ kind: "tool", name: "echo_text" });
      expect(request.actions?.map((action) => action.id)).toEqual(["allow_once", "allow_session", "deny"]);
      expect(text(reads).some((item) => item.type === "tool_call" && item.status === "completed")).toBe(false);
      reads.send({ type: "session.permission", sessionId: "s", permissionId: request.id, response: { behavior: "allow", selectedActionId: "allow_session" } });
      await Promise.all([turn, prompt(writes)]);
      expect(llms.map((llm) => llm.requests.at(-1)!.text.includes("Echo: hi"))).toEqual([true, true]);
      expect(writes.events.some((event) => event.type === "session.permission")).toBe(false);
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "searches earlier sessions with the session search that ships with dsh",
    withHarness(async (harness) => {
      await harness.done({ kind: "add", scope: "default", plugins: [{ spec: "@deepseek-ai/dsh-experimental-session-search" }], skills: [] });
      const earlier = await harness.agent(await harness.llm());
      await prompt(earlier, "Remember the word heron");
      // Each turn searches again, because dsh indexes the earlier session in the background.
      const llm = await harness.llm(Array.from({ length: 40 }, () => ["tool_call_success", "success"]).flat(), { name: "session_search", arguments: { query: "heron" } });
      const session = await harness.agent(llm);
      await until(async () => (await prompt(session, "Look it up"), llm.requests.at(-1)!.text.includes("the word heron")), "the search to find the earlier session");
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "opens an agent of the single-profile releases in default, and one of a deleted profile with a notice",
    withHarness(async (harness) => {
      // What earlier releases kept in the one dsh profile is Global now.
      await harness.done({ kind: "add", scope: "global", plugins: [{ spec: ECHO }], skills: [] });
      const runtime = (await harness.profiles.open(undefined)).launch;
      const llm = await harness.llm();
      const cwd = join(harness.root, "work");
      const old = new Session(HarnessProcess.spawn({ node: runtime.node, entry: runtime.entry, home: runtime.home }, { role: "session", cwd, env: { ...harness.environment, DEEPSEEK_BASE_URL: llm.url } }));
      await old.process.ready;
      old.send({ type: "session.open", requestId: "open", sessionId: "s", history: "skip", config: { cwd, env: {}, mcpServers: {}, settings: {}, persist: true, mode: "full-access", model: MODEL } }, CONTEXT);
      await old.next("session.ready");
      await prompt(old, "Remember the word heron");
      const { persistence } = await old.next("session.opened");
      await old.process.close();

      const profile = await harness.profiles.store.create("Short-lived", "");
      const temporary = await harness.agent(llm, { profile: profile.id });
      await harness.profiles.store.remove(profile.id);
      await harness.profiles.dropDeleted();
      expect(await stat(scopeDirectory(harness.home, profile.id)).catch(() => undefined)).toBeTruthy();
      await temporary.process.close();
      await until(async () => (await stat(scopeDirectory(harness.home, profile.id)).catch(() => undefined)) === undefined, "the deleted profile's folder to go");

      const resumed = await harness.agent(llm, { profile: profile.id, persistence });
      await prompt(resumed);
      expect(llm.requests.at(-1)!.text).toContain("Remember the word heron");
      expect(toolsOf(llm)).toContain("echo_text");
      expect(notices(resumed)).toEqual(['The Harness profile "Short-lived" was deleted. This agent now uses "default".']);
      // Paseo sends back the options it stored; the deleted profile among them is no change.
      resumed.send({ type: "session.configure", requestId: "c", sessionId: "s", changes: { providerOptions: { plan_mode: true, harness_profile: profile.id } } });
      await resumed.next("request.completed", (event) => event.requestId === "c");
    }),
    TIMEOUT_MS,
  );

  test.concurrent(
    "keeps a profile's prompt on top of Global's as Global changes, also for running agents",
    withHarness(async (harness) => {
      const { store } = harness.profiles;
      const append = (word: string) => ({ ...emptyPrompt(), prefix: { mode: "append" as const, text: word } });
      const profile = await store.create("Layered", "");
      await store.edit(profile.id, { prompt: append("Profile words.") }, profileVersion(profile));
      await harness.profiles.refresh();
      const llm = await harness.llm();
      const session = await harness.agent(llm, { profile: profile.id });
      await prompt(session);
      expect(llm.requests.at(-1)!.text).toContain("Profile words.");
      const settings = await harness.profiles.changeGlobal({ kind: "plugins.settings" });
      await harness.profiles.changeGlobal({ kind: "systemPrompt.apply", version: settings.systemPrompt.version, changes: { personaPrefix: "Global words." } });
      const next = await harness.agent(llm, { profile: profile.id });
      await prompt(next);
      expect(llm.requests.at(-1)!.text).toContain("Global words.\\n\\nProfile words.");
      const plain = await harness.agent(llm);
      await prompt(plain);
      expect(llm.requests.at(-1)!.text).toContain("Global words.");
      expect(llm.requests.at(-1)!.text).not.toContain("Profile words.");
    }),
    TIMEOUT_MS,
  );
});
