# Antigravity CLI（agy）支持

本分支（`agy`）让 Lectern 除 Claude Code 外也能驱动 Antigravity CLI。只兼容 agy 最新版，不做版本矩阵。实测依据见本文末尾的「agy 行为」。

## 设计

- **按文件夹选 CLI**：`Workspace.agent` 为 `'agy'` 时这个文件夹的对话都由 agy 运行，缺省为 Claude Code。同一目录可以各加一次。
- **后端分流**：`Backend` 的公开方法遇到 agy 文件夹交给 `src/agy/backend.ts` 的 `AgyBackend`；它复用 Transport、tmux 辅助函数和 pane 绑定，只替换和 CLI 有关的部分。
- **会话记录转换**：agy 的 `transcript.jsonl` 每一步在读取时转换成 Claude Code 形状的记录（`src/agy/transcript.ts`），控制器、`TranscriptStore`、`MessageDisplay` 及其上的分页、搜索、轮次导航照常工作。游标仍是 agy 文件的字节位置。
- **状态**：状态以 agy 状态栏 JSON 为准（`agent_state`、`tool_confirmation_pending`、`pending_input_count`），换算成控制器已有的原生状态（idle / busy / waiting）。状态栏命令沿用 Lectern 的 pane 选项回调，经 `--settings` 只对 Lectern 启动的进程生效。
- **读屏**：agy 的输入框、忙碌行、流式回复、排队区、权限框各有专用解析（`src/agy/screen.ts`），控制器按会话的 CLI 选用。
- **新建对话**：agy 不接受预先指定的会话 id，启动后从状态栏回调读出 `conversation_id` 再绑定 pane。续接用 `--conversation=<id>`。
- **发送**：一律经 tmux 粘贴缓冲区括号粘贴（多行、空行、制表符原样保留，不会被折叠吞掉），再按 Enter。清空输入框用两下 Esc（间隔约 0.1 秒，只在空闲且框里有字时），绝不发 Ctrl+C（两次即退出 agy）。

## 测试

- 单测用从真实 agy 采来的屏幕与记录样本（`tests/fixtures/agy/`）。
- `scripts/agy-matrix/`：隔离 HOME + 本机假 Gemini 网关（`AGY_LLM_GATEWAY_URL`）+ 私有 tmux，跑真实 agy 的场景；CI 用官方安装脚本装最新版并关自动更新（`AGY_CLI_DISABLE_AUTO_UPDATE=true`）。
- 桌面端到端测试 `scripts/agy-ui-e2e.mjs` 用真实 agy；没装 agy 的机器上跳过。

## 进度

按阶段推进，每阶段带测试提交到本分支。

1. [x] 会话记录转换（`src/agy/transcript.ts`）与样本单测。
2. [x] 读屏解析（`src/agy/screen.ts`）：输入框、忙碌行、流式回复、排队区、权限框、信任框，样本单测。
3. [x] 状态栏回调（`src/agy/status-line.ts`）：启动参数、pane 选项读取、换算原生状态。
4. [x] `AgyBackend`：发现（会话索引 + 运行中的 pane）、新建、续接、读取、翻页、发送、停止、清框、关闭、权限按键。
5. [x] 文件夹选择 CLI（界面、存储、主机检查找 `agy`），控制器按 CLI 分流状态、预览、权限卡。
6. [x] 桌面端到端测试 `scripts/agy-ui-e2e.mjs`（真实 agy + 假网关）与后端集成测试 `tests/agy-backend.test.ts`；CI 用官方安装脚本装 agy 后照常跑（不需要模拟 agy）。
7. [x] 其余功能：完全放行续接、运行中切换模型（agy 的 Switch Model 面板）、压缩（命令 + 边界 + 摘要）、回退（/rewind；回退到第一条时 agy 新开会话，对话跟过去）、旁问（/btw）、问答框（选项卡片，手写答案留给终端）、任务清单（update_steps）、权限模式徽标；改名、分叉、自定义设置文件、/goal、子代理栏不适用，界面上不提供。
8. [x] 订阅模式（Google 账号登录）实测：`agy models` 列出全部模型（推理强度体现在模型名里）；状态栏 JSON 多出 `model.effort`、`quota`（各模型组的 5 小时 / 每周剩余比例）、`cycle_mode`、`plan_tier`；当前模型所属组的额度接到 Lectern 的额度显示；空输入框里的权限模式提示认作空框。
