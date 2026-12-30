# Codex CLI 支持

Lectern 通过本机或 SSH 目标上的 tmux 驱动 OpenAI Codex CLI。当前仓库标注的测试版本是 **0.180.0**，以 [host-tools.ts](../src/shared/host-tools.ts) 为准。CI 安装 `@openai/codex@latest`，版本不一致会报告警告。文末 0.177.x 的样本和耗时保留为历史依据。共用的窗口、缓存与安全约束见[架构](architecture.md)。

## 设计

- **工作区与窗口**。侧栏顶部可选全部、Claude、Antigravity 或 Codex。`Workspace.agent` 和 `ConnectionProfile.agent` 为 `'codex'` 的条目交给 Codex 处理，合并展示不改变归属。手动添加的目录先列运行中的会话，可按需扫描历史。草稿可更换 CLI，页签可在独立窗口之间移动。
- **后端分流**：`Backend` 按 `cliBackends` 表把 Codex 文件夹交给 `src/codex/backend.ts` 的 `CodexBackend`（实现 `CliBackend`）；读屏结果放在 `ReadResult.cli = { kind: 'codex', read }`，控制器经 `src/codex/adapter.ts` 的适配器取状态、预览、卡片和回合控制。
- **启动**。[CodexBackend](../src/codex/backend.ts) 在 120×40 的 pane 中启动 `codex` 或 `codex resume <线程>`，传入 `--no-daemon`、`-c tui.status_line=…`、`-c tui.show_tooltips=false` 和 `-c features.default_mode_request_user_input=true`。共享 daemon 的环境与生命周期不适合按 pane 管理。按用户配置再传入 profile、模型、推理强度、`model_auto_compact_token_limit`、非阻塞提问所需的目录选项或完全放行参数 `--dangerously-bypass-approvals-and-sandbox`。这些启动覆盖只作用于对应进程。
- **状态栏**。`CODEX_STATUS_ITEMS` 依次为 `model`、`reasoning`、`run-state`、`thread-id`、`context-used`、`five-hour-limit`、`weekly-limit`、`approval-mode`、`permissions` 和 `fast-mode`。线程 ID 提前是为了降低窄屏截断风险。若 ID 不完整，`identifyThread` 还会检查该进程打开的文件。不能把旁问或子代理视图里的线程误绑为主线程。
- **会话 id**：Codex 不接受预先指定的 id。就绪后可在首次发送前给出线程 id。Lectern 先用自己的 id，读到线程 id 后写进 pane 选项和 `conversation-settings.json` 的 `codexConversations`，重启后页签、侧栏、记录仍对得上。pane 里 `/clear`、`/new` 换了线程时 pane 跟过去，原会话变成历史。
- **启动与目录信任**。以下启动顺序来自 0.177.4 的实测，用于解释现有守卫。该版本先画出输入框（还没有状态栏）再检查目录信任，信任后还要等模型列表（慢网络下几秒），其间状态栏是 `Approval mode unknown`、没有线程 id；这时发的消息要么被随后出现的信任框顶掉（Lectern 报「原生输入正在使用」并把消息放回输入框，确认信任后也不再发），要么留在框里（「Waiting for startup」）等 Codex 就绪才发出。
  - Lectern 把这段算作启动中（`screen.ts` 的 `codexLoading`）：启动等到对话框或加载完的输入框才算完成，读取状态是 unknown、不能发送，新对话的首条消息等它就绪后只发一次。信任框选「Back to Agent Command Center」或按 Esc 是拒绝：Codex 回到它的 Agent Command Center（Lectern 不操作这个界面），Lectern 随即结束这个 Codex，新对话回到草稿、消息放回输入框（`codex-ui-e2e`、`codex-backend-dialogs.test.ts`）。没有输入框也没有对话框的画面（Agent Command Center、面板、两者之间画到一半的帧）读作 unknown、不能发送，与发现会话一致：曾读成空闲，拒绝信任期间的一次读取让新对话把首条消息发给马上被结束的 Codex（报「没有在运行」，消息留在那个对话的输入框、发不出去）。
