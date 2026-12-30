# Antigravity CLI（agy）支持

Lectern 在本机或 SSH 目标机的 tmux 中运行 `agy`。当前仓库标注的测试版本为 **1.6.6**，以 [host-tools.ts](../src/shared/host-tools.ts) 为准。CI 安装当时的最新版，版本不同会报告警告。后面的 1.5.x 记录和性能数据按原实测版本保留。共用的窗口、缓存、输入与存储规则见[架构](architecture.md)。

## 设计

- **工作区和窗口**。顶部 [HarnessSwitch](../src/renderer/HarnessSwitch.tsx) 可选全部、Claude、Antigravity、Codex。全部模式合并展示，同一机器可有不同 CLI 的工作区。`Workspace.agent`、`ConnectionProfile.agent` 用 `'agy'` 标明归属，SSH 连接可共用。新对话可在草稿里更换 CLI。对照阅读使用独立窗口和跨窗页签。
- **发现会话**。手动添加的目录初始只查活动会话。「扫描所有对话」开启历史扫描。「发现会话」通过 [discovery.ts](../src/agy/discovery.ts) 读 `conversation_summaries.db` 最近 2,000 个顶层会话，按工作目录汇总并检查目录是否存在。活动对话还没有标题时可回退到首句预览。
- **后端分流**：`Backend` 的公开方法按文件夹的 CLI 查表（`Backend.cli`），agy 文件夹交给 `src/agy/backend.ts` 的 `AgyBackend`（实现 `src/backend/cli-backend.ts` 的 `CliBackend`）；它复用 Transport、tmux 辅助函数和 pane 绑定，只替换和 CLI 有关的部分。读屏结果放在 `ReadResult.cli`（`{ kind: 'agy', read }`），控制器经 `src/agy/adapter.ts` 的读屏适配器（`backend/cli-screen.ts` 的 `CliScreenAdapter`）使用它。
- **会话记录转换**：agy 的 `transcript.jsonl` 每一步在读取时转换成 Claude Code 形状的记录（`src/agy/transcript.ts`），控制器、`TranscriptStore`、`MessageDisplay` 及其上的分页、搜索、轮次导航照常工作。单个文件按字节定位。分叉会话还要把祖先的前缀和当前文件映射到同一条逻辑字节流，不能使用转换后 JSONL 的长度。
- **状态**。忙碌行、弹框和输入框是当前交互的主要依据。`agent_state` 可能滞后，模型、上下文、分组额度等取自[状态栏](../src/agy/status-line.ts)。Lectern 用进程级 `--settings` 注册回调，按启动标记读取 pane 选项。1.6.1 起子代理角色可能含整段提示词，较大回调会尝试裁掉无关字段。1.6.2 起转圈符后可只有一个空格，解析仍需兼容两个空格。
- **读屏**：agy 的输入框、忙碌行、流式回复、排队区、权限框各有专用解析（`src/agy/screen.ts`），控制器按会话的 CLI 选用。
- **新建和续接**。先用 Lectern 的会话 ID 标记 pane，等状态栏报告 `conversation_id` 后保存映射。续接用 `--conversation=<id>`。普通启动和完全放行由用户明确选择，后者传 `--dangerously-skip-permissions`，不能依赖 agy 再询问一次。
- **模型与推理强度**：`agy models` 每个推理强度一行（`gemini-4-neon-high<TAB>Gemini 4 Neon (High)`），Lectern 像 agy 自己的 /model 面板一样按模型合并成一行、强度另选（`src/agy/models.ts`）；名称后缀不是强度的（`Orchestrator (Neon)`）或只有一个变体的保持原样。新对话默认值取 `agy -p /model --output-format json`（不开回合、不耗额度）。登录账号（Google 账号、ADC）的新对话把所选模型和强度对应的那一行的名称（`Gemini 4 Neon (High)`）写进这次启动私有设置文件的 `model` 键（见下面 1.5.30 补充），只选强度时用默认模型、只选模型时用草稿显示的默认强度；网关模式仍用 `--model <id> --effort <强度>`。运行中切换用 `/model <id>`、`/effort <强度>` 一步命令，以状态栏为准确认；agy 拒绝时把它在命令下方的回答报出来。两种切换 agy 都存为新对话的默认值，Lectern 随后重读这台机器的列表。状态栏的模型名带强度后缀，`modelFamily` 是去掉后缀的名字，用来对上菜单行。模型列表按机器和 CLI 分开缓存。
- **执行过程折叠**：agy 的一轮在模型不再调用工具时结束，所以最后那个不带工具调用的回复步骤就是回答，此前（自上一个回答起）带工具调用的步骤连同结果、思考是执行过程（`transcript.ts` 给回复记录标 `agyStep`，`MessageDisplay.processesOf` 得出 `ChatMessage.processes`）。回答写入后，执行过程（含回答步骤的思考）收进一行概览「执行过程 · 用时 … · 调用 N 次工具」（`ProcessFold`；维护步骤清单的 update_steps 不算工具调用，只做了这件事的一段不折叠，同没有工具调用的回合），点开再看；运行中和回答流式输出时照常展开：流式输出时分不出是回答还是下一步的说明（见下面 1.5.28 补充）。/goal 的续接、唤醒 agy 的后台任务通知留在折叠之外，各自那段工作单独折叠；被中断、出错的回合没有回答，照常显示。复制、引用回复和轮次导航的回复开头都取回答（`shared/reply-process.ts`），「只搜索正文」把执行过程里的说明当正文，搜到时展开。步骤清单仍放在那一轮之后。
- **跨主机状态**。发送后的短暂忙碌标记、队列原文、回退和问卷按[工作区和窗格进程](../src/backend/pane-state.ts)隔离，每类最多保留 64 项。每个窗格记录最近 32 条由 Lectern 排队的文本。撤回时还须匹配队列和输入框，无法核对完整内容时保留在 CLI 输入框中，关闭会话时清除对应缓存。
- **发送**。通过[合并探测](../src/backend/input-frame.ts)在一次往返中查 pane、进程和输入框，按需逐张粘贴图片路径并核对附件数量恰好加一，每次粘贴前在目标端核对临时缓冲区、窗格绑定和输入框。SSH 正文粘贴等 30 毫秒并带回画面，慢重绘只补读。复核文本、附件和补全状态后，提交命令再次核对会话、进程和输入框。添加图片失败时仅清除可逐字核对的单行路径。撤销已附图片前要确认附件数相同、输入框空闲且整屏未变，以免 Esc 中断回复。不确定按键是否成功时提示核对终端。普通发送和排队用原生 Enter，插话用 `M-m`。屏上仍在等当前步骤结束时要保留队列状态。撤回时核对能否取回整组文本，不能把清空输入框、撤回队列和停止回合混为一谈。参见 [backend.ts](../src/agy/backend.ts)、[withdraw.ts](../src/agy/withdraw.ts) 和 [send-start.ts](../src/agy/send-start.ts)。
- **斜杠命令**。[/ 命令表](../src/shared/agy-commands.ts)把 `/model`、`/effort`、`/rewind`（`/undo`）、`/fork`（`/branch`）和 `/btw` 交给界面。旁问 `/btw` 等待粘贴回显，超时不发回车。取消恰好撞上回显时，仅在仍是本次单行原文且输入框复核一致时清除，保留折叠或已编辑的草稿。`/goal` 无参数时显示目标，带条件时发送，禁止把 `/goal clear` 作为清除操作。原生独占面板留给终端。未知名字必须先确认是目标机技能，以免 agy 执行相近命令。
- **分叉与回退**。`/fork` 后现有 pane 进入新会话，原会话按原权限模式、放行标志、模型、强度与设置重新续接。[lineage.ts](../src/agy/lineage.ts) 从分叉库的 `parent_references` 和复制的步骤时间确定每个祖先的截止位置。新会话尚未写 JSONL、祖先继续聊天、编号因回退复用时，都要保持共同前缀。回退到首条可能换会话。
- **目标与活动**。[transcript.ts](../src/agy/transcript.ts) 跟踪目标的设置、重试、暂停、完成和取消。回退要按分支重算，1.6.4 分叉会取消继承的活动目标。注意工具中断、截断长回复和仅加载尾页的情况。后台命令、子代理、一次性和周期定时任务可见于活动面板，任务唤醒后的各段正式回答要保留。
- **上下文与额度**。[阈值换算](../src/shared/compact-threshold.ts) 区分模型窗口和自动压缩阈值。1.5.30 起可从有效的 `used_percentage` 与输入量反推阈值，边界采样可用同一机器和模型的缓存值。用户可在会话设置指定 `AGY_CLI_AUTO_COMPACT_OVERRIDE`。侧栏可固定账号和额度分组，这不会改动登录。
- **账号切换**。[账号服务](../src/main/accounts-service.ts)与[目标端脚本](../src/backend/account-scripts.ts)识别旧凭据及 unified OAuth 文件与会话标记。切号前要处理受影响的进程。远程 Mac 不支持此操作，本机 Mac 会联动桌面版。凭据仅在目标机处理，测试须使用隔离的假账号。

