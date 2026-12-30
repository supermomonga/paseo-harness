# Paseo Harness

Paseo Harness 是专为 Paseo 打造的智能体运行框架。使用它的智能体在 Paseo 中与其他智能体一样显示：流式输出的文本和推理、带差异的工具卡片、任务、提问、审批、计划审阅、子智能体、用量和每轮指标。在底层，它运行 DeepSeek Harness（dsh）的智能体循环和工具。

## 工作方式

对于每个 Paseo 会话，插件都会以自己的某个配置文件（profile）启动 dsh，并通过 stdio 转发 Paseo 的提供方协议。配置文件中的 Bundle 将 dsh 对接到 Paseo：

- Bundle 的 `subagent` 工具会创建 Paseo 子智能体。子智能体显示在 Paseo 中，并随父智能体一起归档。
- Paseo 的 MCP 服务器（包括其他 Paseo 插件提供的工具）会连接到每个会话。
- 审批遵循 Paseo 的工具策略：预先批准的 MCP 工具在 Ask 模式下跳过确认，Paseo 也可以不给未匹配的请求显示审批卡片而直接拒绝。
- 面板、设置和弹出层会跟随 Paseo 的 Interface、Content 和 Code 文字大小设置。
- 归档工作区之前，Paseo Harness 会警告该工作区智能体中仍在运行的 dsh 后台任务，以及没有项目的工作区中因 Paseo 管理的文件夹将被删除而遗留的自动记忆。
- dsh 的目标（goal）、后台任务和轨迹（trajectory）有各自的输入框胶囊按钮和面板。"回退到此消息"会在该位置分叉 dsh 会话。
- 自动记忆（Auto memory）为每个项目或工作区提供一份生成的索引和 Markdown 主题文件，保存在 Harness Home 中。根智能体通过专用记忆工具读写；`/memory` 打开 Memory 面板，用于编辑主题、控制每轮完成后自动进行的记忆提取，并查看其尝试次数、结束原因、用量和被丢弃的轮次范围。聊天底部的卡片会显示自动保存失败或因冲突跳过的状态，并可打开 Memory 面板。没有项目的工作区按文件夹路径保存记忆；如果 Paseo 在归档时删除其管理的文件夹，记忆仍留在 Harness Home 中，并在恢复工作区时重新使用。

Harness profile 是一组 dsh 插件、系统提示词、Skills 和环境变量。你可以在创建智能体时在输入框中选择，也可以将其设为项目的默认配置；子智能体可以使用与父智能体不同的配置文件。Global 保存所有配置文件共用的内容；`default` 配置文件始终存在。

模式对应 dsh 的权限预设：Read only、Workspace write（默认）、Ask、Full access 和 Auto review。Auto review 是 dsh 的实验性模式：每次工具调用前由智能体自身的模型进行审查，且不使用沙箱。在 Read only 模式下，你添加的 dsh 插件的工具在运行前会请求确认。Plan 是输入框中的独立开关，用于开启 dsh 的计划模式。

## 设置

- 需要 Paseo 0.22.0 或更高版本，支持 macOS（arm64、x64）、Linux（x64、arm64）和 Windows（x64、arm64）。目前仅在 Linux x64 上测试过。
- 打开插件的 **Runtime** 标签页并选择 **Install**，或在 Paseo 的提供方页面选择 **Update**。在此之前不会下载任何内容。安装过程会从 nodejs.org 下载 Node.js 24.22.3，并用固定的 SHA-256 校验；然后使用插件自带的锁文件，通过 `npm ci` 从 registry.npmjs.org 安装 dsh 0.4.0-rc.2 及其依赖，因此每个包的版本和完整性校验值都是固定的。插件自带的清单按锁定的版本批准四个依赖的安装脚本，npm 不会运行其他依赖的安装脚本：`node-pty` 和 `koffi` 检查预编译的原生二进制文件，只有在无法加载时才从源码编译；`@deepseek-ai/dsh-subprocess-local` 恢复 node-pty 辅助程序的可执行权限；`protobufjs` 检查依赖它的包声明版本的方式。它还会以同样的方式，用另一个锁文件安装 pnpm 11.29.1 和 `skills` CLI 1.13.1，用于添加你选择的 dsh 插件和 Skills。运行时约占 1.1 GB。
- 在 **Models** 标签页添加模型提供方及其 API 密钥：官方 DeepSeek API、dsh 内置目录中的提供方（OpenAI、Anthropic、OpenRouter、Groq 等）、Command Code、Experiential Labs、Fireworks Nexus、Mistral Vibe、Sakura AI Engine、Vercel Token Pass、RouterPlus Pass，或任何兼容 OpenAI、Anthropic 或 Gemini 的接口。密钥保存在 dsh 自己的凭据文件中，插件只以遮盖后的形式显示密钥。提供方和网页提供方的密钥只有在插件的设置页面中保存后才会使用；不会从环境变量或 `.env` 文件读取。
- 可选：在守护进程的环境中设置 `PASEO_HARNESS_NODE` 和 `PASEO_HARNESS_DSH`，可改用你自己的 Node.js 和 dsh；设置 `PASEO_HARNESS_TOOLS` 可指定包含你自己的 pnpm 和 `skills` 的目录；设置 `PASEO_HARNESS_HOME` 可更改数据目录。