- **会话记录转换**：对于 paginated 格式的 rollout，界面以 `event_msg/item_completed`（UserMessage、AgentMessage、Reasoning、CommandExecution、FileChange、McpToolCall……）和 `task_started`/`task_complete`/`turn_aborted` 为准，`response_item` 只补图片字节、无界面项的工具调用等（`src/codex/transcript.ts`）。读取时转成 Claude Code 形状的记录，记录 id 是 `<rollout id>:<ordinal>`，父记录按 ordinal 推。0.162 及更早的 legacy 记录降级转换并在开头说明（`legacy.ts`）。
- **跨文件的历史**：回退新建 `…-<线程>_<rollout>.jsonl`，分叉新建线程文件，两者首行的 `session_meta.history_base` 指向前一段的字节前缀；Lectern 沿这条链逐段读（`lineage.ts`），游标是整段历史里的逻辑偏移。旧段可能是 `.jsonl.zst`：目标机有 zstd 就在那边解压一次，放进 `$TMPDIR/lectern-codex-<uid>/`（本人所有、0700、不是链接；按 inode、mtime、大小命名，最多两份），之后各页和轮次导航扫描都读它；翻到该文件开头即删，10 分钟没读的由之后的轮询删，退出 Lectern 时全部删掉；目录不可用时退回每页解压到所需位置。目标机没有 zstd 就把压缩文件传回本机解压，翻页时缓存最近两个，不重复传输。
- **读取**：首读从末尾 2 MiB 里第一个轮次起点开始（转换要从一轮的开头读，找不到就扩到 16 MiB），实时每次最多 1 MiB；首读读到当前文件开头（回退、分叉后的短文件）时沿 `history_base` 往前段继续读旧页（先 1 MiB，再 ×4，合计最多 16 MiB），每页在轮次起点切，补到和 Claude Code 一样的首屏：24 轮或 256 行（`first-screen.ts`，行数不计 Codex 自用行）；往上翻页同样对齐轮次起点，`lineStarts` 在源文件的行首切。轮次导航未加载的部分由目标机 awk 扫描（`turn-index.ts`），从当前段往前逐段扫到最近的压缩，`.zst` 段经 zstd 扫描。
- **状态**。[screen.ts](../src/codex/screen.ts) 综合忙碌行、流式提示、状态栏 run-state、标题和弹框，发出后由 `SendStarts` 覆盖忙碌行尚未出现的空档。Ready 时不能凭残留的标题动画判忙。未完成启动、原生面板遮挡或处于其他线程时不要发消息。发现列表的 `statusAt` 和已打开页签读取器的 `SidebarStatusObservation.at` 用于判断哪份观察更新。重新挂载时，如果同一窗格较新的空闲观察携带同一文件超过旧快照位置的完成记录，侧栏采用新状态。持续运行时较早的异步回答仍可标记为未读，工作中的圆点优先显示。
- **发送**。先在一次目标命令中取得窗格列表和候选画面，校验绑定和输入状态。通过[本机或远端 tmux 回读验证](../src/backend/paste-buffer.ts)后用括号粘贴输入，再复核输入框与补全状态。提交按键的同一条目标命令还会复核当前会话绑定、窗格、进程和输入框区域。普通聊天空闲时用原生 Enter，普通回合中默认用 Tab 排队，插话用 Enter。界面的普通回合快捷键分别是 Enter 排队、Ctrl/⌘+Enter 插话。持续运行回合另见下文。`!` 开头进入 shell 模式，命令直接在目标机执行。普通文字要防止误触斜杠命令，末尾的 `@` 与 `$` 要处理补全，长粘贴要识别折叠占位。只有明确未发键且同一段粘贴仍在框里才可重试。
- **图片**：Codex 不读 `@` 引用，但会把单独粘贴的图片路径附成图片（框里变成 `[Image #N]`）。Lectern 先把文字里 `@` 引用的每张图片（png、jpg、gif、webp、bmp）的路径单独粘贴、核对附上了，再粘贴文字（`attachments.ts`）；Codex 把路径留成文字（文件不在、不是图片、模型不收图片）就撤回并说明，不发送。读回时去掉 Codex 写进提问的 `[Image #N]` 占位（按 `text_elements` 的字节范围），图片和引用一一对应时只由引用显示，不重复。
- **@ 文件**：Codex 自己的 `@` 列表也只插入路径文字，模型需要时自己读文件；Lectern 的 `@` 补全照常列出目录里的文件，发出的是 `@路径` 文字。
- **停止回合**。[后端](../src/codex/backend.ts)的 `stopScript` 在同一条目标机命令里检查忙碌行、有效的中断提示或 Working、Waiting、Thinking 状态，只发一次 Esc。刚提交消息时会短暂等忙碌状态出现。停止主回合不用 Ctrl+C，以免空闲时退出 Codex。停止后若原生输入框完整退回了排队消息，核对无误后才把它们取回 Lectern 的输入框。
- **关闭会话**。先复核会话、pane 和进程身份。「只关闲置」还要复核空闲状态。空闲且输入框可用时，有后台终端则先用 `/stop` 结束它们，再在空框里提交 `/quit`。忙碌、有对话框、命令失败或超时未退出时，关闭对应 pane。Linux 上还会核查并清理该会话的沙箱进程组。已保存的线程可从历史记录续接。关闭页签本身不会退出进程。
- **模型与强度**。[models.ts](../src/codex/models.ts) 综合目标机配置、profile、登录类型和模型目录。先看指定目录文件，按提供方选择可用的 `models_cache.json`，必要时用 `codex debug models --bundled`。运行中用 `/model <slug> --reasoning=<档>` 调整。Max / Ultra 切换可能暂时用动画取代状态栏。确认切换后可短时保留同一进程的读数，不能把动画文字当成模型、空目录或启动失败。
- **上下文与额度**。[observation.ts](../src/codex/observation.ts) 结合状态栏、`token_count` 的 `last_token_usage.total_tokens` 与目录窗口，按[自动压缩阈值](../src/shared/compact-threshold.ts)计算进度。会话设置支持 token 数、K 或 M 单位，最小 1,000，不支持百分比。订阅额度按可用读数展示。侧栏固定额度账号不会切换登录，切号要走[账号服务](../src/main/accounts-service.ts)，受目标系统和凭据存储方式限制。
- **回复显示**。`commentary` 和工具调用归入执行过程，`final_answer` 作为回答。Codex 开启分段折叠，回复中的 HTML 按普通文本显示。`task_complete.duration_ms` 包含等待用户确认和作答的时间。三项行为分别见 [CLI_DISPLAY](../src/renderer/agents.ts) 的 `processFolds`、`replyHtml` 和 `timeWithWaits`。
- **自定义配置文件**。[settings-file.ts](../src/codex/settings-file.ts) 接受 TOML，使用 config.toml 的键，作为 Codex 自己的 profile（`--profile <名>` 叠加 `$CODEX_HOME/<名>.config.toml`）。`-c` 只收冻结的旧键表、值会出现在命令行上、相对路径按目录解析，所以不逐键转成 `-c`。Lectern 把文件复制到私有目录（0700，与 Claude Code 的私有设置同一处），在 CODEX_HOME 里建 `lectern-<uuid>.config.toml` 链接指向副本（`ln -s`，不覆盖任何已有文件）；Codex 每开一个新线程（/new、/clear、/fork）都重读 profile，并把自己的保存（`/model` 回车的默认值、启动时的 `tui.screen_reader_detection_done`）写进 profile，所以链接保留到这个 Codex 退出：pane 的 shell 在 exec 前记下 Codex 的 pid 并起一个监视进程，进程结束就删链接和副本；每次建 profile 时再清理一遍 Codex 已退出或副本已不在的链接。选的文件本来就是 CODEX_HOME 里的 `<名>.config.toml` 时直接用这个名字。
  - 验证时运行 `codex --strict-config --no-daemon --profile <名> -c tui.status_line=…`，stdin 不是终端——Codex 先加载全部配置层（未知键报 `文件:行:列`），然后停在「stdin is not a terminal」，不开回合、不联网，约 50 ms（ChatGPT 登录下也一样）。错误里的私有路径换回用户填的路径，Codex 引用的源码行不显示。
  - Lectern 的 `-c tui.status_line=…` 是会话层，高于 profile：文件里 `tui` 的其他键照常生效，状态栏项被 Lectern 的取代，启动前的覆盖提示列出 config.toml 和文件里的 `tui.status_line`。文件按会话存，续接带上，pane 里换到新线程（/clear、/new、/fork）时新线程继承；模型列表按文件读出它的 model、强度和提供方。文件里的相对路径按 CODEX_HOME 解析（Codex 对 profile 就这样）。续接时 Codex 恢复这段对话自己记下的模型和强度（`thread/resume`），文件里的 `model`、`model_reasoning_effort` 只决定新对话，其余键照常生效。
