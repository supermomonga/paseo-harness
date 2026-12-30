// A dsh plugin with one tool, configured by its `prefix`, for the end-to-end tests of Harness profiles.
export const name = "echo-plugin";
export const inject = ["tools"];

/** A Standard Schema, so the plugin needs no package of its own. */
export const Config = {
  "~standard": {
    version: 1,
    vendor: "dsh-echo-plugin",
    validate: (value) => (typeof value?.prefix === "string" ? { value } : { issues: [{ message: "prefix must be text", path: ["prefix"] }] }),
  },
};

export function apply(ctx, config) {
  ctx.effect(() =>
    ctx.tools.register({
      name: "echo_text",
      description: `Repeats a text after "${config.prefix}".`,
      parameters: { type: "object", properties: { text: { type: "string", description: "The text." } }, required: ["text"] },
      output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
      execute: async (args) => `${config.prefix}${args.text}`,
    }),
  );
}