## 设置页面

- **Models**：密钥、接口地址、模型列表、推理级别和重试策略，与 dsh Web 的 Models 页面相同。每个提供方都可以设置自己的 HTTP 或 HTTPS 代理。对于 OpenCode Go、Command Code、Experiential Labs、Fireworks Nexus、Mistral、Mistral Vibe 和 Vercel Token Pass，该标签页和 Paseo 的用量视图会显示套餐额度的使用情况；Command Code 的月度百分比与 Command Code CLI 一样按套餐的月度额度计算，剩余的 Credits 余额也以美元显示；Mistral 读取其 API 月度预算，Mistral Vibe 读取其 Vibe 月度预算；Fireworks Nexus 读取其套餐等级以及月度和 5 小时用量窗口；Vercel Token Pass 读取其月度额度，并在 Token Pass 套餐上显示 5 小时窗口（Token Pass Plus 没有 5 小时限制）。RouterPlus Pass 会在 Paseo 的用量视图中显示套餐标签和月度额度档位；RouterPlus 的 API 不提供 Pass 用量，请在 RouterPlus 的控制面板中查看。
- **Model Router**：可作为智能体模型选择的、带名称的 Model Router。每个 Router 按优先级列出你的提供方中的模型，每个请求都会发送给第一个能够处理它的模型。当某个套餐的额度或余额用完，或某个模型在重试后仍然失败时，会在同一个请求内由下一个模型接替；第一个模型恢复后，Router 会切换回去。一个智能体得知的情况会应用到所有智能体；该标签页会显示每个模型的状态和用量，上下文窗口弹窗会显示当前活动模型提供方的额度。
- **Harness profiles**：Global 和每个配置文件的 dsh 插件及其设置、Skills，以及系统提示词中的人设文本（配置文件可以沿用、追加或替换）；配置文件的环境变量；每个项目的默认配置文件；还有面向所有智能体的 Harness Home 全局 `AGENTS.md`，每个智能体都会在共享的 `~/.agents/AGENTS.md` 和各项目的 `AGENTS.md` 之外收到它。
- **Built-in tools**：dsh 自带工具的设置：shell 超时和输出上限、并行工具调用数、网页搜索和抓取提供方的顺序及其 API 密钥、子智能体的深度和数量、目标的轮数上限，以及会话日志上传。
- **Memory**：全局的 **Auto memory** 和 **Auto-save memories** 开关，并指引用户到单个智能体的 `/memory` 面板编辑项目或工作区的记忆主题。
- **Runtime**：安装、修复或删除运行时。

## 数据与访问