- **提问**。支持阻塞的 `request_user_input` 和非阻塞的 `request_user_input_async`，是否可用还取决于模型目录和配置。阻塞卡等待作答，非阻塞卡可在回合继续运行时处理，需区分用户在终端已处理、原生视图仍可答和回合结束后补答。
  - **启动**：Lectern 启动的 Codex 一律加 `-c features.default_mode_request_user_input=true`：两种工具都提供时阻塞式也照样能用（不加的话模型在默认模式调用它只会得到「unavailable」，白费一次调用；这个开关只改阻塞工具的可用模式和描述，默认模式模板不变），代价是终端页脚多一个「⚠ 1 warning」（不稳定功能，不写进记录）。设置 → 会话「Codex：允许非阻塞提问」默认开（`codexAsyncQuestions`，只有存的是 false 才关；0.5.0-beta.1、beta.2 会把当时的默认值 false 存下来，读到没有 `codexQuestionsRev` 的偏好按新默认值），关掉时由 pane 的 shell 在 `exec codex` 前生成这台机器上 Codex 会用的目录（ChatGPT 登录优先 `$CODEX_HOME/models_cache.json`，否则 `codex debug models`：config.toml 的 model_catalog_json、提供方的远程目录或缓存、自定义提供方的内置目录；配置文件 profile 指定的 model_catalog_json / model_provider 优先；都不行用 `--bundled`），只把这两项改名，存进 Lectern 的私有目录，`-c model_catalog_json=<副本>` 传入（`-c` 高于所有文件层，用户的文件不改），Codex 退出后由监视进程删除（`blocking-questions.ts`）。副本的代价：静态目录让 Codex 本会话不再刷新目录；静态目录下 Codex 不再从目录指令里删去 update_plan 段落（内置目录里没有这类段落）。
  - **非阻塞问答卡**（`AsyncQuestionCard.tsx`、`async-answer.ts`、`async-view.ts`）：调用写成 `delivery: async` 的 AgentMessage（id 是 call_id），在回复里显示成一张卡片，列出每道题和建议答案；答案是一条用户消息，信封与 Codex 自己的一样：`<send_user_message_question_reply>\n[{"answer","question","questionItemId":"[\"request_user_input_async\",\"<call_id>\",<序号>]"}]\n</send_user_message_question_reply>`（`shared/codex-async.ts` 的 `asyncReplyEnvelope`，题目按 Codex 截到 512 字节、换行换成空格）。卡片的已答状态从记录里读（`ChatMessage.asyncReplies`），还没送达的答案先从 Lectern 的记忆和屏上的「Messages to be submitted after next tool call」里取，标「待送达」；Lectern 跳过的标「已跳过」，Codex 不再保留的标「已在终端处理」，之后又发了别的消息（不是答复）的标「未回答」。和阻塞式问答卡一样按题作答：每道开着的题有建议答案（点了直接发）、「自己写」（Enter 发送，Shift+Enter 换行）和「跳过」，多题依次作答。
  - **迟到的点击**。发键或发送答案前，[主进程](../src/main/controller.ts)核对当前会话、pane 和[原问题](../src/shared/codex-async.ts)的调用 ID、题号、标题与选项。已回答、已跳过、终端已处理或被新提示取代的问题不能再提交。只答一题不会使其余题失效。活动问题、模型切换、审批等待和发送标记按工作区和窗格进程区分。
  - **按键**（回合进行中、Codex 还保留这道题）：收起时（输入框上方 `? 3 questions` / `shift+← to answer`）按提示里的键（Shift+←）打开，键只绑定提示那一行；打开后从当前题出发，先朝 Lectern 预计的位置（本轮按提问顺序、去掉已答和已处理的）用 Shift+← / Shift+→ 一题一题移，按题目文字和建议答案认题，最后一题绝不再按 Shift+←（有排队时它会把最后一条排队取回输入框），第一题只有收起时才按 Shift+→；选项用 ↑/↓ 一格一格移到目标行，自填先移到 Codex 的 Other 行（选项里有叫 Other 的时它写「Other (write an answer)」）、有草稿就 Ctrl+U 逐行清空、再括号粘贴（超过 1000 字折成 `[Pasted Content N chars]`），然后 Enter 一次；跳过按提示里的 `^]`；这道题离开视图（下一题顶上来或输入框回来）才算成功，「Scroll to read the entire option」「Answer too long」算没发出；最后 Shift+→ 收起到输入框回来。每一键都在同一条目标命令里核对 pane 和视图那几行、发键、等画面变化，再看到预期效果才按下一键（3 秒没看到算「未确认」，不重发）；中途画面不对就停，只在画面仍是认得的视图时把它收起。绝不按 Esc（中断整轮）。
  - **键名按平台**：Codex 的提示按它自己所在的平台写修饰键（`tui/src/key_hint.rs`）：macOS 是 `⇧← to answer`、`⌃] skip`、`⌥↑`，Linux 是 `shift+←`、`^]`、`alt+↑`，其他平台 `ctrl+]`。两种都要认（0.5.0 只认 Linux 的，macOS 上一题都答不了，`TMUX_KEYS`）。收起行的倒计时（` · Ns`，提问后 10–30 秒每秒重画）不在按键绑定的那一行里（只绑定提示行），倒计时内和倒计时结束后作答都实测过（`codex-async-timing-backend`）。
  - **未读和折叠**：提问写成异步的 final_answer，但不算「回复完成」（侧栏不因提问标未读，回合结束才标，`REPLY_AWK` 跳过带 `questions` 的那一行）。回复结束后执行过程折叠起来时，里面还有能作答的提问就保持展开（`MessageDisplay` 的 `waitsForAnswer`）。
  - **回复结束后**：Codex 在回合结束时丢掉所有待答问题（打了字的草稿放回主输入框），也会在用户发出任何别的消息（排队或插话）时丢掉；Lectern 之后作答就把信封作为一条消息发出（空闲 Enter 开新的一轮，回复中 Enter 插话），每道题一条，与 Codex 视图一致，模型收到的内容相同；跳过只记在 Lectern 里。回合进行中视图里找不到这道题（终端里跳过或答过，或被别的消息丢掉）就收起视图、卡片标「已在终端处理」；回合进行中 Codex 一题都不保留（连续两次读屏输入框上方没有问题）时，本轮还开着的题都这样标。视图里还有本轮的问题时不答更早回合的题（发消息会让 Codex 丢掉本轮的问题），提示先答本轮的。
  - **排队**：待答问题在时 Alt+↑ 会打开问题视图而不是取回排队，撤回排队和「立即发送队列」此时停下并说明。
