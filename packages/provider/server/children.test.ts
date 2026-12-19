import { describe, expect, test } from "bun:test";
import type { PaseoApi } from "./paseo-api.js";
import { CHILD_LABELS, type ChildSettledNotice } from "./protocol.js";
import { ChildAgents, type ChildParent } from "./children.js";
import { PaseoApiHolder } from "./paseo-api.js";

function fakeApi() {
  const created: Array<Record<string, unknown>> = [];
  const sent: Array<{ id: string; text: string; options: unknown }> = [];
  const agents = new Map<string, { id: string; title: string; status: string; labels: Record<string, string> }>();
  const waiting = new Set<() => void>();
  const handle = (id: string) => ({
    id,
    async waitForFinish() {
      await new Promise<void>((resolve) => waiting.add(resolve));
      return { status: "idle", final: null, error: null, lastMessage: `done ${id}` };
    },
    async send(text: string, options: unknown) {
      sent.push({ id, text, options });
    },
    async refresh() {
      const agent = agents.get(id);
      return agent ? { agent, project: null } : null;
    },
    async archive() {
      return { archivedAt: "now" };
    },
  });
  const api = {
    agents: {
      async create(options: Record<string, unknown>) {
        created.push(options);
        const id = `child-${created.length}`;
        agents.set(id, { id, title: String(options.title), status: "running", labels: options.labels as Record<string, string> });
        return handle(id);
      },
      ref: (id: string) => handle(id),
      async list(options: { filter: { labels: Record<string, string> } }) {
        const parent = options.filter.labels[CHILD_LABELS.parent];
        return { entries: [...agents.values()].filter((agent) => agent.labels[CHILD_LABELS.parent] === parent).map((agent) => ({ agent })) };
      },
    },
  } as unknown as PaseoApi;
  return {
    api,
    created,
    sent,
    agents,
    finish: () => {
      for (const resolve of waiting) resolve();
      waiting.clear();
    },
  };
}

const parent = (overrides: Partial<ChildParent["context"]> = {}): ChildParent => ({
  context: { capabilities: [], agentId: "parent", depth: 0, limits: { maxDepth: 1, maxActiveChildren: 2 }, ...overrides },
  cwd: "/work",
  defaults: { model: "deepseek-official/deepseek-flash", mode: "ask" },
});