## 测试

- [增量读取](../src/agy/read.ts)由主会话、子代理与 Codex 共用。首批数据从行中开始时，丢弃到下一个换行符。跨块的未完行只保留独立的字节片段，空轮询不复制，末尾到齐后按原始字节偏移解码。时间补全、回退和祖先段仍由各自适配器负责。
- `npm run test:ssh:harness -- --agent agy` 在回环 SSH、私有 tmux 和假模型服务上跑真实 agy。用 `--turns` 扩大轮数，`--lag-ms` 给每条传输命令增加等待。参见[性能与长稳验证](performance.md)。
- 单测用从真实 agy 采来的屏幕与记录样本（`tests/fixtures/agy/`），新版本按 `scripts/agy-matrix/capture-samples.mjs` 重采（沙箱、假网关，见 1.5.30 补充）。
- `scripts/agy-matrix/`：隔离 HOME + 本机假 Gemini 网关（`AGY_LLM_GATEWAY_URL`）+ 私有 tmux，跑真实 agy 的场景；网关模型的推理强度 agy 不让调，所以另有 ADC 登录（`agySandbox({ adc })`）：假服务账号的 `token_uri` 指向假网关，agy 发往 Vertex AI 的请求经 `HTTPS_PROXY` 到假网关，由它用沙箱自签 CA（`vertexCertificates`，`AGY_CA_CERT`）结束 TLS 并照常按计划回复，其余主机一律拒绝；这时 agy 给出和 Google 账号一样的带强度的模型列表、/effort 和 /model 面板（`tests/agy-backend-models.test.ts`、`scripts/agy-models-e2e.mjs`）。CI 用官方安装脚本装最新版并关自动更新（`AGY_CLI_DISABLE_AUTO_UPDATE=true`）。
- 用 `npm run test:all -- --list` 查看实际步骤。需要 agy 的用例在缺少 CLI 时可能跳过。桌面覆盖 `agy-ui-e2e`、`agy-models-e2e`、`agy-commands-e2e`、`agy-rewind-e2e`、`agy-unread-e2e`、`agy-schedule-e2e`、`agy-gateway-effort-e2e`、`agy-composer-e2e` 和 `agy-transcript-e2e`。
- 不启动 CLI 的回归入口包括 [分叉历史](../tests/agy-lineage.test.ts)、[目标](../tests/agy-goal.test.ts)、[状态栏](../tests/agy-status-line.test.ts)、[屏幕](../tests/agy-screen.test.ts)和[定时任务](../tests/agy-schedule.test.ts)。