- **Persistent 与 Sleeping**。[屏幕解析](../src/codex/screen.ts)同时识别完整和紧凑提示，`∞` 可以省略，提示可用竖线分隔。回答后短暂无忙碌行时，Working、Waiting、Thinking 等 run-state 仍可表明回合未结束。[适配器](../src/codex/adapter.ts)只在回合运行且有 Persistent 或 Sleeping 提示时开启 `steerOnly`。此时按 Enter 插话，不加到回合末尾队列。Sleeping 单独显示为「休眠等待」，可发消息唤醒或停止。空闲提示本身不能推断回合还在运行。
- **长回合消息**。一次回合可以有多段正式回答和多条用户插话。异步消息和中途的正式回答也可产生未读，未答问题有独立规则。每段回答之前的过程分别折叠，插话后的计时从插话起算。未读进度、休眠状态和完成提示音要分开判断。
- **子代理和 Ultra**。识别普通 `›` 和 Ultra 的 `»` 输入框。在子代理线程视图中禁止直接向主线程发消息。若 `! Approval needed in …` 持续超过 1.5 秒仍无审批框，可通过查看请求卡进入 `/subagents` 定位原生审批，由用户决定。拒绝并给出指导时，主线程可能仍在运行，须按插话处理。参见 [dialogs.ts](../src/codex/dialogs.ts) 和 [dialog-keys.ts](../src/codex/dialog-keys.ts)。
- **旁问**。`/side` 和 `/btw` 进入同一功能。[side.ts](../src/codex/side.ts) 区分主会话和临时线程，兼容分栏、窄屏、行内和居中归档确认。旁问遇到审批或提问不能代答。关闭时只操作已核实的临时线程，并确认主输入框回来。`/review` 后要区分旁问开始前的中断记录。
- **目标**。[命令规则](../src/shared/codex-commands.ts)支持 `/goal` 查看，带目标文字时设置，以及 `pause`、`resume`、`clear`。记录中区分 `active`、`paused`、`blocked`、`usage_limited`、`budget_limited`、`complete`。前几种可恢复状态的屏幕提示见 [goal.ts](../src/codex/goal.ts)，记录恢复和去重见 [transcript.ts](../src/codex/transcript.ts)。
- **回退列表**：与 Codex 自己的回退浏览一致——提问和插话都在列表里，`!` 命令、斜杠命令和 Codex 自己的上下文不在；插话 Codex 不让单独回退（「the selected prompt is a steer」），Lectern 的列表里它不可选并写明原因，悬停的「回退到这里」和右键菜单同样停用。
- **不提供的**：手动把终端绑定到某段对话、Ultracode、提示缓存时长、hooks 录制都是 Claude Code 专有。

## 测试

- [主会话](../src/codex/backend.ts)与[子代理](../src/codex/activity-backend.ts)共用[分块行读取器](../src/agy/read.ts)。未完成的行保留独立的字节片段，换行后再解码。关闭读取器后，迟到的记录不能覆盖重开后的游标。分块与乱序回归见 `agy-read.test.ts` 和 `backend.test.ts`。
- `npm run test:ssh:harness -- --agent codex` 使用本机回环 SSH、私有 tmux 和假模型服务跑真实 Codex。命令延时、长对话与后台切换的实测见[性能与长稳验证](performance.md)。

- **沙箱**（`scripts/codex-matrix/sandbox.mjs`）：独立 HOME、CODEX_HOME、TMPDIR（CODEX_HOME 不能在系统临时目录下，否则 Codex 不建沙箱辅助程序）、关更新与分析、假 API key 或伪造的 ChatGPT 登录、私有 tmux；`--no-daemon` 启动。不碰真实 `~/.codex`，不复制任何凭据。
- **假服务**（`scripts/codex-matrix/fake-codex.mjs`）：回环 Responses SSE，按提问里的 `cx:<计划>` 回文字、思考、工具调用、子代理、压缩、出错；兼 HTTP(S) 代理，外连一律拒绝并记录；ChatGPT 模式用沙箱自签 CA 扮演 chatgpt.com 的模型目录、额度和账号检查。
- **长会话**（`scripts/codex-matrix/big-history.mjs`）：从真实 0.177.3 的一轮克隆出几百轮，带压缩、数 MB 的图片、回退文件、分叉和 `.zst` 段，给显示测试和性能采样用。
- **样本单测**：`tests/codex-transcript.test.ts`（一次读完、实时分块、末页起读往上翻结果相同）、`codex-turn-index`、`codex-read`、`codex-big-history`、`codex-screen`（`tests/fixtures/codex/screens/`）、`codex-status-line`、`codex-models`、`codex-observation`、`codex-dialogs`、`codex-async-view`（非阻塞问题视图：收起、第几题、Other 输入中、长粘贴、待送达的答案，样本 `tests/fixtures/codex/async/`，真实 0.177.4）、`codex-async-setting`（默认开与旧偏好的迁移）、`codex-composer`（附图、读回提问）、`codex-wording`（全部词条对 Codex 不写别的 CLI 的名字）。
- **真实 Codex 的后端测试**（没装 codex 时跳过）：`codex-backend`、`codex-backend-dialogs`、`codex-commands-backend`、`codex-backend-activity`、`codex-composer-backend`（图片、拒收的图片、`@`），`codex-async-answer-backend`（非阻塞提问：回复中按键作答多题、自填、跳过，回复结束后发消息作答，终端里先跳过或答过）、`codex-async-timing-backend`（按真实时长：同卡第一题在倒计时内作答，第二题在结束后作答、回合一直不等作答直到结束时侧栏的状态与未读，再在卡片上作答），以及每条目标命令加 250 毫秒的 `codex-latency`（发送、排队、停止、权限卡、`/quit`）、`codex-async-answer-latency`（含上面按真实时长的三种情形）和 `codex-composer-backend` 的慢链路一项。
- **桌面测试**。用 `npm run test:all -- --list` 查看当前步骤。`codex-ui-e2e` 验证新建、重启和续接。`codex-dialogs-e2e`、`codex-commands-e2e`、`codex-composer-e2e`、`codex-settings-e2e` 分别覆盖卡片、命令、输入和配置。`codex-activity-e2e`、`codex-display-e2e`、`codex-reads-e2e` 和 `codex-persistent-e2e` 验证活动、展示、长历史和长回合。`agent-tabs-e2e` 检查各 CLI 的工作区与页签，`multi-window-chrome-e2e` 检查跨窗操作，`accounts-e2e` 使用假登录。
- **新版本回归**。重点运行 [Ultra](../tests/codex-ultra.test.ts)、[Persistent](../tests/codex-persistent.test.ts)、[提示行和屏幕](../tests/codex-screen.test.ts)、[目标](../tests/codex-goal.test.ts)、[线程确认](../tests/codex-thread-identify.test.ts)、[接管恢复](../tests/codex-manual-recovery-controller.test.ts) 和 [旁问关闭](../tests/codex-side-close.test.ts)。安装了 Codex 时可加 [Ultra 集成测试](../tests/codex-ultra-backend.test.ts)。
- **性能采样**（不在测试套件里）：`scripts/probe-cli-load.ts`（三个 CLI 同等规模的会话：首读、往上翻、轮次扫描、空闲轮询，加 250 毫秒延迟的首读）、`scripts/probe-cli-send-latency.ts`（每条目标命令加 250 毫秒时的发送与停止）。结果见下节。
- **CI**。[工作流](../.github/workflows/ci.yml)在 Linux 与 macOS 安装 `@openai/codex@latest` 并核对版本。假服务和隔离账号只用于测试，真实账号的配置和凭据不得拷入。

## 功能对照（与 Claude Code、Antigravity 比）

「—」表示 Lectern 的 Codex 路径没有提供此功能。表中按键指 CLI 收到的键，与应用快捷键区分。

