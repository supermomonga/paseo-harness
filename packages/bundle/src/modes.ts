import type { ProviderMode, ProviderOptionControl } from "@getpaseo/plugin/server/provider";

export type ModeId = "read-only" | "workspace-write" | "ask" | "full-access" | "auto-review";

/** A permission mode: a dsh permission preset, plus whether the Bundle confirms tools. */
export interface ModeDefinition {
  readonly id: ModeId;
  /**
   * The dsh permission preset, which sets the sandbox and the approval policy together. Modes
   * switch presets through dsh's preset service, so leaving the "auto" preset is recorded too.
   */
  readonly preset: "read-only" | "workspace-write" | "danger-full-access" | "auto";
  /** Whether the Bundle asks before tools that change files, run commands, or call MCP tools. */
  readonly confirmTools: boolean;
  /**
   * Whether the Bundle asks before a tool of an added dsh plugin. dsh's sandbox holds only its own
   * tools, so nothing else keeps such a tool from writing in a read-only mode (ADR 66).
   */
  readonly confirmAddedTools?: boolean;
  readonly mode: ProviderMode;
}

/**
 * The paseo-harness permission modes (ADR 13, ADR 16, ADR 22): dsh Web's permission presets under
 * its names and in its order, with this harness's Ask after Workspace Write. Plan mode is not one
 * of them: as in dsh, it is an independent toggle that neither reads nor changes the sandbox or
 * the approval policy.
 */
/**
 * The icons Paseo draws for a mode; it ignores any other name. Tiers color them as Paseo's own
 * providers do: safe, moderate, or dangerous. `permissionTier` is the security tier Paseo uses for
 * MCP mode ceilings and mode changes (ADR 47); it is separate from the display color, so Auto
 * review is dangerous because it runs without a sandbox.
 */
export const MODE_ICONS = new Set(["Bot", "Shield", "ShieldAlert", "ShieldCheck", "ShieldEllipsis", "ShieldOff", "ShieldPlus", "ShieldQuestionMark"]);

export const MODES: readonly ModeDefinition[] = [
  {
    id: "read-only",
    preset: "read-only",
    confirmTools: false,
    confirmAddedTools: true,
    mode: {
      id: "read-only",
      label: "Read Only",
      description: "Reads inside a read-only sandbox. Asks before anything more, such as editing files or using a tool of an added dsh plugin.",
      icon: "ShieldCheck",
      colorTier: "safe",
      permissionTier: "safe",
    },
  },
  {
    id: "workspace-write",
    preset: "workspace-write",
    confirmTools: false,
    mode: {
      id: "workspace-write",
      label: "Workspace Write",
      description: "Works inside the workspace without asking. Asks only to leave the sandbox.",
      icon: "Shield",
      colorTier: "moderate",
      permissionTier: "moderate",
    },
  },
  {
    id: "ask",
    preset: "workspace-write",
    confirmTools: true,
    mode: {
      id: "ask",
      label: "Ask",
      description: "Workspace Write's sandbox, and asks before editing files, running commands, or calling MCP tools.",
      icon: "ShieldQuestionMark",
      colorTier: "safe",
      permissionTier: "safe",
    },
  },
  {
    id: "full-access",
    preset: "danger-full-access",
    confirmTools: false,
    mode: {
      id: "full-access",
      label: "Full access",
      description: "No sandbox and no questions. Use only in a workspace you trust.",
      icon: "ShieldOff",
      colorTier: "dangerous",
      permissionTier: "dangerous",
      isUnattended: true,
    },
  },
  {
    id: "auto-review",
    // dsh's experimental Auto review: no sandbox, and an LLM review of every tool call that asks
    // the user only about calls it rejects.
    preset: "auto",
    confirmTools: false,
    mode: {
      id: "auto-review",
      label: "Auto review",
      description: "Experimental. No sandbox. The agent's model reviews each tool call, spending tokens, and asks you only about the ones it rejects.",
      icon: "ShieldEllipsis",
      colorTier: "moderate",
      permissionTier: "dangerous",
    },
  },
];

export const DEFAULT_MODE: ModeId = "workspace-write";

/**
 * Mode IDs that earlier releases saved with agents: "auto" became Workspace Write, and the former
 * "plan" mode opens in Ask with plan mode on.
 */
const LEGACY_MODES: Readonly<Record<string, ModeId>> = { auto: "workspace-write", plan: "ask" };

/** The mode ID that earlier releases used for plan mode; such agents open in Ask with plan mode on. */
export const LEGACY_PLAN_MODE = "plan";

/** A mode by its ID, including the IDs earlier releases saved. */
export function modeById(id: string | undefined | null): ModeDefinition | undefined {
  const current = id ? (LEGACY_MODES[id] ?? id) : id;
  return MODES.find((mode) => mode.id === current);
}

/** The provider option that holds dsh's plan mode, drawn as a composer toggle. */
export const PLAN_OPTION = "plan_mode";

export const PLAN_CONTROL: ProviderOptionControl = {
  type: "toggle",
  key: PLAN_OPTION,
  label: "Plan",
  description: "Plan before changing anything, and ask to approve the plan. The permission mode stays as it is.",
  // The same icon as Paseo's own Codex plan mode toggle.
  icon: "list-todo",
  defaultValue: false,
};

/** Tools that only read, so the Ask mode runs them without a question. */
export const READ_ONLY_TOOLS = new Set([
  "read",
  "read_image",
  "glob",
  "grep",
  "web_search",
  "web_fetch",
  "todo_write",
  "skill",
  "ask_user_question",
  "exit_plan_mode",
  "list_agents",
  "wait_agent",
  "job_list",
  "job_output",
  "create_goal",
  "get_goal",
  "update_goal",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  "working_directory",
  "structured_output",
  "memory_read",
]);

/**
 * The tools of dsh-base and this Bundle. dsh does not record which plugin registered a tool, so any
 * other name counts as an added plugin's; a tool missing here asks once too often, never too rarely.
 */
export const BUILT_IN_TOOLS: ReadonlySet<string> = new Set([
  ...READ_ONLY_TOOLS,
  "apply_patch",
  "bash",
  "edit",
  "interrupt_agent",
  "job_kill",
  "memory_delete",
  "memory_save",
  "pwsh",
  "send_message",
  "subagent",
  "write",
]);