## 早期接入记录（1.5.x）

下列细节来自当时的样本，保留用于理解索引延迟、回执核对和不同登录方式。现行行为先看上文和对应测试。

### 会话、设置与交互


- **子代理**：`invoke_subagent` 转成后台 Agent 调用（结果里的 `conversationId` 即子代理 id），「has gone idle」系统消息转成任务通知；列表来自会话索引里 `parent_conversation_id` 为本会话的行（`killed` 算停止）；子代理对话按旁支记录读（发给它的 `[Message]` 是提问）。索引稍晚才写入，所以会话记录里启动过的子代理也可直接读。
- **改名**：运行中在空框键入 `/rename 标题`；已保存的在私有 tmux（独立 socket）里临时续接再改，等索引里出现新标题才结束（看到回执就关会丢）；运行中的也等索引（实测 agy 1.5.28：回执后 0.1–0.7 秒写入索引，之后关 pane、`/exit`、续接都不会改掉），读不到索引才只看回执。
- **关闭与重启后的标题**：关闭后按发现结果返回该会话（标题取索引），不再返回占位的「新对话」；新对话的 Lectern id → agy 会话 id 存在 `conversation-settings.json` 的 `agyConversations`，重启后页签、侧栏和记录仍对得上（以前只在内存里，重启后页签指向不存在的会话）；页签名随发现结果保存，重启后目录读到之前先显示它。
- **分叉**：`/fork`（裸命令会弹出补全列表，不是对话框）；pane 跟到新会话（状态栏报告的新 id），原会话在新 pane 续接。
- **/goal**：设置记录 → 每条「Stop hook blocked termination … Original request: 条件」系统消息算一次未达成 → 回复里的 `<!-- GOAL_COMPLETE -->` 达成、`<!-- GOAL_CANCELLED -->` 取消（标记不显示）；Esc 只是暂停，下一条消息继续；agy 没有 `/goal clear`（会被当成新目标），目标胶囊里改为说明。
- **自定义配置文件**：`agy --settings <文件> changelog` 校验（未知键直接报错退出）；启动时与 Lectern 的状态栏设置合并成私有文件，agy 出框后删除；`model` 键用显示名。新建时按会话存下草稿的选择（没选也存为默认），agy 给出会话 id 后同一记录也存到该 id 下，续接时带上；`/clear`、`/fork` 后 pane 里的新会话继承进程启动时的文件，`/fork` 的原会话按自己的记录续接（`agy-settings-record`、`agy-backend-settings` 测试）。
- **未读**：发现时对索引里有变化的会话在目标机取 inode、大小，并用 awk 找上次看到之后最后一条已完成回复（无工具调用的 DONE PLANNER_RESPONSE）的结束位置。
- **问答 Write-in**：卡片里填写，按回车打开 agy 的「Your answer:」栏、键入、核对后提交。
- **斜杠命令**：agy 文件夹用 `src/shared/agy-commands.ts` 的规则（不是 Claude Code 的）；打开 agy 面板的命令留给终端。

### 网关和记录细节（1.5.27）

