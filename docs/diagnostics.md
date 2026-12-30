# 本机诊断与问题复现

**桌面应用默认开启原文记录**，包括抓屏、解析器收到的会话片段、发送文本和合并后的消息。日志存放在 GUI 所在机器，无自动上传。Claude Code、Antigravity CLI 和 Codex CLI 共用诊断管线。打开的后台页签和预读中的会话也可能产生原文。请把日志和重放报告当作敏感数据，只分享经过人工核对和脱敏的最小样本。

[主进程](../src/main/index.ts)在启动时读取 `userData/diagnostics-settings.json`，再应用环境变量。独立使用[日志模块](../src/diagnostics/index.ts)的测试默认不开原文，不能据此判断桌面端的默认值。

## 使用方法

终端接管沿用同一套诊断设置。开启原文时，`capture.terminal.input` 会记录粘贴文本、逐键输入的字符或命名键。`backend.terminal_input.*` 记录会话、pane、buffer 装载和 tmux 命令结果。命令完成并不保证 CLI 已处理输入。关闭原文后，事件仍可能包含按键名称等元数据。

用 `watchId`、`sessionId` 和 `paneId` 串联 `controller.terminal_control.acquired`、`controller.terminal_control.revoked` 和撤销原因。[日志模块](../src/diagnostics/index.ts)会把 `token` 字段写成 `[REDACTED]`。凭证只对当前观察、会话、pane 和这一次接管有效。排队输入在出错后取消，不自动重试。已交给 SSH 的输入不能撤回，也不会被转投到新选中的 pane。

接管期间保留会话记录的更新，避免把菜单当作回复。交还后，Claude 继续抑制屏幕预览直到下一次普通聊天成功发送。Antigravity 和 Codex 在记录读完、进程和画面均确认空闲后也可提前恢复，见 `controller.manual_recovery.settled`。用 `controller.poll.apply` 的 `manualRecovery`、`terminalControlActive`、`observedStatus` 和 `observedStatusSource` 排查。登录和授权码应在目标机原生流程中处理。

正常启动应用，添加本机目录或 SSH 目录并打开会话。左下角「诊断日志」显示本次运行编号、实际目录、原文开关、滚动上限、丢弃计数与写入错误。

遇到重复、漏字、错误关联或卡住时：

1. 在「诊断日志」填写发生的现象，点击「标记问题时间点」。保存问题编号；这会把备注和时间写进同一时间线并刷新到磁盘。
2. 点击「打开日志目录」。尽早复制整个目录到单独位置，避免后续滚动覆盖；退出应用后复制可得到稳定的文件集合。
3. 从工程目录运行下面的重放命令。它只读取本地日志，不连接 SSH、不启动 CLI 或重新发送消息。

```bash
npm run diagnostics:replay -- /absolute/path/to/saved-diagnostics --output /absolute/path/to/replay.json

# 多次切换或多个会话时，缩小范围
npm run diagnostics:replay -- /absolute/path/to/saved-diagnostics --session SESSION_UUID --watch WATCH_ID
```

默认目录为 Electron 的 `userData/diagnostics`，以面板实际路径为准。开发时可用 `LECTERN_USER_DATA` 隔离配置、`LECTERN_LOG_DIR` 指定日志目录、`LECTERN_DIAGNOSTIC_CONTENT=0` 或 `1` 覆盖启动时的原文开关。并行测试应分别隔离。正常退出会刷新日志，是否结束 CLI 取决于退出选项。

原文开关立即生效并保存到本机偏好。关闭后不再新增 `capture.*` 原文，仍有状态、路径、错误、问题备注、长度和哈希等信息，不会删除已存在的原文日志。日志可能包含工作内容；常见 token、密码赋值和私钥文本会做启发式遮盖，但不保证识别所有秘密，尤其是跨片段的秘密。不要把原文诊断当作可公开分享的匿名报告。

## 记录内容

每行是一个独立 JSON 事件：`schemaVersion`、`runId`、`seq`、UTC `timestamp`、`level`、`event`、`context` 和 `data`。同一运行通过 `seq` 排序；多个运行共享目录时通过 `runId` 区分。

