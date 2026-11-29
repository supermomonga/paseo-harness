import type { ProviderMode } from "@getpaseo/plugin/server/provider";

export type ModeId = "plan" | "ask" | "auto" | "full-access";

export interface ModeDefinition {
  readonly id: ModeId;
  readonly sandbox: "read-only" | "workspace-write" | "danger-full-access";
  readonly approval: "ask" | "never";
  /** Whether dsh's plan mode is on. */
  readonly plan: boolean;
  /** Whether the Bundle asks before tools that change files, run commands, or call MCP tools. */
  readonly confirmTools: boolean;
  readonly mode: ProviderMode;
}

/** The four paseo-harness modes and the dsh permissions behind each. */
export const MODES: readonly ModeDefinition[] = [
  {
    id: "plan",
    sandbox: "read-only",
    approval: "ask",
    plan: true,
    // The read-only sandbox already keeps the plan mode from changing anything.
    confirmTools: false,
    mode: {
      id: "plan",
      label: "Plan",
      description: "Read and plan only. Asks to approve the plan before changing anything.",
      icon: "ListChecks",
    },
  },
  {
    id: "ask",
    sandbox: "workspace-write",
    approval: "ask",
    plan: false,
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
    sandbox: "workspace-write",
    approval: "ask",
    plan: false,
    confirmTools: false,
    mode: {
      id: "auto",
      label: "Auto",
      description: "Works inside the workspace without asking. Asks only to leave the sandbox.",
      icon: "ShieldCheck",
    },
  },
  {
    id: "full-access",
    sandbox: "danger-full-access",
    approval: "never",
    plan: false,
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

export function modeById(id: string | undefined | null): ModeDefinition | undefined {
  return MODES.find((mode) => mode.id === id);
}

/** Tools that only read, so the Ask and Plan modes run them without a question. */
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