- **网关推理强度**：网关模式以目标机 `AGY_LLM_GATEWAY_URL` 非空判定（模型列表探测时查一次，启动时 pane 的 shell 也查并写 pane 选项 `@lectern_agy_gateway`）。`--effort` 只在启动时生效（中途 `/effort` 不生效、agy 也不报告启动档位，`-p /model` 仍写默认的「(Medium)」），续接加 `--effort` 可用；新对话与续接给 low / medium / high，运行中显示 Lectern 记下的启动档位（pane 选项 `@lectern_agy_model/effort/bypass`，按对话存在 `conversation-settings.json` 的 `agyLaunch` 段），换强度在空闲时确认后关 pane 再用 `--conversation` 续接（`AgyBackend.relaunch`）。
- **界面文字**：词条用 `{cli}`、`{assistant}` 占位（不传即 Claude Code / Claude），渲染端经 `AgentContext` / `useAgentWords()` 取名，e2e 用 `scripts/fixtures/agent-wording.mjs` 查对话区没有 Claude 字样。
- **斜杠命令与附件**：「/」列 agy 内置命令（Lectern 能发或自己处理的）加 `agy -p /skills --output-format json` 读到的技能（`AgyBackend.skillCatalog`，打开对话时预读、缓存一分钟）；agy 回车时把不认识的名字换成菜单里最接近的命令，所以其他名字须是这台机器的技能才发。agy 不读 @ 引用：单独粘贴的图片路径才会附加（「▸ 📎 N media attached」），Lectern 先逐个粘贴 @ 到的图片路径、核对数量再贴正文（`agy/attachments.ts`）；以 @ 引用结尾的正文补一个空格，否则回车会选中 agy 的 @ 列表。
- **轮次导航**：未加载部分来自 `agy/turn-index.ts` 的 awk，按步骤拓扑沿当前分支走到最近的 CHECKPOINT，只算真人提问，未被回答的 `/compact` 不算。
- **用时**：会话记录只有步骤开始时间（秒），结束时间取 `conversations/<id>.db` 的 steps.metadata（protobuf：1 创建、6 首个输出、7 完成、8 最后修改），与读会话记录同一条命令经 `agySqliteScript`（sqlite3 → Python → 无）查（`agy/step-times.ts`）；读不到就不显示。
- **已答问答卡**：结果 `A<n>: …`（多选以「, 」连接、自填在末尾、`User Skipped` 为跳过），未答就退出为 CANCELED「Step was canceled」；agy 没有备注。
- **后台命令**：`run_command` 超过 WaitMsBeforeAsync 仍在跑就转成后台任务，日志在 `brain/<id>/.system_generated/tasks/task-N.log`，结束时写 SYSTEM_MESSAGE；转成 `backgroundTaskId` 和任务通知，任务栏读日志。前台命令的输出不上屏，存在 db 的 `steps.step_payload`（字段 4），轮询时读出行数。
- **按键**：问答、权限、信任卡片每键一条目标命令（`agy/dialog-keys.ts`：核对 pane 与对话框行的 sha256 → 发键 → 等画面变化 → 回读），对话框关闭即收卡。
- 当时的测试包括`agy-gateway-effort-e2e`、`agy-composer-e2e`、`agy-transcript-e2e`、`agy-commands-e2e`，以及对应的 `tests/agy-*.test.ts`。

## agy 行为（1.5.26 实测）