| 环节 | 主要证据 |
| --- | --- |
| IPC / Controller / Backend / transport | `traceId`、`rootOperationId`、`parentOperationId`、`operationId` 串联调用；耗时、退出码、stderr 摘要和错误堆栈 |
| 目录与会话发现 | 工作目录、实际配置目录、JSONL 与 pane 数量、UUID 绑定、失效和冲突原因 |
| 轮询 | `workspaceId`、`sessionId`、`watchId`、`pollId`、pane、游标、文件大小、重置、后续片段和前台进程状态 |
| 原文 | `capture.jsonl` 保存送入解析器的记录，`capture.screen` 保存预览用画面（优先带样式），`capture.viewport` 保存可用视口，`capture.input` 保存输入。合并消息副本受下文的大小限制 |
| 解析与合并 | 解码字节、半行缓冲、记录类型、跳过或重复原因、屏幕锚点、候选预览、权威正文接管及消息摘要 |
| 权限卡 | `controller.permission.card`：新卡片或卡片换了归属时记录 `cardId`、所属调用 `toolUseId`（会话记录还没有这次调用、只凭原屏出卡时为空）、`adopted`（会话记录跟上后原卡片认领调用）和原生的 `nativeWaitingFor` |
| 问答卡 | `controller.question.card`：同上，`cardId` 是问答卡的 `interactionId`；会话记录还没有这次 AskUserQuestion、只凭原屏和原生的「input needed」出卡时 `toolUseId` 为空 |
| 卡片被拒后重读 | `controller.card.reread`：问答卡或权限卡的点击恰在 Claude Code 往会话记录追加内容（只凭原屏出卡后写入的调用，或调用前后的请求、标题、模式等记录）时被版本守卫拒绝（未发送按键），重读一次后记录：`same` 为真表示重读仍是同一张卡（令牌不变，绑定到新位置，没有调用的卡认领了调用时 `toolUseId` 即该调用），同一个回答再发一次；为假时照旧报错 |
| SSH 会话名额 | `transport.session.queued`（排队超过 1 秒）、`transport.session.channel_yielded`、`transport.session.unconfirmed`、`transport.session.hold_released`、`transport.session.probe`、`transport.ssh.connection_setting`，见下文「SSH 会话名额」 |
| 展示与故障 | `controller.snapshot`、renderer 应用状态、渲染错误、未处理异常/拒绝、进程退出和 `incident.mark` |

字节片段一般以 base64 保存，可跨读取边界还原 UTF-8。Claude 的记录可能含内嵌图片，Antigravity 和 Codex 的记录在后端已转换为共用格式。`capture.jsonl` 不能当作原始文件的逐字节副本，物理游标也不能从转换后的字节数推算。屏幕未变时可引用前一份 `captureId`，非空记录增量即使重复也要保留。

`controller.snapshot` 中的 `messagesDigest` 和 `fullStateDigest` 仍覆盖完整的消息和对应状态。未变化的消息前缀沿用已有哈希计算结果。[摘要器](../src/diagnostics/json-array-digest.ts)按序列化后的字符串长度分块送入 SHA-256，目标为 64 Ki 个 UTF-16 代码单元。单条超过这个长度时单独处理，保持 JSON 分隔符与 UTF-8 字节数不变。消息变化时，摘要列表最多列出末尾 8 条，`messageSummaryOffset` 指向第一条的位置。

原文模式下，合并消息的 JSON 数组不超过 128 KiB 时保存 `capture.messages`。更大时从末尾取能装下的连续消息，最多 8 条，写为 `capture.messages.tail`，附 `messageOffset` 与总条数。最后一条也放不下时可见 `messagesCopyOmitted`。同一运行中可复用未变的 `messagesCaptureId`。这份副本方便人工阅读，重放依赖解析输入、画面和摘要，仍需保留完整的事件链。

Claude 的当前视口用于判定状态，带滚屏的画面可用于匹配回复。`screenApplied`、`viewportApplied` 表示实际采用的画面。仅查侧栏导航状态与建立会话读取器要分开判断，不能凭窗口是否可见推断有没有日志。

按 `runId`、`watchId` 和 `seq` 追踪 `controller.history.initial`、`controller.history.prepend`、`controller.history.rewind_pages` 和 `controller.poll.apply` 的引用，留意 `initialAlreadyApplied`。单独的 capture 可能来自随后被丢弃的读取。乐观输入、打断和失败另有事件。未被认领的乐观消息被后续确认淘汰时查 `display.pending.retired`。

## 文件上限与失败处理

