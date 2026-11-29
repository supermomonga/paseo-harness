import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const CredentialSummarySchema = z.object({
  configured: z.boolean(),
  writable: z.boolean(),
  source: z.string().optional(),
  masked: z.string().optional(),
});

export const ModelsViewSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    deepseek: CredentialSummarySchema,
    routes: z.array(z.object({ id: z.string(), label: z.string(), images: z.boolean() })),
    /** Where other Routes are configured, for the hint on the screen. */
    patchFile: z.string(),
  }),
  z.object({ status: z.literal("unavailable"), message: z.string() }),
]);

export type ModelsView = z.infer<typeof ModelsViewSchema>;

export const modelsViewRpc = defineRpc({
  name: "models.view",
  input: z.object({}),
  output: ModelsViewSchema,
});

export const deepseekKeyRpc = defineRpc({
  name: "models.deepseek-key",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("set"), value: z.string().min(1).max(512) }),
    z.object({ action: z.literal("unset") }),
  ]),
  output: z.object({ deepseek: CredentialSummarySchema }),
});