- **会话记录**：`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`，一行一步（`step_index`、`type`、`status`、`content`，模型步另有 `thinking`、`tool_calls`、用量）。提问发出即写，模型回复整段结束才写，工具结果在工具结束后写。
- **回退**：agy 不改写文件，从回退点起重复使用步骤编号往后追加；回退到第一条时则新开一个会话。所以记录 id 取行的字节位置，父记录取此前最近一行、编号小 1 的那行（`AgyTopology`），只读尾部时用 awk 索引补齐前面各行。
- **压缩**：`/compact` 写一条输入和一条 `CHECKPOINT`（给模型的摘要）。
- **会话 id**：第一条消息发出后才有；传一个不存在的 `--conversation` id 会被忽略并新建。`/clear` 立刻换新 id。
- **会话索引**：`conversation_summaries.db`（SQLite，WAL），有标题、预览、步数、工作目录、状态。
- **状态栏 JSON**：`conversation_id`、`model`、`context_window`、`agent_state`（initializing、authenticating、idle、working、tool_use）、`tool_confirmation_pending`、`pending_input_count`；登录账号另有 `model.effort`、`quota`、`cycle_mode`、`plan_tier`、`email`（Lectern 不读邮箱）。`transcript_path` 少了 `-cli`，不可用。命令只是时不时运行，状态以屏幕为准。Enter 发出消息后约 30–60 ms（机器忙时更久）agy 才画出转圈行，其间的屏幕是空闲的输入框：Lectern 自己发出的普通消息在转圈行或对话框出现、读到回合结束或 3 秒之前都算回复中（`agy/send-start.ts`），这时点停止也照样按 Esc（agy 在回复开始后处理它）。
- **屏幕**：不用备用屏；提问行粗体蓝，回复不带样式；输入框上下各一条整宽横线，回合之间是半宽横线；忙碌行是盲文转圈字符加说明；排队行 `▸ 文本`，只有最后一条带 `(alt+m to send immediately)`（1.5.29；多行消息只显示首行加 `...`，长的截断）；在空输入框按 Alt+M 后各行都不带提示、下面多一行 `  ⎿  Sending to agent...`，agy 不停当前回复，等当前这一步结束把队列合成一条 USER_INPUT 送进去（Lectern 的「立即发送队列」，`AgyBackend.flushQueue`）；中断 `⎿  Interrupted · …`；登录账号的空框里有灰色的模式提示。
- **撤回排队（1.5.29）**：输入框首行按 ↑ 把排队消息一次全部取回框里（按顺序以换行连接，回复继续；Alt+M 后的 `Sending to agent...` 也能取回且不再送出），框里原有草稿被替换；没有排队时，空框按 ↑ 翻出历史（回复中就是正在跑的这条），非空框不变。回合结束的瞬间 agy 先取走队列、约 15 ms 后才擦掉排队行，所以 Lectern 先键入一个字母再按 ↑（同一条守卫命令）：字母还在就说明队列已经发出；之后从末尾按 Ctrl+U、Backspace 逐行清空（回复中按 Esc 会停掉回复）。取回时图片附件丢失；框超过约 20 行只显示末尾（`↑ N more lines`），所以撤回的原文用 Lectern 自己记下的排队消息（`AgyBackend.withdrawQueue`）。
- **对话框**：命令权限（4 个选项）、新建文件、修改文件（带差异）、提问（编号选项 + Write-in）、信任文件夹；页脚 `↑/↓ Navigate · …`。回退列表和 Switch Model 面板的页脚是 `Keyboard: ↑/↓ Navigate …`，长列表下方有 `[a-b of n items]`。
- **按键**：Ctrl+J 换行；括号粘贴保留多行、空行、制表符（长粘贴在框里折叠，发出全文）；Esc 中断回复；两下 Esc（间隔约 60–250 毫秒，0 或 300 毫秒都不算）清空有字的框，框空且有历史时打开回退列表；回退列表（1.5.29）把多行提问合成一行、长的用 `...` 截断；回退到第一条后，新会话 id 要等下一条消息发出才出现；超长单行粘贴折叠成 `[Pasted text #1 N chars]`；**Ctrl+C 两次退出 agy**（不用）；alt+m 立即发送排队消息。
- **/btw**：答案出现在输入框上方带竖线的块里，Tab 展开，Enter/Esc 收起，主回合不受影响。
- **完全放行**：`--dangerously-skip-permissions` 没有确认框；新建对话也可以带它启动（草稿的「启动方式」，pane 选项 `@lectern_agy_bypass`，`agy-backend-bypass-new`、`agy-ui-e2e`）。
- **子代理**：类型有 `self`、`research`、`image-generator`；状态栏 `subagents` 只有名称和状态，`role` 字段运行中常是别的文字，不可靠；被 `manage_subagents kill` 的子代理收不到消息，`send_message` 会报错。
- **/goal 与 /rename**：见上面「会话、设置与交互」；`/rename` 不写会话记录，`/goal 条件` 记成一条普通输入。
- **--settings**：只接受 settings.json 里的键（`model`、`trustedWorkspaces`、`statusLine` 等），未知键报错退出，从不写回 settings.json。
- **模型**：`agy models` 每行「id<TAB>名称」；推理强度体现在模型名里（如 Gemini 4 Neon (High)）。网关模型 `/effort` 不可调。
- **额度**：`agy usage --json` 与状态栏 `quota` 一致：Gemini 一组、Claude/GPT 一组，各有 5 小时与每周的剩余比例和重置时间。

## agy 行为（1.5.27 补充）

