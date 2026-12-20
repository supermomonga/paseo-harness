# @supermomonga/paseo-harness-bundle

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) bundle that turns dsh into a Paseo-dedicated harness. It is installed and launched by the [paseo-harness Paseo provider plugin](https://github.com/supermomonga/paseo-harness); `dsh --profile paseo-harness` refuses to start on its own.

The patch layer (`cordis.patch.yml`) runs over `@deepseek-ai/dsh-base`. It:

- adds the paseo-harness surface, which serves one Paseo session (or one catalog or settings request) over the paseo-harness protocol on stdio;
- disables dsh's in-process subagent tools and agent teams, and registers `subagent`, `send_message`, `interrupt_agent`, `list_agents`, and `wait_agent` backed by Paseo child agents;
- registers the `paseo` subagent provider, so dsh's `workflow` runs its children as Paseo child agents;
- adds `ask_user_question`, answered through Paseo's question UI.
- adds auto memory for root agents: `memory_read`, `memory_save`, and `memory_delete` tools, the memory instructions and generated index in the system prompt, and logged extraction after completed turns with retryable create/edit/replace operations and a range cursor.

Requires dsh `>=0.3.0-rc.4 <0.3.1`. See the repository README and `docs/adr` for the design.