describe("ChildAgents", () => {
  test("creates paseo-harness children with the parent's defaults and labels", async () => {
    const fake = fakeApi();
    const holder = new PaseoApiHolder();
    holder.remember(fake.api);
    const notices: ChildSettledNotice[] = [];
    const children = new ChildAgents(holder, (_parent, notice) => notices.push(notice));
    const child = await children.create(parent(), { name: "reviewer", description: "Review", prompt: "Review it" });
    expect(child).toMatchObject({ name: "reviewer", status: "running", depth: 1, parentId: "parent" });
    expect(fake.created[0]).toMatchObject({
      config: { provider: "paseo-harness/deepseek-official/deepseek-flash", modeId: "ask" },
      cwd: "/work",
      parent: "parent",
      prompt: "Review it",
      labels: { [CHILD_LABELS.parent]: "parent", [CHILD_LABELS.depth]: "1", [CHILD_LABELS.name]: "reviewer" },
    });
    expect(children.hasRunningChildren("parent")).toBe(true);
    fake.finish();
    await Bun.sleep(5);
    expect(notices).toEqual([{ childId: "child-1", name: "reviewer", label: "Review", outcome: "finished", message: "done child-1" }]);
    expect(children.hasRunningChildren("parent")).toBe(false);
  });

  test("enforces the depth and active-child limits", async () => {
    const fake = fakeApi();
    const holder = new PaseoApiHolder();
    holder.remember(fake.api);
    const children = new ChildAgents(holder, () => {});
    await expect(children.create(parent({ depth: 1 }), { name: "a", description: "a", prompt: "a" })).rejects.toThrow(/depth limit/);
    await children.create(parent(), { name: "a", description: "a", prompt: "a" });
    await children.create(parent(), { name: "b", description: "b", prompt: "b" });
    await expect(children.create(parent(), { name: "c", description: "c", prompt: "c" })).rejects.toThrow(/already running/);
  });

  test("follows the limits dsh's settings give, counting every running subagent under the main agent", async () => {
    const fake = fakeApi();
    const holder = new PaseoApiHolder();
    holder.remember(fake.api);
    const children = new ChildAgents(holder, () => {});
    const off = { maxDepth: 0, maxActiveChildren: 8 };
    await expect(children.create(parent(), { name: "a", description: "a", prompt: "a", limits: off })).rejects.toThrow(/turned off/);
    const deep = { maxDepth: 2, maxActiveChildren: 2 };
    const first = await children.create(parent(), { name: "a", description: "a", prompt: "a", limits: deep });
    // A grandchild counts against the main agent's limit too.
    await children.create(parent({ agentId: first.id, depth: 1 }), { name: "g", description: "g", prompt: "g", limits: deep });
    await expect(children.create(parent(), { name: "b", description: "b", prompt: "b", limits: deep })).rejects.toThrow(/already running under this main agent/);
    await expect(children.create(parent({ agentId: first.id, depth: 2 }), { name: "x", description: "x", prompt: "x", limits: deep })).rejects.toThrow(/depth limit \(2\)/);
  });

  test("sends follow-ups only to its own children, and lists them by label", async () => {
    const fake = fakeApi();
    const holder = new PaseoApiHolder();
    holder.remember(fake.api);
    const children = new ChildAgents(holder, () => {});
    const child = await children.create(parent(), { name: "r", description: "R", prompt: "p" });
    await children.send(parent(), child.id, "more");
    expect(fake.sent[0]).toMatchObject({ id: child.id, text: "more", options: { activeTurnBehavior: "steer", sourceAgentId: "parent" } });
    await expect(children.send(parent({ agentId: "someone-else" }), child.id, "x")).rejects.toThrow(/No subagent/);
    expect((await children.list(parent(), "children")).map((entry) => entry.name)).toEqual(["r"]);
  });

  test("sends one completion notice when a parent and its child exchange messages", async () => {
    const fake = fakeApi();
    const holder = new PaseoApiHolder();
    holder.remember(fake.api);
    const notices: Array<{ parentId: string; notice: ChildSettledNotice }> = [];
    const children = new ChildAgents(holder, (parentId, notice) => notices.push({ parentId, notice }));
    const child = await children.create(parent(), { name: "reviewer", description: "Review", prompt: "Review it" });
    const childParent: ChildParent = {
      context: { capabilities: [], agentId: child.id, depth: 1, childName: "reviewer", limits: { maxDepth: 1, maxActiveChildren: 2 } },
      cwd: "/work",
      defaults: { model: "deepseek-official/deepseek-flash", mode: "ask" },
    };
    // Both directions stay explicit steers, and completing the new turn notifies the parent once
    // even though the earlier watch was still pending when the follow-up replaced it.
    await children.sendToParent(childParent, "Please review README.md");
    await children.send(parent(), child.id, "Also check CONTRIBUTING.md");
    fake.finish();
    await Bun.sleep(5);
    expect(fake.sent).toEqual([
      {
        id: "parent",
        text: "Message from subagent reviewer:\nPlease review README.md",
        options: { activeTurnBehavior: "steer", sourceAgentId: child.id },
      },
      {
        id: child.id,
        text: "Also check CONTRIBUTING.md",
        options: { activeTurnBehavior: "steer", sourceAgentId: "parent" },
      },
    ]);
    expect(notices).toEqual([
      {
        parentId: "parent",
        notice: { childId: child.id, name: "reviewer", label: "Review", outcome: "finished", message: "done child-1" },
      },
    ]);
    expect(children.hasRunningChildren("parent")).toBe(false);
  });

  test("needs the session's agent", async () => {
    const holder = new PaseoApiHolder();
    holder.remember(fakeApi().api);
    const children = new ChildAgents(holder, () => {});
    await expect(children.create(parent({ agentId: undefined }), { name: "a", description: "a", prompt: "a" })).rejects.toThrow(/did not report/);
  });
});
