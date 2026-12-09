# Antigravity CLI（agy）支持

本分支（`agy`）让 Lectern 除 Claude Code 外也能驱动 Antigravity CLI。只兼容 agy 最新版，不做版本矩阵。实测依据见本文末尾的「agy 行为」。

## 设计

- **侧栏页签**：侧栏顶部「新建对话」上方的页签切换 Claude Code 和 Antigravity，两边各有自己的机器、文件夹和「发现会话」。文件夹的 `Workspace.agent` 为 `'agy'` 时属于 Antigravity，SSH 机器（`ConnectionProfile.agent`）同理；同一目录、同一台机器可以在两边各加一次，互不影响。添加文件夹、添加机器、从 `~/.ssh/config` 导入、发现会话都归当前页签，不再让用户选 CLI。连接本身（SSH master、登录状态）按主机共用。页签跟随当前分屏里对话所属的 CLI，分屏可以一边 Claude Code、一边 Antigravity。界面文字一律写 Antigravity CLI 或 Antigravity，不写 agy（`renderer/agents.ts`、`AgentTabs.tsx`）。
- **发现会话**：读目标机 agy 的会话索引（`conversation_summaries.db`，顶层对话最近 2000 个），按工作目录汇总条数和最近时间，并核对目录是否还在（`AgyBackend.scanHistory`）。
- **后端分流**：`Backend` 的公开方法遇到 agy 文件夹交给 `src/agy/backend.ts` 的 `AgyBackend`；它复用 Transport、tmux 辅助函数和 pane 绑定，只替换和 CLI 有关的部分。
- **会话记录转换**：agy 的 `transcript.jsonl` 每一步在读取时转换成 Claude Code 形状的记录（`src/agy/transcript.ts`），控制器、`TranscriptStore`、`MessageDisplay` 及其上的分页、搜索、轮次导航照常工作。游标仍是 agy 文件的字节位置。
- **状态**：以屏幕为准（转圈行 = 忙、对话框 = 等待、其余空闲），状态栏 JSON 的 `agent_state` 会滞后，只作补充；模型、上下文、额度取自状态栏。状态栏命令沿用 Lectern 的 pane 选项回调，经 `--settings` 只对 Lectern 启动的进程生效。
- **读屏**：agy 的输入框、忙碌行、流式回复、排队区、权限框各有专用解析（`src/agy/screen.ts`），控制器按会话的 CLI 选用。
- **新建对话**：agy 不接受预先指定的会话 id，启动后从状态栏回调读出 `conversation_id` 再绑定 pane。续接用 `--conversation=<id>`。
- **模型与推理强度**：`agy models` 每个推理强度一行（`gemini-4-neon-high<TAB>Gemini 4 Neon (High)`），Lectern 像 agy 自己的 /model 面板一样按模型合并成一行、强度另选（`src/agy/models.ts`）；名称后缀不是强度的（`Orchestrator (Neon)`）或只有一个变体的保持原样。新对话默认值取 `agy -p /model --output-format json`（不开回合、不耗额度），启动用 `--model <基础 id> --effort <强度>`。运行中切换用 `/model <id>`、`/effort <强度>` 一步命令，以状态栏为准确认；agy 拒绝时把它在命令下方的回答报出来。两种切换 agy 都存为新对话的默认值，Lectern 随后重读这台机器的列表。状态栏的模型名带强度后缀，`modelFamily` 是去掉后缀的名字，用来对上菜单行。模型列表按机器和 CLI 分开缓存。
- **发送**：一律经 tmux 粘贴缓冲区括号粘贴（多行、空行、制表符原样保留，不会被折叠吞掉），再按 Enter。清空输入框用两下 Esc（间隔约 0.1 秒，只在空闲且框里有字时），绝不发 Ctrl+C（两次即退出 agy）。

## 测试