- 提示词、对话、智能体读取的文件以及工具结果会发送给所选模型的提供方；如果为该提供方设置了代理，则经由该代理发送。使用 Model Router 时，它们会发送给处理每个请求的模型的提供方，该模型由插件在你的机器上选择。在 Read only、Workspace write 和 Ask 模式下，dsh 在沙箱中运行命令；Full access 和 Auto review 模式不使用沙箱。
- dsh 的会话日志上传默认关闭：除非你在 Built-in tools 标签页将其开启以帮助改进 DeepSeek 的模型，否则不会在请求官方 DeepSeek API 时附带会话日志。dsh 的遥测处于默认的仅反馈模式：只有当你用 dsh 的 `/feedback` 命令发送反馈时才会上传该会话的日志。在守护进程的环境中将 `DSH_TELEMETRY_DISABLED` 设为任意非空值即可关闭。
- `web_search` 和 `web_fetch` 工具无需密钥。它们会把搜索查询，以及 Direct fetch（从你的机器直接抓取）无法处理的 URL，按顺序发送给已开启的网页提供方，直到有一个返回结果。默认情况下，搜索依次使用 Exa、Parallel、Keenable 和 Firecrawl，抓取依次使用 Jina Reader、Exa、Parallel、Firecrawl 和 Keenable，均无需密钥。Keenable 会记录并保存它在无密钥情况下收到的查询和 URL。TinyFish、Tavily、Brave Search，以及 Exa、Parallel、Firecrawl、Keenable 和 Jina 的密钥版 API，在你添加相应密钥后才会使用；DeepSeek 的搜索和抓取服务默认关闭。你的机器或本地网络上的 URL 只会交给 Direct fetch。请求会以 paseo-harness 的名义标明自己。
- 用量读取会使用已保存的密钥调用各提供方自己的用量 API：OpenCode Go、Command Code、Experiential Labs、Fireworks Nexus（其套餐以及月度和 5 小时套餐用量）、Vercel Token Pass（其月度额度和 5 小时窗口）、Mistral（其 API 月度预算）、Mistral Vibe（其 Vibe 月度预算）以及 DeepSeek 的余额。会话使用该提供方期间，插件会在每次响应后几秒读取一次，并在 Model Router 向该提供方发出的请求因额度或速率限制失败后立即读取一次；其余时间每 10 分钟读取一次。Paseo 的用量视图列出所有已配置的账号，而智能体的上下文窗口弹窗只显示当前模型的提供方（使用 Model Router 时为当前活动 Route 的提供方）。Sakura AI Engine 会在 Paseo 的用量视图中显示 **Free** 套餐标签和每月 3,000 次聊天请求额度；该服务不提供已用次数，请在 Sakura 的控制面板中查看。RouterPlus Pass 会显示 **Pass** 套餐标签和月度额度档位；RouterPlus 的 API 不提供 Pass 用量，请在 RouterPlus 的控制面板中查看。插件还会读取 Command Code 和 Experiential Labs 的模型目录、Fireworks Nexus 的编程模型目录和套餐、Mistral Vibe 的 Vibe Code 模型目录以及 Sakura AI Engine 的模型列表；Vercel Token Pass 的精选模型内置自 Vercel 的文档，RouterPlus Pass 的模型内置自 RouterPlus 的文档。
- 只有在你添加或更新时，才会从你指定的 npm 注册表、Git 仓库或 tarball 地址下载 dsh 插件和 Skills；来自仓库的插件会固定在添加时的提交。dsh 插件在 dsh 内以你的账户权限运行，不受其沙箱限制。如果某个插件的包带有安装脚本，本插件会列出这些包，并且只在你同意后运行；不支持已安装 dsh 版本的插件也只在你批准后运行。`skills` CLI 会通过 skills.sh 获取部分 GitHub 仓库；其使用情况上报已关闭。只有在你选择 **Check for updates** 时才会查询更新。从文件夹添加的 Skill 是链接，而不是副本。
- 配置文件的环境变量以纯文本形式保存在 Harness Home 中只有你的账户可以读取的文件里，并传递给该配置文件的 dsh 进程。
- 数据保存在守护进程用户的数据目录中（默认为 `~/.local/share/paseo-harness`，Windows 上为 `%LOCALAPPDATA%\paseo-harness`）：包括运行时，以及包含各配置文件及其 dsh 插件和 Skills、凭据和会话的 dsh 主目录。你自己的 `~/.dsh` 不会被读取或写入。插件更新后，插件会在下一个会话开始前用自带的副本重写配置文件中的 Bundle，你的设置文件会被保留。
- 自动记忆以纯 Markdown 文件的形式保存在 dsh 主目录的 `memory/` 中，按项目的规范根目录或工作区的文件夹路径分键。智能体使用的索引和主题会随提示词发送给所选模型提供方，并写入会话日志。自动保存记忆默认关闭，可在记忆面板或 Memory 标签页中开启。开启后，每轮完成后，插件会把最近完成的轮次和现有记忆作为额外请求（允许一次修复请求）发送给会话当前使用的 Route，消耗其额度；失败的轮次范围会在下一个完成的轮次时重试，两次失败后丢弃；在 Ask 和 Read only 模式下会跳过。记忆存储会拒绝明显的密钥，记忆不会被单独上传，也不与 Claude Code 共享。
- 在 **Harness profiles** 标签页编辑的全局 `AGENTS.md` 以纯 Markdown 文件保存在 Harness Home 中。每当智能体收到它时，它会随提示词发送给所选模型提供方，并记录在会话日志中。

## 限制

- 无法使用 dsh 的智能体团队工具和分叉子智能体，因为它们依赖 dsh 的进程内子智能体，而 Paseo 无法跟踪这些子智能体。
- 回退只恢复对话，不恢复文件。
- 不显示费用，因为 dsh 不计算费用；会显示 token 数、缓存命中率和上下文用量。
- 目标操作、后台任务输出和轨迹需要智能体的会话正在运行。
- 自动记忆仅保存在本机：不支持导入 Claude Code 记忆、团队或云端同步、自动整理、外部编辑器以及子智能体专用记忆。子智能体不使用自动记忆；Memory 面板需要 Paseo 仍然知道该智能体。