- **会话数据库** `conversations/<id>.db`（SQLite，WAL）：`steps` 表每步一行（当前分支；回退从该编号起改写，压缩不删），`metadata` 为 protobuf（时间戳见上），`step_payload` 字段 4 是前台命令已输出的内容（约每秒更新）。先写库再写会话记录行。
- **时间**：会话记录的 `created_at` 是步骤开始时间（秒），回复整段结束才写这一行，所以会话记录里没有回复的结束时间；工具步内容头有 `Created At / Completed At / Duration`。
- **截断**：会话记录里超过约 4 KB（UTF-8 字节）的字段只留开头和结尾各约 2 KB，中间写成 `\n<truncated N bytes>\n`（N 为省去的字节数），该行的 `truncated_fields` 列出被截的字段；回复正文、思考、工具结果、系统消息、压缩摘要都会被截，工具参数（JSON 文本）只留开头、后接 `\n<truncated N bytes>`。数据库 `steps.step_payload`（protobuf）存完整内容：回复在字段 20（1 正文、3 思考、7 每个工具调用：2 名称、3 参数 JSON）。Lectern（`agy/truncation.ts`）对带截断的行另发一条查询：用截断处前 256 字节（找不到再用 64 字节，压缩摘要的文字在数据库里跨字段）在该行定位，取回 N 字节，并核对其后的字节与截断处后面的文字一致、行的创建时间与 `created_at` 一致（回退会让编号指向别的步骤）；工具参数取整行重建。每次读取最多补 8 MiB（先补回复，再从新到旧补工具结果），本机命令以 `sh -c` 参数传入（Linux 单个参数上限 128 KiB），查询按约 24 KiB 拆成多条命令。补不回来时把标记换成一句说明，原样的 `<truncated …>` 会被 Markdown 当成 HTML 块，连带后面几行失去格式。命令输出过长时 agy 给模型的结果本身也省去中间（`<truncated X of Y bytes from the middle of the output>`，完整输出在 `steps/<idx>/output.txt`），补回的是模型看到的那份。
- **自动压缩**（`AGY_CLI_AUTO_COMPACT_OVERRIDE` 可调阈值）只写 CHECKPOINT，位于触发它的提问之后、回复之前，屏上不画分隔线。
- **排队**：回复中排队的多条消息合成一条 USER_INPUT（换行连接）；续接后下一条消息前多一条 SYSTEM_MESSAGE「[Notice] … stopped due to server restart」。
- **拒绝权限**：有时是 `GENERIC status ERROR`（"user denied permission"），有时是 CANCELED「Step was canceled」，两种都按中断处理。
- **后台任务**：输入框和下一条整宽横线之间列出运行中的后台任务（`● [时间] 命令 running`，超过 4 个为 `↓ N more`）；忙碌行下偶尔出现 `└ Tip: …`。
- **两下 Esc** 清不掉以「/」开头且弹出补全列表的框，Lectern 撤回自己键入的 `/model`、`/effort` 用 Ctrl+U 并读屏确认。
- **技能**：`-p /skills --output-format json` 含 name、path、builtin；`.agents/workflows` 与 `commands/` 不是斜杠命令。USER_INPUT 的 `media` 是 agy 存的图片副本。
- **步骤清单**：模型调 `update_steps` 时，转圈行变成「`N/M steps · …`」（另有 skipped、failed 计数），它和输入框之间画最多 7 行清单（`⎿  ● 步骤`，超出为 `⋮ N earlier` / `⋮ N more`），排队行在清单下方；权限框出现、按 Esc 中断或步骤全部完成时清单消失。Lectern 把转圈行、清单、Tip、排队、附件行一起当作输入框上方的状态行（`screen.ts` 的 `statusRows`）。
- **子代理行**：运行中的子代理列在输入框下方、单独一条整宽横线之下（`● Agent(类型: 名称) · 模型  Generating · 9s`），回复结束后可能再停留约 0.3 秒；与后台任务列表一样跳过（`boxRules`），否则读不到输入框、发送被拒。
- **调研窗口**：输入框换成两行 ` How's the CLI experience so far? Help us improve:` 与 ` [1] Good  [2] Fine  [3] Bad  [0] Skip`（`screens/survey.txt`）；抽样弹出，沙箱里连续几轮读文件出错的对话约 4–6 分钟后 2/20、8/40 个会弹。Lectern 自动按 0（每次弹出最多 2 次）；用 AgyBackend 驱动 40 个真实 agy 实测，8 次全部一次关掉、约 0.1 秒后输入框恢复，之后发送正常。
- **权限模式**：`cycle_mode` 为 `auto`、`plan`、`accept-edits`；默认模式不带这个键，但其他模式的部分样本也不带（登录账号认证中，以及认证后第一份 idle 样本：`idle/-` 之后才是 `idle/auto`，屏上一直是 Auto 提示），所以缺这个键时看空输入框的灰色提示（`Auto/Plan/Accept-edits mode: …`），框里什么也没有才算默认模式，读不到空框则沿用上次的模式；`--dangerously-skip-permissions` 不改变它，Lectern 按自己的启动参数显示完全放行（实测网关默认模式下：不带参数时执行命令、读工作区外文件都要确认，带参数时都不问）。
- **上下文计数**：`context_window.total_input_tokens` 是 agy 对当前上下文的计数（每轮增加，`used_percentage` = 它 ÷ 窗口），`current_usage` 是模型接口为最近一次请求报告的用量，两者可差几千；Lectern 悬停用前者。登录账号 Shift+Tab 顺序 auto → plan → 默认 → accept-edits，网关模式没有 auto。
- **额度分组**：`quota` 的 `gemini-5h`、`gemini-weekly`（Gemini 模型和所有 Orchestrator）与 `3p-5h`、`3p-weekly`（Claude、GPT），未用过的桶可能没有 `reset_time`；比例带小数，Lectern 底部栏取整、悬停给精确值。
- **Orchestrator**（订阅实测）：`agy models` 列出 `Orchestrator (Neon/Carbon/Argon)` 三个 id，/model 面板合成一行，下面是 Planner、Executor（各自模型和强度），保存在 settings.json 的 `"orchestrator": {"planner", "executor"}`；状态 JSON 只报「Orchestrator (Neon)」，没有 effort；`/model <任一变体 id>` 一步切换且不改保存的 Planner/Executor；Orchestrator 下 `/effort` 被拒。Lectern 合成一行「Orchestrator」，Planner/Executor 只读显示，细调留给终端 /model。

## agy 行为（1.5.28 补充）

- **流式回复看不出是否会调用工具**（`scripts/agy-matrix/probe-answer-start.mjs`）：步骤的说明和最终回答在屏上一样（缩进两格的纯文字，样式相同）；忙碌行显示思考的标题或「Generating…」「Working…」，两者一样；工具行在整个回复到齐、这一步写进会话记录的同时才出现，回答那一行也在最后一块显示的同时写入。Gemini 把函数调用放在文字之后，文字还在流时谁也不知道后面有没有调用。
- **出错的步骤不写会话记录**：模型请求最终失败时屏上显示错误和 Error ID，这一步的编号被占用但会话记录里没有这一行，下一条输入接着用后面的编号；父记录因此取此前最近存在的那一步（`AgyTopology`、轮次导航的 awk）。