- 单测用从真实 agy 采来的屏幕与记录样本（`tests/fixtures/agy/`）。
- `scripts/agy-matrix/`：隔离 HOME + 本机假 Gemini 网关（`AGY_LLM_GATEWAY_URL`）+ 私有 tmux，跑真实 agy 的场景；网关模型的推理强度 agy 不让调，所以另有 ADC 登录（`agySandbox({ adc })`）：假服务账号的 `token_uri` 指向假网关，agy 发往 Vertex AI 的请求经 `HTTPS_PROXY` 到假网关，由它用沙箱自签 CA（`vertexCertificates`，`AGY_CA_CERT`）结束 TLS 并照常按计划回复，其余主机一律拒绝；这时 agy 给出和 Google 账号一样的带强度的模型列表、/effort 和 /model 面板（`tests/agy-backend-models.test.ts`、`scripts/agy-models-e2e.mjs`）。CI 用官方安装脚本装最新版并关自动更新（`AGY_CLI_DISABLE_AUTO_UPDATE=true`）。
- 桌面端到端测试 `scripts/agy-ui-e2e.mjs` 用真实 agy；没装 agy 的机器上跳过。

## 进度

按阶段推进，每阶段带测试提交到本分支。

1. [x] 会话记录转换（`src/agy/transcript.ts`）与样本单测。
2. [x] 读屏解析（`src/agy/screen.ts`）：输入框、忙碌行、流式回复、排队区、权限框、信任框，样本单测。
3. [x] 状态栏回调（`src/agy/status-line.ts`）：启动参数、pane 选项读取、换算原生状态。
4. [x] `AgyBackend`：发现（会话索引 + 运行中的 pane）、新建、续接、读取、翻页、发送、停止、清框、关闭、权限按键。
5. [x] 文件夹选择 CLI（界面、存储、主机检查找 `agy`），控制器按 CLI 分流状态、预览、权限卡。
6. [x] 桌面端到端测试 `scripts/agy-ui-e2e.mjs`（真实 agy + 假网关）与后端集成测试 `tests/agy-backend.test.ts`；CI 用官方安装脚本装 agy 后照常跑（不需要模拟 agy）。
7. [x] 其余功能：完全放行续接、运行中切换模型（agy 的 Switch Model 面板）、压缩（命令 + 边界 + 摘要）、回退（/rewind；回退到第一条时 agy 新开会话，对话跟过去）、旁问（/btw）、问答框（选项卡片）、任务清单（update_steps）、权限模式徽标。
8. [x] 订阅模式（Google 账号登录）实测：`agy models` 列出全部模型（推理强度体现在模型名里）；状态栏 JSON 多出 `model.effort`、`quota`（各模型组的 5 小时 / 每周剩余比例）、`cycle_mode`、`plan_tier`；当前模型所属组的额度接到 Lectern 的额度显示；空输入框里的权限模式提示认作空框。
9. [x] 与 Claude Code 对齐的其余功能（`tests/agy-backend-features.test.ts`、`agy-subagents`、`agy-goal` 单测，e2e 的 write-in 到 settings file 各步）：
   - **子代理**：`invoke_subagent` 转成后台 Agent 调用（结果里的 `conversationId` 即子代理 id），「has gone idle」系统消息转成任务通知；列表来自会话索引里 `parent_conversation_id` 为本会话的行（`killed` 算停止）；子代理对话按旁支记录读（发给它的 `[Message]` 是提问）。索引稍晚才写入，所以会话记录里启动过的子代理也可直接读。
   - **改名**：运行中在空框键入 `/rename 标题`；已保存的在私有 tmux（独立 socket）里临时续接再改，等索引里出现新标题才结束（看到回执就关会丢）。
   - **分叉**：`/fork`（裸命令会弹出补全列表，不是对话框）；pane 跟到新会话（状态栏报告的新 id），原会话在新 pane 续接。
   - **/goal**：设置记录 → 每条「Stop hook blocked termination … Original request: 条件」系统消息算一次未达成 → 回复里的 `<!-- GOAL_COMPLETE -->` 达成、`<!-- GOAL_CANCELLED -->` 取消（标记不显示）；Esc 只是暂停，下一条消息继续；agy 没有 `/goal clear`（会被当成新目标），目标胶囊里改为说明。
   - **自定义配置文件**：`agy --settings <文件> changelog` 校验（未知键直接报错退出）；启动时与 Lectern 的状态栏设置合并成私有文件，agy 出框后删除；`model` 键用显示名。
   - **未读**：发现时对索引里有变化的会话在目标机取 inode、大小，并用 awk 找上次看到之后最后一条已完成回复（无工具调用的 DONE PLANNER_RESPONSE）的结束位置。
   - **问答 Write-in**：卡片里填写，按回车打开 agy 的「Your answer:」栏、键入、核对后提交。
   - **斜杠命令**：agy 文件夹用 `src/shared/agy-commands.ts` 的规则（不是 Claude Code 的）；打开 agy 面板的命令留给终端。