| 功能 | Codex | 依据 / 测试 |
|---|---|---|
| 发现会话、运行中 pane 合并、未读 | 有 | `state_5.sqlite` 与 rollout，结合已完成消息和长回合的中途回答。`codex-read`、`codex-backend`、`codex-persistent` |
| 新建、续接、完全放行续接、关闭 | 有 | 完全放行不弹确认；`codex-backend`、`codex-backend-dialogs`、`codex-ui-e2e` |
| 新建时完全放行启动 | 有 | 草稿的「启动方式」；不弹确认，未信任的文件夹先问信任；`requirements.toml` 不允许时以别的模式启动并提示；`codex-backend-dialogs`、`codex-ui-e2e` |
| 重启和断线后标题、页签、id 对应 | 有 | `codexConversations`；`codex-ui-e2e` 的重启 |
| 读取、流式预览、往上翻页、长记录分块 | 有 | 对齐轮次起点、跨文件、`.zst`；`codex-read`、`codex-big-history` |
| 长字段截断补读 | — | 命令输出 64 KiB 截断，别处没有完整内容，显示说明 |
| 跨文件的历史接续 | 有 | `history_base` 链（回退、分叉）；`codex-read` |
| 对话搜索、轮次导航（含未加载部分）、压缩分隔线 | 有 | awk 逐段扫到最近的压缩，`.zst` 经 zstd；`codex-display-e2e`、`codex-turn-index` |
| 回复结束时间和用时 | 有（含等待时间） | `task_complete.duration_ms`；`codex-display-e2e` |
| 执行过程折叠 | 有 | commentary 与工具 = 过程，final_answer = 回答 |
| 回复里的 HTML | 不开启 | 基础指令要求 Markdown，终端原样显示；`codex-display-e2e` |
| 发送（多行、长内容、斜杠、`@`、图片） | 有（非图片 `@` 只是文字） | 括号粘贴，图片按路径单独粘贴；`codex-composer-backend`、`codex-composer-e2e` |
| 停止、排队、立即发送队列、撤回排队 | 视回合而定 | 普通回合用 Tab 排队，Enter 插话，Alt+↑ 取回。非阻塞问题占用快捷键时暂停取回。`codex-queue`、`codex-commands-e2e` |
| 发送后到忙碌行出现前算回复中 | 有 | 实测 27 毫秒；`SendStarts` |
| 权限卡、问答卡（含自填）、目录信任、已答问答卡 | 有 | codex/dialogs 分支；`codex-dialogs-e2e` |
| 非阻塞提问（默认放开）在回复里的提问卡上作答：建议答案、自己写、跳过，回复中和回复结束后 | 有 | 回复中按键驱动 Codex 的问题视图，结束后发同样的信封；`codex-async-view`、`codex-async-answer-backend`、`codex-async-answer-latency`、`codex-dialogs-e2e` |
| 只用阻塞式提问（默认模式也可提问），设置里关掉非阻塞提问时 | 有 | 目录副本去掉 `request_user_input_async`；`codex-blocking-questions`、`codex-blocking-questions-backend`、`codex-dialogs-e2e` |
| SSH 下对话框每键一趟往返 | 有 | `dialog-keys.ts`；`codex-latency` |
| 「/」补全：内置命令和技能 | 有 | 技能来自 `codex debug prompt-input`，按 `$名字` 插入，`$` 也能补全；不认识的命令不发；`codex-commands` |
| 压缩、回退、分叉、改名、`/clear`、`/goal`、`/review` | 有 | 回退经两下 Esc 浏览，插话不可单独回退。目标支持恢复。`codex-commands-backend`、`codex-commands-latency`、`codex-goal` |
| `/side`、`/btw` | 有 | 兼容窄屏与两类临时线程归档确认。`codex-side-close`、`codex-ultra` |
| 子代理列表、状态、对话 | 有（V1、V2） | 列表来自 `state_5.sqlite` 的 `thread_spawn_edges`（读不到时扫 rollout 首行），状态看子 rollout 最后的轮次事件；子 rollout 对 interrupt_agent 和会话关闭都写 `turn_aborted` "interrupted"，所以列表同时按偏移增量扫本对话 rollout 里的 SubAgentActivity `interrupted`，会话关闭后仍判已停止；下一轮才送达的 FINAL_ANSWER 按列表里的路径带上线程 id；`codex-subagents`、`codex-backend-activity`、`codex-reads-backend` |
| 子代理进度标签 | — | Codex 不给子代理写进度标签 |
| 后台命令、前台命令卡 | 有（前台卡无输出行数） | 超过 `yield_time_ms` 转后台，运行中的最后几行读 `/ps`，结束后读结束通知里的完整输出；脚本没打印会话 id 的，取同一轮里 Codex 的 `<command_sessions>` 提示中唯一的新 id；`codex-activity`、`codex-activity-e2e`、`codex-reads-e2e` |
| `!` 命令 | 有 | 原样粘贴进 shell 模式，自成一轮、不发模型请求 |
| 等待（clock.sleep） | 有 | 回合仍在运行，有等待提示时单独显示休眠状态 |
| Persistent 长回合 | 有 | 运行中只插话，可停止，休眠时可唤醒。`codex-persistent`、`codex-persistent-backend`、`codex-persistent-e2e` |
| Ultra 与子代理审批 | 有 | 处理切换动画、子代理线程输入保护与拒绝后的指导。`codex-ultra`、`codex-ultra-backend` |
| 任务清单 | 有（跟随所在那一轮） | `update_plan` 默认关，用户配置开了才有 |
| 后台代理计数、横幅 | 有 | 卡片、侧栏、任务栏、横幅同一来源；`codex-background-controller` |
| 定时任务 | — | Codex 没有定时工具（sleep 只在回合内） |
| 模型列表、新对话默认值、运行中切换 | 有 | 指定目录文件、缓存或内置目录，`/model <slug> --reasoning=`。`codex-models`、`codex-composer-e2e` |
| 切换后重读 CLI 的默认值 | 不需要 | `/model … --reasoning` 只改本会话，不写 config.toml |
| 上下文圆环按自动压缩阈值、悬停两条进度条 | 有 | 阈值 min(配置, 窗口 × 90%)；`codex-observation` |
| 订阅额度和登录切换 | 有条件 | 订阅额度按上报窗口显示。使用系统密钥环等场景限制切号。`codex-observation`、`accounts-e2e` |
| 权限模式徽标 | 有 | 状态栏 `approval-mode`、`permissions`，计划模式 |
| 自定义配置文件 | 有（TOML，作为 profile） | `--strict-config` 校验，私有副本链接进 CODEX_HOME、Codex 退出后删除；`codex-settings-file`、`codex-settings-backend`、`codex-settings-e2e` |
| 查看终端原屏、接管终端 | 有 | `codex-composer-e2e` |
| 手动把终端绑定到某段对话、Ultracode、提示缓存时长、hooks 录制 | — | Claude Code 专有 |
| CLI 版本检测与提示 | 有 | `TESTED_CODEX`；`host-tools.test.ts` |
| 侧栏切换、合并展示与跨窗口页签 | 有 | `agent-tabs-e2e`、`multi-window-chrome-e2e` |