## agy 行为（1.5.30 补充）

- **ADC 登录的模型列表**：先向 Gemini for Google Cloud 要模型目录（`businessaicode.googleapis.com` 的 `GET /v1beta:fetchDefaultConfig?vertexLocation=projects/<项目>/locations/global`）并等它回来；连接被拒或 404 时重试几次后 `agy models` 报 `timed out waiting for available models`，新对话的模型选择器一直不就绪。回 403 `SERVICE_DISABLED`（项目没有开这个 API）时改用默认的 ADC 模型目录（日志 `falling back to default ADC model catalog`），列出的模型与 1.5.29 相同。沙箱的假网关就这样回答，证书也签了这个主机名（`scripts/agy-matrix/`）。agy 还会对 Vertex AI 上的第三方模型发 `rawPredict` 探测是否可用。
- **权限模式**：网关模式和 ADC 登录的新会话都从默认模式开始，没有自动模式，Shift+Tab 依次是 默认 → accept-edits → plan → 默认（1.5.29 从 auto 开始：auto → plan → 默认 → accept-edits）；默认模式下状态栏没有 `cycle_mode`、空框没有灰字，Lectern 显示「手动」。`sandbox.mjs` 的 `askBeforeTools` 照样把 pane 切到默认模式。
- **上下文百分比**：状态栏的 `context_window.used_percentage` 改为相对自动压缩阈值（Gemini 4 Carbon 12,950 tokens 报 2.529296875，即 ÷ 512,000；网关的未知模型 12,943 报 5.0559，即 ÷ 256,000），1.5.29 相对模型窗口；`context_window_size` 仍是模型窗口。两个阈值与 Lectern 的阈值表（`shared/compact-threshold.ts`）一致。圆环本来就按 `total_input_tokens` ÷ 阈值算，悬停里的模型窗口占比改为 `total_input_tokens` ÷ `context_window_size`（`session-telemetry-display.test.ts`）。
- **没变的**：`agy models`、`-p /model`、`-p /skills`（技能名相同）、`--help` 的输出和网关请求（含 `thinkingConfig`）与 1.5.29 相同（沙箱逐项对比）；真实 agy 的单测和桌面测试在 1.5.30 下全部重跑通过。
- **重采样本**：`scripts/agy-matrix/capture-samples.mjs` 按原来的提示词和计划在沙箱里重放，重采了 `tests/fixtures/agy/screens/` 里 27 个画面（空框、草稿、流式、思考、排队与立即发送、停止、命令权限框、问答框、信任框、补全列表、后台任务、子代理、步骤清单等）和 `basic.transcript.jsonl`（取到问答框出现时为止）。读屏和转换的结果与旧样本一致，差别只在抓屏时刻（忙碌行的 Generating/Working、流到第几行）。会话记录的行、字段和顺序与 1.5.26 的样本相同，只多了下面的 `exit_code`。新版本发布后照此重采、对比再替换。
- **命令的退出码**：`run_command` 的结果行多了 `exit_code`（数字）。输出很长时结果先写「The tool's output was truncated due to being too long. You can find the full output in a file at …/steps/<n>/output.txt.」和「Here is a preview with the middle of the output truncated:」，`Command exited with code N.` 在这之后（1.5.27 的样本已是这样），Lectern 以前只看开头，长输出的失败命令被当成成功；现在先看 `exit_code`，没有时跳过这段说明再看（`commandFailed`，`exit-code.transcript.jsonl`）。
- **等待转后台**：`WaitMsBeforeAsync` 要 60000 的命令约 10 秒后就转到后台（结果写「Tool is running as a background task」），回复照常结束、命令留在输入框下的任务列表；更早的版本没有核对。
- **默认模式下改文件不询问**：工作区里的 `write_file`、`edit_file` 直接执行，命令仍弹权限框；忙碌行下的提示说要 request-review 模式才逐个确认文件改动。`permission-create`、`permission-edit` 两个样本仍是 1.5.26 的（画面解析不变）。
- **登录账号的启动参数**：`--model`、`--effort` 在启动时就要解析，这时 agy 还没读到账号的模型目录，日志一律记 `common.go:403] failed to apply model override: …`（只给强度：`failed to resolve effort: --effort is not supported for the current model`；带模型：`--effort is not supported for model "gemini-4-neon"`；只给模型：`model … is not recognized as a known model`），模型目录晚到、立刻发第一条消息时也一样（假网关 `catalogDelay`）。ADC 在发第一条消息时按别名再解析一次（`model alias "gemini-4-neon" resolved to "gemini-4-neon-low"`），所以照样生效。Google 账号（2026-12-14 本机真实账号实测，不发消息）：约 1.7 秒后读到账号的模型目录，再套用所选的（`Propagating selected model override to backend: label="Gemini 4 Neon (Low)"`），状态栏先报保存的默认、之后报所选；但新建对话时 Lectern 一启动完就发首条消息，早于这次套用（用户 12-10、12-14 的日志：首条输入比套用早 0.6–1.5 秒），首条消息按保存的默认跑。网关模式的模型在本地，`--effort` 照常生效。
- **启动时的 `model` 设置**：这次启动私有设置文件（`--settings`）里的 `model` 写成列表里那一行的完整名称（`Gemini 4 Neon (Low)`、`Orchestrator`）时，agy 不报错、从第一帧起状态栏就报这个模型，第一条请求即是该强度，运行中 `/effort`、`/model` 照常可用，也不存为新对话的默认（`-p /model` 不变）。别的写法都被当成默认模型：基础 id、不带强度的名称、带强度的 id（`gemini-4-carbon-low`）都解析成 `Gemini 4 Carbon (Medium)`，而状态栏在第一条消息前报的是设置里的原字符串。所以 Lectern 对登录账号总是给出一整行：只选强度用默认模型的那一行，只选模型用草稿上显示的默认强度（没有时 medium，再没有取最低）；启动后读一次状态栏，报的是别的模型才用 `/model <行 id>` 切换并核对，切换不成只记诊断、界面照状态栏显示（`AgyBackend.confirmVariant`，`agy-backend-models` 测试、`agy-models-e2e` 核对请求的 thinkingLevel 和日志里没有 `failed to apply model override`）。
- **自动更新**。当时安装的 agy 曾自动更新到 1.5.30。复现时记录实际二进制和版本，CI 使用 `AGY_CLI_DISABLE_AUTO_UPDATE=true`。

