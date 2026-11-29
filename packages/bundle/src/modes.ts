import type { ProviderMode, ProviderOptionControl } from "@getpaseo/plugin/server/provider";

export type ModeId = "ask" | "auto" | "auto-review" | "full-access";

/** A permission mode: a dsh permission preset, plus whether the Bundle confirms tools. */
export interface ModeDefinition {
  readonly id: ModeId;
  /**
   * The dsh permission preset, which sets the sandbox and the approval policy together. Modes
   * switch presets through dsh's preset service, so leaving the "auto" preset is recorded too.
   */
  readonly preset: "workspace-write" | "danger-full-access" | "auto";
  /** Whether the Bundle asks before tools that change files, run commands, or call MCP tools. */
  readonly confirmTools: boolean;
  readonly mode: ProviderMode;
}

/**
 * The paseo-harness permission modes (ADR 13). Plan mode is not one of them: as in dsh, it is an
 * independent toggle that neither reads nor changes the sandbox or the approval policy.
 */
export const MODES: readonly ModeDefinition[] = [
  {
    id: "ask",
    preset: "workspace-write",
    confirmTools: true,
    mode: {
      id: "ask",
      label: "Ask",
      description: "Asks before editing files, running commands, or calling MCP tools.",
      icon: "ShieldQuestion",
    },
  },
  {
    id: "auto",
    preset: "workspace-write",
    confirmTools: false,
    mode: {
      id: "auto",
      label: "Auto",
      description: "Works inside the workspace without asking. Asks only to leave the sandbox.",
      icon: "ShieldCheck",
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
      description: "No sandbox. The model reviews each tool call and asks you only about the ones it finds risky.",
      icon: "ScanSearch",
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
      isUnattended: true,
    },
  },
];

export const DEFAULT_MODE: ModeId = "ask";

/** The mode ID that earlier releases used for plan mode; such agents open in Ask with plan mode on. */
export const LEGACY_PLAN_MODE = "plan";

export function modeById(id: string | undefined | null): ModeDefinition | undefined {
  return MODES.find((mode) => mode.id === id);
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
]);