## 性能（与 Claude Code、Antigravity 比，本机 Linux，2026-12-12）

**读取**（`scripts/probe-cli-load.ts`：300 轮、每 100 轮一次压缩、每 25 条提问一张约 2 MiB 的图片，同样的提问和回复；Antigravity CLI 的记录只存图片路径，所以小得多；没有 pane，目标命令在本机跑；时间是墙钟，「目标 CPU」是目标命令的 CPU，「本机 CPU」是 Lectern 解码、转换的 CPU）：

| | Claude Code | Antigravity CLI | Codex CLI（一个文件） | Codex CLI（回退 + 分叉 + `.zst`） |
|---|---|---|---|---|
| 记录大小 | 27.1 MiB | 0.3 MiB | 30.3 MiB | 21.4 MiB（三个文件） |
| 首读（中位数） | 15 ms，1 条命令，128 KiB，24 轮 | 28 ms，1 条，299 KiB，全部 | 29 ms，1 条，296 KiB，24 轮 | 29 ms，2 条，340 KiB，24 轮（分叉 3 轮 + 回退文件 21 轮） |
| 首读，每条命令 +250 ms | 265 ms，1 条 | 279 ms，1 条 | 281 ms，1 条 | 547 ms，2 条 |
| 轮次导航扫描未加载部分 | 72 ms，1 条，81 KiB（75 轮） | — | 72 ms，1 条，85 KiB（75 轮） | 138 ms，2 条，87 KiB（77 轮，跨进 `.zst`，顺便建解压副本） |
| 往上翻到开头（3 MiB 一页） | 138 ms，5 条，27.1 MiB | — | 588 ms，11 条，30.0 MiB | 643 ms，11 条，30.0 MiB（目标 CPU 220 ms） |
| 空闲轮询（中位数） | 11 ms，1 条，0 KiB | 14 ms，1 条，0 KiB | 15 ms，1 条，0 KiB | 15 ms，1 条，0 KiB |

- 首读、轮询、扫描和 SSH 下的往返次数与另两个 CLI 相同。往上翻页每页约 55 ms，比 Claude Code（约 28 ms）慢：Codex 的记录要逐行转换成 Claude Code 的形状（解析、重组、写回），Claude Code 的原样传过来；SSH 下传输量相同（30 MiB 对 27 MiB），传输时间占大头。
- 本分支修掉的：翻页时每条记录只序列化一次（原来两次，图片行有几 MB）；目标端从页起点读（原来每页都从文件头读到页尾，整段翻完是平方级），目标 CPU 从 490 ms 降到 200 ms、翻页总时间 801 → 583 ms；`.zst` 只解压到所需位置（1341 → 841 ms）；目标机没有 zstd 时压缩文件只传一次（原来每页整份重传）；轮次导航扫描经 zstd 扫 `.zst` 段（原来停在那里，压缩前的轮看不到）。
- 回退或分叉后的新文件很短时，首屏往前段补到 24 轮，多一条目标命令（SSH 下多一次往返：每条 +250 ms 时 547 对 269 ms）；没有前段的对话仍是 1 条。
- `.zst` 段：以前每页都在目标机从头解压到页尾（扫描加翻页 114 + 827 ms，目标 CPU 60 + 430 ms），现在解压一次到私有副本（138 + 643 ms，目标 CPU 70 + 220 ms）；SSH 下只传页本身（`scripts/probe-cli-load.ts` 前后各采一次）。

**发送与停止**（`scripts/probe-cli-send-latency.ts`：运行中的对话，每条目标命令加 250 毫秒模拟 SSH，3 轮中位数；Claude Code 一侧是演示用的模拟程序，驱动代码与真实的相同）：

| | 发送返回 | 发送的目标命令 | 读到提问 | 停止返回 | 停止的目标命令 | 读到已停 |
|---|---|---|---|---|---|---|
| Claude Code（模拟） | 1956 ms | 7 | 2511 ms | 969 ms | 4 | 1519 ms |
| Antigravity CLI | 1550 ms | 6 | 1860 ms | 775 ms | 3 | 1079 ms |
| Codex CLI | 1386 ms | 5 | 1661 ms | 787 ms | 3 | 1057 ms |

带两张图片的发送是 2.0 秒（`codex-composer-backend` 的慢链路一项：每张图一条受守卫的粘贴，下一步沿用它带回的画面）。

## Codex 0.177.4 的历史实测（2026-12-13）

- ChatGPT 登录下 `codex debug models` 只给内置目录，不再带账号从服务端取到的模型（0.177.3 会带）。「只用阻塞式提问」的目录副本因此改为优先取 Codex 自己缓存的账号目录 `$CODEX_HOME/models_cache.json`（Codex 能直接把它当 `model_catalog_json` 读），没有缓存（全新安装后第一次）才用 `debug models`；否则副本里没有账号的模型，状态栏只显示 slug，`/model` 报「Model '…' is unavailable」（`blocking-questions.ts`）。
- npm 发新版时平台包（`@openai/codex-linux-x64` 等）会晚于主包出现：CI 的安装步骤装到能运行为止（ci.yml `codex_install`）。
- Codex 的 TUI 可能以空的模型列表启动（ChatGPT 登录，GitHub 的 Linux runner 上每次都这样；本机与 macOS 没出现）：状态栏只显示模型 slug，`/model <slug> --reasoning=…` 被拒（「Model '…' is unavailable」），而打开 `/model` 选择器时它会拉取列表、列出全部模型。Lectern 切换模型或强度遇到这种拒绝时，先打开再关闭一次选择器（约 1.3 秒），然后重试（`CodexBackend.fetchModelList`）。0.177.3 与 0.177.4 都如此。
- 非阻塞问题视图（`tui/src/bottom_pane/async_questions/`，当时的隔离环境实测）：问题按提问顺序累积（同一轮的多次调用排在一起），回合结束或发出任何别的消息（排队也算）就全部丢掉；收起时的 `? N questions` 在 30 秒倒计时的最后 20 秒带 ` · Ns`，倒计时完什么也不发生；展开时替换输入框、状态栏和提示行（忙碌行与待发送区还在上面）；答案在下一次工具调用后作为插话进入本轮（`Messages to be submitted after next tool call` 里显示「↳ > 题目 / 空行 / 答案」），Codex 历史里显示「↪ Re: 题目 / 答案」。
- 其余行为与 0.177.3 相同（本机单测、e2e 全部通过）。

## Codex 行为（0.177.3 实测）