## macOS 目标机上的读取速度（2026-12-15 实测）

`tests/agy-read-modes.test.ts` 的第一个用例在 GitHub 的 macOS runner 上要 330–430 秒，Linux runner 上约 40 秒。`scripts/probe-agy-read-speed.ts` 分项计时（awk 与 Perl 在同一台 runner 上对比；macOS runner 之间快慢能差一倍）：

- **起进程**：macOS 空 shell 3–8 ms，每多一个外部命令 2–4.5 ms（Linux 1.6 ms、0.3 ms）；没有新内容的一次轮询 macOS 约 25–40 ms，Linux 约 11 ms。
- **macOS 的 awk 和 tail 逐字节读写**：系统自带的 awk（BWK awk 20200816）读输入只有 22–40 MB/s，24 MiB 文件只跑 `END { print NR }` 就要 0.65–1 s，脚本本身几乎不再加时间；BSD `tail -c +N` 也一样（24 MiB 约 1.06 s，2 MiB 约 120 ms）。同一台机器上 `head -c`、`grep`、`sed`、`dd`、Perl 读 24 MiB 都在 10–40 ms；Linux runner 的 gawk 跑完整的行索引约 0.2 s。
- **测试的时间大头**：92% 花在「从末尾读、再往上翻页」（1192 条命令）：每个样本插了一行比 `TAIL_BYTES` 还长的行（2 MiB），每条命令要让 awk、tail 过 2–4 MiB。agy 自己会截断超过约 4 KB 的字段，真实记录没有这么长的行，这部分是测试特有的开销。
- **真实使用也受影响**：首次读取要扫窗口之前的全部内容（行索引），窗口本身再过 tail 和回复结束时间的 awk，每次往上翻页又从头扫一遍。24 MiB 的对话在 macOS runner 上首读 1.6 s、翻一页 1.3–1.5 s（Linux runner 0.3–0.4 s）。
- **处理**：目标机是 macOS（`uname -s` 为 Darwin，`AgyLocation.os`）且装有 Perl 时改用 Perl：窗口前的行索引与状态一律用 Perl（`AGY_LINES_BEFORE_PERL`，自己读文件到起点所在的那一行为止；只有首次读取和翻页才有这一步，而 awk 那边还要读完起点所在的整行，不能只按起点估大小）；窗口和翻页的字节（`AGY_BYTES_PERL`，代替 `tail -c +N | head -c`）和回复结束时间的查询（`STEP_ENDS_PERL`）超过 256 KiB（`PERL_FROM`）才用 Perl，实时轮询的小增量仍用 tail 和 awk（Perl 启动约 10 ms，比它们读几十 KB 还慢）。没有 Perl 时照旧；Linux 目标机不变。Perl 的输出与 awk 逐字节相同（`tests/agy-scan-perl.test.ts`：全部样本、加长的行、专门构造的边界行、每个起点；`PERL5OPT=-CSDA`、`PERL_UNICODE` 下仍按字节计）。
- **效果**（同一台 macOS runner 上 awk 与 Perl 对比）：带 2 MiB 长行的文件首读 684 → 58 ms，翻一页 0.25 MiB 876 → 126 ms；24 MiB 的对话首读 1.85 → 0.44 s，翻页 1.5–1.7 → 0.3–0.4 s，与 Linux runner 相当；实时轮询不变（25–50 ms，主要是起进程）。这个用例的读取回放 325 → 73 s，测试本身在 macOS runner 上 53–68 秒（Linux runner 40–56 秒），剩下的主要是每条命令起十来个进程。
- **当时的剩余耗时**：轮次导航的 awk（`AGY_TURN_INDEX_AWK`，同样扫窗口前的全部内容）和发现会话时的未读扫描（`REPLY_AWK`）在 macOS 上仍是 awk；每次轮询仍要起十来个进程。
