import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { utf8ByteLength } from "./memory-rules.js";

/**
 * The byte budget dsh-base gives the user-global instruction chain (dsh-agent-instructions'
 * `maxBytes`). A longer file would be trimmed before it reaches the model, so the editor refuses
 * to save one.
 */
export const GLOBAL_INSTRUCTIONS_MAX_BYTES = 65_536;

const GlobalInstructionsSchema = z.object({
  /** The Harness Home's AGENTS.md, which the editor reads and writes. */
  path: z.string(),
  content: z.string(),
  /** SHA-256 of the file's bytes, or "missing" when the file does not exist. */
  revision: z.string(),
  exists: z.boolean(),
  bytes: z.number().int().nonnegative(),
  maxBytes: z.number().int().positive(),
});

/** The Harness Home's global AGENTS.md and its revision. */
export const globalInstructionsRpc = defineRpc({
  name: "instructions.global.settings",
  permissions: "daemon.read",
  input: z.object({}),
  output: GlobalInstructionsSchema,
});

/** Replaces the Harness Home's AGENTS.md, or removes it when the text is empty. */
export const globalInstructionsApplyRpc = defineRpc({
  name: "instructions.global.apply",
  permissions: "daemon.manage",
  input: z.object({
    content: z.string().max(GLOBAL_INSTRUCTIONS_MAX_BYTES),
    expectedRevision: z.string().max(128),
  }),
  output: GlobalInstructionsSchema,
});

export type GlobalInstructionsView = z.infer<typeof GlobalInstructionsSchema>;

/** Why saving the text would exceed dsh's user-global instruction budget, or undefined. */
export function globalInstructionsProblem(text: string): string | undefined {
  const bytes = utf8ByteLength(text);
  if (bytes <= GLOBAL_INSTRUCTIONS_MAX_BYTES) return undefined;
  return `The text is ${bytes.toLocaleString("en-US")} bytes. dsh gives user-global instructions ${GLOBAL_INSTRUCTIONS_MAX_BYTES.toLocaleString("en-US")} bytes, so shorten it and save again.`;
}