依据：沙箱里的真实 codex 0.177.3 加回环假服务（脚本在 `scripts/codex-matrix/`）、Codex 源码（tag rust-v0.177.3），以及真实会话的结构统计（只有类型、字段名、计数、长度，不读正文）。

### 安装、版本与后台服务

- 安装：`npm i -g @openai/codex`（npm 的 `codex.js` 用 `process.execve` 换成原生二进制，pane 的前台命令是 `codex`，旧 Node 下是 `node`）；版本 `codex --version`；关启动时的更新检查要在 `config.toml` 写 `check_for_update_on_startup = false`，没有对应的环境变量。
- 默认共享后台服务：第一个 TUI 拉起 `codex app-server --listen unix:// --managed-daemon`，控制 socket 在 `$CODEX_HOME/app-server-control/`（指向全机共享的 `/tmp/codex-daemon-<uid>/`），TUI 退出后它继续运行，后台终端结束时还会往记录追加。`--no-daemon`、`-c`、`--profile` 让这次启动改用内嵌服务；Lectern 一律加 `--no-daemon`。
- 退出：空框空闲时单按一次 Ctrl+C 立即退出（双击确认被关掉）；`/quit` 退出并打印 `Session ID: <uuid>`。

### 登录与额度

- 方式：ChatGPT 账号（`codex login`）、API key、自定义模型提供方（`config.toml` 的 `model_providers`）。凭据在 `$CODEX_HOME/auth.json`；刷新会轮换 refresh token，复制到别的 CODEX_HOME 会让原文件里的旧 token 作废，所以 Lectern 和测试都不复制它。
- 额度只在 ChatGPT 登录时有：每次模型响应的 `x-codex-*` 响应头写进记录的 `token_count.rate_limits`，TUI 另每 60 秒查一次；分 5 小时和每周两个窗口（有的账号只有每周）。状态栏 `five-hour-limit`、`weekly-limit` 写剩余的百分比（`5h 75% left`、`weekly 60% left`）。API key 和自定义提供方下没有额度，`/status` 写 `not available for this account`。

### 会话记录与索引

- 位置：`$CODEX_HOME/sessions/<年>/<月>/<日>/rollout-<本地时间>-<线程 id>[_<rollout id>].jsonl[.zst]`，归档的在 `archived_sessions/`；文件在第一条消息时才写出，名字里的时间是线程创建时刻。线程 id 是 UUIDv7。
- 每行 `{timestamp, ordinal, type, payload}`；首行 `session_meta`（cwd、来源、`history_base`、`forked_from_id`、子代理的 `parent_thread_id` 等）。同一条消息有 `response_item`（给模型的）和 `item_completed`（给界面的）两份。
- 截断：命令输出落盘上限 64 KiB（中间换成 `... command output truncated for persistence ...`），MCP 参数超 256 KiB 置空；完整内容别处没有，Lectern 显示说明文字。图片以 base64 data URL 内嵌，一行可达数 MB。
- 回退：不改原文件，新建 `_<rollout>` 文件，首行 `history_base{thread_id: 被引用文件的 rollout id, end_ordinal_exclusive, end_byte_offset}`；被回退的分支在旧文件里没有任何标记，只是不再被引用。回退到第一条之前是空的新段。
- 分叉：新线程、新文件，`forked_from_id` 加 `history_base` 指向源线程当前文件的前缀，不复制历史。续接写回当前文件，`.zst` 先解压回 `.jsonl`。`/clear`、`/new` 是全新的线程。
- 压缩：手动 `/compact` 单独成一轮（无提问），自动压缩在触发它的那一轮里；`compacted` 行加 `item_completed ContextCompaction`。OpenAI 账号是远程压缩，摘要是密文，只有自定义提供方的本地压缩有摘要文字。
- 标题：`state_5.sqlite` 的 `threads.name`（显式改名或第一条消息后模型生成的标题）和追加式的 `session_index.jsonl`（同 id 取最后一条）；rollout 里没有标题。`codex resume` 的列表读 `threads`（未归档、非附属线程、预览非空）。
- 7 天没改动的 rollout 会被压成 `.jsonl.zst`，数据库里的路径仍写 `.jsonl`。

### 屏幕与按键

- 默认在备用屏里自己绘制整段对话，`capture-pane` 只看得到当前一屏，往上的内容只在 Codex 进程里；所以显示一律读记录，屏幕只用来判状态、做预览和对话框。
- 布局自上而下：对话（提问 `› `、回复 `• `、`Worked for Ns • 时间` 分隔）、忙碌行 `• <标题> (<计时> • esc to interrupt)`（流式输出文字时隐藏，只剩提示行里的 `esc to interrupt`）、排队区、输入框上方紧贴横线的一行（右对齐的额度提醒，或滚动后居中的 `↓ Back to bottom · esc`，平时空着）、整宽横线、输入框（`›`，占位灰字 `Ask Codex to do anything`）、横线、状态栏、提示行（`? for shortcuts` 等）。
- 额度提醒（`chatwidget/usage_notice.rs`、`app/composer_hints.rs`）：某个额度窗口的用量到了阈值（一般 75%，Plus、Team 的 5 小时窗口 50%），Codex 就在输入框上方紧贴横线的那一行右对齐画 `⚠ 5h limit: 9% left · resets at 7:37 PM · /status`，直到重置；没有配置能关（`notice.hide_rate_limit_model_nudge` 管的是另一个「换便宜模型」的提示）。用量 ≥95% 写 `only 4% left`，100% 写 `<1%`，≥90% 加粗；重置不在今天时带 ` on 17 Dec`，24 小时制（如 C.UTF-8）写 `19:37`；自定义提供方的额度没有 ` · /status`；放不下半行时依次去掉重置时间、`/status`，最短是 `⚠ weekly 4% left`，再放不下就不画（不折行、不截断）；标签有 5h、daily、weekly、monthly、annual，其他长度的窗口写 usage / secondary usage。它出现时忙碌行上移一行、与它隔一个空行，排队区则紧贴在它上面。另有一次性的历史警告 `⚠ Heads up, you have less than 25% of your 5h limit left.` 写在对话里。Lectern 把这一行当作输入框上方的状态行（`screen.ts` 的 `usageNotice`）：不进回复预览、`/ps` 的读取和对话行，不挡忙碌行、排队区、后台终端的识别；额度照旧读状态栏。撤回排队的 Alt+↑ 守卫排队区到输入框的几行，两端都把这一行换成空行再比，提醒随额度变化不会误拒（`codexSpanGuard`）。
- 小贴士（`app/turn_tips.rs`，`tui.show_tooltips` 管）：回复运行 30 秒后在忙碌行下画 `  └ Tip: …`（有额度提醒时不画），部分回复结束后画在 `Worked for` 行上方；Lectern 启动时关掉，读屏仍认得（不算忙碌行的说明行、不算回复正文），以防用户在终端里接管或旧会话。
- 输入框：Ctrl+J 换行；括号粘贴保留换行和空行；30 行的草稿只显示末尾，没有「还有 N 行」提示；超过 1000 字的粘贴折成 `[Pasted Content N chars]`；单独粘贴的图片路径附成 `[Image #N]`（会话就绪前的临时输入框里不附，按文字放着）。`@` 打开文件与插件的提及列表，`$` 打开技能列表，Enter 选中列表项而不提交。
- 回复中：Enter = 插话（输出文字时立即取消这次请求、带着插话重发，工具执行中则等这次工具调用结束）；Tab = 排到这一轮之后；Alt+↑ 取回最后一条排队（覆盖草稿）。Esc 中断这一轮，排队和草稿合并放回输入框。
- 空闲：Esc 第一下只提示 `esc again to edit previous message`，第二下进入回退浏览；Ctrl+C 框里有字时清空，框空时立即退出。开头键入或粘贴 `!` 进 shell 模式（Enter 在本机直接执行，不经模型）；未知的 `/名字` 被拒绝并留在输入框，不会换成相近的命令；`/tmp/x …` 这种带第二个 `/` 的当普通提问。
- 对话框（审批、问答、信任、hooks 审核）替换输入框、状态栏和提示行；审批的 Esc 是「No, and tell Codex what to do differently」，会结束这一轮。