- `events.000.jsonl` 是最新文件，`events.001.jsonl` 等是旧文件。默认每个最多 10 MiB、最多 10 个，总量约 100 MiB，启动时可用正整数 `LECTERN_LOG_MAX_FILES` 调整个数；达到上限会删除最早内容。
- 单次原文最多记录 2 MiB。截断、脱敏和实际保存字节数有明确字段，原字节的长度与 SHA-256 仍用于核对。
- 写盘队列最多 16 MiB，相邻记录可合并为约 128 KiB 的批次，单条较大时独立写出。超限会计数并记录 `diagnostics.queue_dropped`。写盘失败展示在面板中，不阻塞聊天输入和回复。当前运行写盘失败后需修正目录问题并重启应用恢复记录。
- 目录和日志文件在 POSIX 系统分别限制为 0700 / 0600。同一 GUI 配置只允许一个实例，避免多个进程同时轮转。
- 日志有界，因此「开启原文」不代表永久保存所有历史。强制结束进程也可能丢失尚未刷新的末尾事件。

## 重放结果的含义

[重放器](../scripts/replay-diagnostics.ts)在本机驱动当前版本的 `MessageDisplay`，按检查点比对消息摘要、展示状态及可核对的手动操作状态。各 watch 报告含 `validation`、`warnings`、`trace` 和最后的 `messages`，输出文件和标准输出都可能含对话原文。

**重放范围有限。** [Controller](../src/main/controller.ts) 在运行时通过 CLI 适配器生成 Antigravity 和 Codex 的临时预览，重放器统一调用 `ingestScreen`，没有重新执行这两套适配器。涉及临时画面、异步问答或 CLI 特有状态时，应另查对应的抓屏、适配器测试和原生记录。重放也不校验多窗口 IPC、滚动、文件预览或实际发键。

`complete: true` 仅说明当前检查所需的证据齐备，仍须查看 `validation.mismatched`。它不表示 CLI 已完成回复。watch 起点丢失、重叠的序号缺口、所需原文缺失、被遮盖或截断会使检查点无法验证。重放使用当前代码；升级合并算法后旧日志出现摘要不匹配，也可能正好说明修复改变了行为，需要查看首个分歧，而不是认定日志损坏。

| 退出码 | 含义 |
| --- | --- |
| 0 | 所选 watch 完整且匹配，或仅打印用法 |
| 1 | 参数或文件读写错误 |
| 2 | 可重建的消息 / 展示状态与原记录不匹配 |
| 3 | 证据不完整，或没有找到匹配的 watch |

遇到问题时，先用 `incident.mark` 时间和 session/watch 定位，再找首个不匹配的 snapshot。对照其前面的 poll.apply、引用的原屏/JSONL、解析决策和 renderer 状态，即可区分输入传输、读取游标、TUI 抽取、正文合并或界面更新的问题。

## 优先用离线样本验证

从仓库根目录运行以下命令可检查脱敏、轮转、分片、错误恢复和摘要校验，不需要真实账号。

```bash
node --import tsx --test tests/diagnostics.test.ts tests/diagnostic-replay.test.ts
npm run diagnostics:replay -- --help
```

`npm run bench:conversation` 对比关闭诊断、只记元数据和开启原文时的刷新耗时、快照体积和写盘量。加 `-- --retention` 测关闭对话后的快照缓存释放，`-- --turn-index` 单独测轮次导航的本地解析，`-- --btw` 测主对话刷新时关闭的旁问面板需要复制多少数据。`npm run test:ssh:harness` 用回环 SSH 和模拟模型服务验证实际 CLI。前置条件、隔离方式及读数含义见[性能与长稳验证](performance.md)。

## 可选的 Claude Code 真机测试

以下 `test:native*` 脚本独立于离线套件，可能操作登录态、确认测试目录、写文件或产生付费请求。仅在明确允许的隔离测试环境运行。它们覆盖特定版本和交互路径，执行前应核对脚本里的界面选择器与 CLI。下文 SSH 名额与诊断字段也可直接用于日常排障。

```bash
npm run build
npm run test:native
```

该测试不会由 `npm test` 隐式触发。它实际调用已安装的 `claude`，新建独立 GUI 配置与空工作目录，使用本机原有 Claude 登录，确认自己创建的测试目录后发送日常对话请求（默认晚饭建议，不使用工具或文件）。因此会产生真实模型用量。登录或其他非目录授权需要在原版 Claude 中处理，脚本不会自动登录或接受工具权限。