## agy 行为（1.5.26 实测）

- **会话记录**：`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`，一行一步（`step_index`、`type`、`status`、`content`，模型步另有 `thinking`、`tool_calls`、用量）。提问发出即写，模型回复整段结束才写，工具结果在工具结束后写。
- **回退**：agy 不改写文件，从回退点起重复使用步骤编号往后追加；回退到第一条时则新开一个会话。所以记录 id 取行的字节位置，父记录取此前最近一行、编号小 1 的那行（`AgyTopology`），只读尾部时用 awk 索引补齐前面各行。
- **压缩**：`/compact` 写一条输入和一条 `CHECKPOINT`（给模型的摘要）。
- **会话 id**：第一条消息发出后才有；传一个不存在的 `--conversation` id 会被忽略并新建。`/clear` 立刻换新 id。
- **会话索引**：`conversation_summaries.db`（SQLite，WAL），有标题、预览、步数、工作目录、状态。
- **状态栏 JSON**：`conversation_id`、`model`、`context_window`、`agent_state`（initializing、authenticating、idle、working、tool_use）、`tool_confirmation_pending`、`pending_input_count`；登录账号另有 `model.effort`、`quota`、`cycle_mode`、`plan_tier`、`email`（Lectern 不读邮箱）。`transcript_path` 少了 `-cli`，不可用。命令只是时不时运行，状态以屏幕为准。
- **屏幕**：不用备用屏；提问行粗体蓝，回复不带样式；输入框上下各一条整宽横线，回合之间是半宽横线；忙碌行是盲文转圈字符加说明；排队行 `▸ 文本 (alt+m to send immediately)`；中断 `⎿  Interrupted · …`；登录账号的空框里有灰色的模式提示。
- **对话框**：命令权限（4 个选项）、新建文件、修改文件（带差异）、提问（编号选项 + Write-in）、信任文件夹；页脚 `↑/↓ Navigate · …`。回退列表和 Switch Model 面板的页脚是 `Keyboard: ↑/↓ Navigate …`，长列表下方有 `[a-b of n items]`。
- **按键**：Ctrl+J 换行；括号粘贴保留多行、空行、制表符（长粘贴在框里折叠，发出全文）；Esc 中断回复；两下 Esc（间隔约 0.1 秒）清空有字的框，框空且有历史时打开回退列表；**Ctrl+C 两次退出 agy**（不用）；alt+m 立即发送排队消息。
- **/btw**：答案出现在输入框上方带竖线的块里，Tab 展开，Enter/Esc 收起，主回合不受影响。
- **完全放行**：`--dangerously-skip-permissions` 没有确认框。
- **子代理**：类型有 `self`、`research`、`image-generator`；状态栏 `subagents` 只有名称和状态，`role` 字段运行中常是别的文字，不可靠；被 `manage_subagents kill` 的子代理收不到消息，`send_message` 会报错。
- **/goal 与 /rename**：见上面第 9 项；`/rename` 不写会话记录，`/goal 条件` 记成一条普通输入。
- **--settings**：只接受 settings.json 里的键（`model`、`trustedWorkspaces`、`statusLine` 等），未知键报错退出，从不写回 settings.json。
- **模型**：`agy models` 每行「id<TAB>名称」；推理强度体现在模型名里（如 Gemini 4 Neon (High)）。网关模型 `/effort` 不可调。
- **额度**：`agy usage --json` 与状态栏 `quota` 一致：Gemini 一组、Claude/GPT 一组，各有 5 小时与每周的剩余比例和重置时间。