### 模型、推理强度与上下文

- 模型列表：编进程序的目录（`codex debug models --bundled`）加远程目录，远程结果缓存在 `$CODEX_HOME/models_cache.json`（5 分钟有效，与版本和凭据身份绑定）；Lectern 只读这个文件，不联网。自定义提供方可用 `model_catalog_json` 给目录。
- 强度：`none, minimal, low, medium, high, xhigh, max, ultra, persistent`，各模型支持的不同；`persistent` 只有少数模型有（长时间运行的任务，发给 API 时是 `disabled` 加持久模式指令和回合时间预算）。
- 切换：`/model` 面板里 Enter 改本会话并写回 `config.toml`（新会话默认跟着变），`s` 只改本会话；`/model <slug> --reasoning=<档>` 只改本会话，历史区回显 `• Model changed to … for this session only`，不支持的档位回 `■ Reasoning level '…' is unavailable for …`。Lectern 用后者，所以不需要重读机器的模型列表。
- 上下文：报告的窗口 = 目录窗口 × 95%；当前用量 = 最近一次 `last_token_usage.total_tokens`（不是累计）；自动压缩阈值 = min(`model_auto_compact_token_limit` 或目录值, 窗口 × 90%)。
- 权限：`approval-mode`（Ask for approval、Approve for me……）和 `permissions`（Read Only、Workspace、Full Access）在状态栏；Shift+Tab 进出计划模式；完全放行（`--dangerously-bypass-approvals-and-sandbox`，别名 `--yolo`）启动不弹确认，状态栏显示 `Full Access`。
- 完全放行（0.177.4 沙箱实测，新建与续接一样）：Codex 自己没有确认框；还没信任的文件夹照常先问「Trust this folder?」（`tui/src/onboarding/directory_trust.rs` 不看这个参数），信任后 `Full Access`；`CODEX_HOME/managed_config.toml` 里的 `sandbox_mode` 挡不住命令行参数；只有目标机 `/etc/codex/requirements.toml` 的 `allowed_sandbox_modes` 不含 `danger-full-access` 时，Codex 以 `Ask for approval · Read Only` 启动、页脚出现「⚠ N warnings · f2 to view」，不报错也不退出（私有挂载命名空间里实测，样本 `tests/fixtures/codex/screens/mode-requirements.*`）。Lectern 启动时等状态栏给出模式，不是 `Full Access` 就返回 `bypassUnavailable`，界面提示改用了哪个模式。

### 回复与技能

- 回复：`AgentMessage.phase` 区分 commentary（过程）和 final_answer（回答）；基础指令要求写给终端排版的纯文本 Markdown（粗体小标题、`-` 列表、反引号包路径，文件引用写成 `src/app.ts:42`），不写 HTML；它的终端把 HTML 当文字显示。
- 用时：`task_complete.duration_ms` 从这一轮开始计到结束，含等待用户确认、回答的时间；被中断的轮写 `turn_aborted`。
- 技能：用 `$名字` 提及（不是 `/名字`），Codex 从提问文字里认出并把 `SKILL.md` 作为注入的用户消息交给模型；`codex debug prompt-input` 不发请求就能打印模型能看到的技能表。图片生成、联网搜索在 ChatGPT 账号下由服务端执行。

### 命令与子代理

- 命令运行中不落盘（ExecCommandBegin、输出增量都不进 rollout），结束时写 CommandExecution；超过 `yield_time_ms` 的转后台终端，会话 id 只在 exec_command 的结果里，代码模式的脚本不打印就看不到。之后每次请求前 Codex 在状态变化时写一条开发者消息 `<command_sessions>running 57167 | exited; poll to collect 44278</command_sessions>`（world state `command_sessions`，默认开），所以同一轮里转后台后紧接着就有它；会话 id 是随机数，一轮里同时有两个未命名的就对不上。
- 前台命令运行中，屏幕只有 `▸ Running <命令>`（代码模式和经典工具都一样，没有输出也没有行数），`/ps` 也列它但只有最后 3 行，rollout 里没有任何输出；只有展开终端自己的记录视图才看得到，那要往运行中的 TUI 发键，所以 Lectern 的前台命令卡不显示行数（沙箱实测，40 行输出、两种工具各采三屏）。
- 子代理被 interrupt_agent 停止、会话关闭（`--no-daemon` 退出）时被中断，子 rollout 都写 `turn_aborted` reason `interrupted`，区别只在父 rollout：前者有 SubAgentActivity `interrupted`（id 是 interrupt_agent 的 call_id）。子代理在父代理空闲时结束，SubAgentActivity `completed` 写在两轮之间，FINAL_ANSWER 在下一轮开头注入，只带路径（`/root/<名字>`）不带线程 id。
- Linux 上命令在 bubblewrap 沙箱里跑：每个可写根目录（工作目录、`/tmp`、`$TMPDIR`）下受保护的 `.git` 不存在时，Codex 先建一个空目录作挂载点，命令结束再删掉。但 Codex 停命令一律用 SIGKILL（`/quit` 时还在跑的后台终端、`/stop`、中断），挂载点来不及删，会留下空的 `/tmp/.git`。之后 `/tmp` 下的所有目录都被 git 认作在一个仓库里，Claude Code 会对它们弹信任框。这是 Codex 自己的行为（`linux-sandbox/src/bwrap.rs`、`utils/pty/src/process_group.rs`），用户自己的终端里也会遇到，Lectern 不替用户删这个目录。测试沙箱用 `[sandbox_workspace_write] exclude_slash_tmp = true` 避开它（`scripts/codex-matrix/sandbox.mjs`）。