测试会检查 JSONL 正文、单一气泡、若观察到预览则 ID 保持不变、无日志丢弃或写盘失败。结束只清理自己创建并核对 UUID 的 tmux 会话；保留 `test-results/native-时间/` 内的报告、截图、工作目录和诊断日志。单条短回复可能在第一次轮询前就落盘，不能仅凭它证明所有慢流式场景；相应逐段、延迟落盘和断线场景由离线 E2E / 单元测试覆盖。

## SSH 会话名额

目标 sshd 每条连接最多同时开 `MaxSessions` 个会话（默认 10），超出时跳板报「open failed」。Lectern 按主机计数自己开着的会话：常驻命令通道、终端接管的常驻流和一次性会话（可取消的扫描、上传下载、通道全忙时的命令），一个会话从启动 ssh 客户端算到客户端退出。复用用户自己的 master 时（`mode: "shared"`）每台主机最多 4 个、其中通道最多 2 条；走 Lectern 自己的连接时（`mode: "exclusive"`，设置里关掉「复用已有的 SSH 连接」，或这台机器没有用户的 master）最多 8 个、通道最多 3 条。

Lectern 自己的 master 使用 OpenSSH 的 `ControlPersist`，最后一个 SSH 会话结束后才开始计时，默认 1 小时。可保留的套接字目录按应用资料目录区分，启动时用 `ssh -O check` 检查仍存活的 master。手动断开后，本次运行暂停该机器的后台请求，显式连接后恢复。

- `transport.session.queued`：一次排队超过 1 秒时在排到时记一条（超过 10 秒为 warn）。`host`、`port`、`mode`、`limit`、排队的用途 `use`（`command` / `terminal`）、结果 `outcome`（`place` 拿到名额，`channel` 改走变空闲的通道，`aborted` 被取消）、`waitedMs`，以及当时的占用 `channels`、`terminals`、`commands` 和仍在排队的 `waiting`。
- `transport.session.channel_yielded`：名额已满且有请求在排队，一条空闲通道被关掉把名额让出来（随后在有空余时重开）。
- `transport.session.unconfirmed`：超时或取消后，ssh 客户端在关闭输入 5 秒后仍未退出、只能杀掉，远端会话可能还在；这个名额再多占 `holdMs`（30 秒）才归还。正常情况下关闭输入后远端包装立即结束整个进程组，客户端随即退出，不会出现这一条。
- `transport.session.hold_released`：上一条的名额提前归还。`reason: "master-gone"`：承载那个会话的 master 已经不在了（`master: "gone"` 表示 `ssh -O check` 找不到，或为其 PID：那个进程退出了），sshd 按连接计 `MaxSessions`，连接断了会话也就没了；`reason: "answered"`：名额全被这样占着时放行的那一个请求成功了，主机又能应答，被杀客户端的会话在同一条连接上先关掉了。断网或网络卡住后都会出现，避免网络恢复后所有名额还被占 30 秒、什么都读不了。
- `transport.session.probe`：名额全被上一条占着（网络卡住，所有请求都超时被杀），放行一个排队的请求超出上限去试（同时只有一个；它也卡住被杀时才放下一个）。
- `controller.turn_index`（操作）与 `controller.turn_index.read`：为轮次导航扫描历史游标之前的记录（目标机命令标签 `session.turn_index`），`before` 是游标位置，`turns` 是找到的轮数。`controller.history.through_turn`（操作）：点击未加载的轮次后逐页读到它，`sizeMiB` 是这一页的大小，`known` 为 1 表示按索引里的字节位置一次读到。
- `controller.poll.revived`：同一台机器上的某个文件夹刚读成功，一个读取失败（`offline`）的对话立刻重读（`background` 表示它不在屏上；后台的读取器失败后不会自己再读）。
- `transport.ssh.connection_setting`：切换了「复用已有的 SSH 连接」（`reuseUserMasters`）；`transport.ssh.private_master_stopped` 是重新开启复用时，对已有用户 master 的主机，Lectern 自己的 master 收到 `-O stop`（不再接新会话，现有终端接管结束后退出）。`transport.ssh.connection`（debug）逐条记录走用户 master 还是私有 master，`transport.channel.opened` 带当时的 `mode`。
- `transport.ssh.persistence_unavailable`：固定套接字目录不可用，例如属主或权限校验失败。该实例改用临时私有目录，退出时关闭其中的 master。

## 模型与 effort 操作

按 `operationId` 对照 `transport.command.request` 和 `transport.command.exited`。普通 SSH 单次命令可见 `sshCommandBytes` 和 `stdinBytes`，私密输入路径会省略后者。常驻通道的命令另有 `channel: true`，不要将传输层所有操作都当成固定的 `exec sh -s`。

Claude 的模型目录与运行中会话的菜单是两条路径。[目录服务](../src/main/model-catalogs.ts)按机器和设置文件缓存，启动或连接后可预热。短时 CLI [探测](../src/backend/model-probe.ts)只发 `initialize`、`get_settings` 控制请求，不输入提示词，不保存会话。设置变化后目录可刷新，查失败事件 `settings.model_catalog.failed`。

[原生菜单操作](../src/backend/native-settings.ts)按会话与 pane 区分。`settings.get` 枚举菜单，`capture.settings.viewport` 和 `capture.settings.input` 记录画面与命令（需开启原文）。`settings.set`、`settings.apply` 和 `settings.verified` 可用于跟踪提交和回执。有效菜单可复用 5 分钟，进程更替、接管或设置变化可能提前失效。`controller.snapshot` 的 `settings` 下有初始化、加载、错误和已知选择。

检查 `executionMode`、`contextUsage` 及 `statusLine` 时按 CLI 区分。Claude 的记录按最后完成请求的输入、缓存读取与缓存写入 token 求和，输出另列。原生状态回调还可提供模型容量与已用百分比，自动压缩窗口可能小于模型窗口。不要用缺省零值替代未知数据。Antigravity 与 Codex 的状态栏、用量和模式来源见 [Antigravity](agy.md) 与 [Codex](codex.md)。这些字段应结合各自的解析器和 Controller 测试核实。

Claude 的 `controller.poll.apply.panePid` 记录设置缓存对应的进程生命周期；同 pane ID 的 PID 更换会重新初始化。`controller.snapshot.nativeInputReady` 表示当前 viewport 严格识别为空输入框，允许明确 API 错误页上的新消息；发送时仍再次核对 pane 与空输入框。`Once fixed, resend your message` 在取消菜单和仅本会话切换后可能保留，识别依赖实际错误与明确回执，不用任意占位文案替代证据。

向业务会话提交设置期间，普通聊天输入被锁定，原生终端仍更新。`controller.poll.apply.screenApplied=false` 和 `controller.screen.skipped` 的 `native-input-transaction` 原因表示菜单画面没有进入回复预览；JSONL 游标继续正常读取。事务跨越的延迟抓屏也会被排除，避免操作结束后把旧菜单当成新回复。离线重放保留这些决定以及设置操作期间的断线/错误状态。

`npm run test:native:settings` 会实际切换、发一条消息并恢复测试会话原选择。若目标服务菜单中有不可用别名，可设置 `LECTERN_TEST_MODEL_LABEL` 为刚从本机原生菜单观察到的标签以选择测试目标；脚本仍要求该标签存在于本次动态读取结果中，不提供预设列表。原服务拒绝请求与客户端解析失败均保存独立报告、原屏和问题编号。

## Claude Code 目录信任与日常多轮真机测试

`npm run test:native:trust` 先观察真实主目录提示并明确选择退出，再验证新建的空临时目录的拒绝、再次提示、显式信任与就绪；随后通过同一 Claude TUI 连续进行整理书桌、雨天安排、晚饭建议三轮日常对话。主目录不接受信任、不发送模型请求。可用 `LECTERN_TRUST_DIALOGUE_TURNS=0` 单独重测确认流程，不增加模型用量。

目录确认来自原版 Claude 的当前 viewport。`directory_trust.observed` 是只读观察；`directory_trust.navigate` / `submit` / `closed` 分别记录用户决定后的焦点导航、Enter 提交和关闭核验，`capture.directory_trust.viewport` 保留每一步原屏。日志包含精确 cwd、会话 UUID、pane、信任范围、用户决定和原生焦点；Claude Code 2.1.345 起，仓库里的目录按「是」会信任整个仓库，`observed` 另记 `reach`（`repository` 或 `home-repository`）和 `reachRoot`（仓库路径），终端窗口太矮、提示显示不全时记 `blocked: window-too-short`，此时只能选择退出。UI 期间的 `trust-start` / `trust-end` 仅改变输入锁，不生成聊天消息；明确取消会停止观察尚无 JSONL 的启动会话。

设置票据与信任票据均为单次使用。目录确认只因工作目录配置变更或真正的 invalidate 而失效；同目录新建其他会话不会让已提交的 No 无法核验。原生确认不确定时不自动重发；未知授权不套用目录信任按钮。

真实对话脚本共用 `scripts/native-dialogue.mjs`：原单轮测试使用晚饭建议，模型切换测试使用礼貌改约，多轮目录测试轮换其他日常场景。`LECTERN_TEST_SCENARIO` 可指定 helper 导出的场景。校验包括场景相关要点、无工具调用、完整 JSONL、无 API 错误、稳定气泡 ID 和原文日志；不再要求模型机械复述固定测试标记。此前保存的固定标记历史仍可通过原报告续接，不会改写旧 JSONL。

## Claude Code 真实 SSH 集成测试

`LECTERN_SSH_HOST=your-ssh-alias npm run test:native:ssh` 使用独立本地 Electron 配置与日志，通过系统 SSH 扫描并导入目标历史，读取原有会话并验证只读 SHA-256，再对一个无活跃绑定的旧 UUID 做无消息续接。较大历史须等 `connecting` 结束、JSONL 全部读完后比较；第一块 512 KiB 不能代表完整会话。

模型请求只在新建的远端 `/tmp/lectern-ssh-*` 测试目录中进行。脚本先验证目录 No/Yes，再从实时 `/model` 菜单选择 Haiku 和 Sonnet，从 `/effort` 读取可用选项。测试限制拒绝 Opus 和模糊的 Default；这不是生产代码的模型预设。三轮日常场景按报告中的 scenarioOffset 轮换，可用 `LECTERN_SSH_SCENARIO_OFFSET` 指定。每轮记录是否观察到非空预览；观察到的预览必须与最终 JSONL 同一 ID，快速直接落盘的回复据实记录。中间关闭自己的 pane，再从原 UUID 续接。最后额外保存测试专属原始 JSONL，以便独立核对实际模型和正文。

结束仅关闭核对过 UUID、名称及绑定的测试 pane。原有 tmux 窗口和用户 SSH ControlMaster 保留；没有安装远端依赖、启动远端服务或修改用户 shell/tmux 配置。`transport.ssh.connection` 记录复用用户连接还是客户端私有连接，`backend.runtime` 记录实际 Claude 可执行路径和版本。所有原屏、设置、信任、JSONL 游标及问题编号仍写入本机测试目录。

## Claude Code 真实 SSH 工具验证

`LECTERN_SSH_HOST=your-ssh-alias npm run test:native:ssh:tools` 让原版 Claude 在全新的 `/tmp/lectern-tools-*` 目录写 `stats.py` 和标准库 `unittest`，第二轮修改功能并重测。程序文件全部由模型工具创建/修改，测试器只建立空目录，读取原始记录与文件并独立验证结果。模型来自实时 `/model` 的 Sonnet 选项，不调用 SDK，也不安装远端依赖。

脚本验证实际 `Write`、`Read`、`Edit`、`Bash`，并记录是否观察到独立 `Glob/Grep`；若原生会话以 Bash 的 find/grep 进行搜索，不将其冒称为独立工具调用。一次明确安排的 Bash exit 3 用于核对错误输出，其后程序测试应正常完成。每条 `tool_use.id` 必须匹配 `tool_result.tool_use_id`，工具参数、结果、is_error 和展开后的 DOM 文本逐字核对；`data-tool-id/name/state` 是稳定检查标识。工具结果不能生成新的用户气泡，停止并原 UUID 续接后所有消息/工具字段必须一致。

若模型两轮已经完成、后续验证中断，可传入该测试报告：`npm run test:native:ssh:tools -- /绝对路径/test-results/native-ssh-tools-时间/report.json`。该模式只继承和验证已有两轮，不再发模型消息；报告明确保存 sourceReport 与 inheritedRequests。

旧版脚本曾遇到需要人工确认的 Auto mode 提示。此类观察只适用于当时的版本和配置。若出现未知授权，请核实会话 UUID、完整原屏和提示范围，不能把它套用到目录信任流程或盲发 Enter。
