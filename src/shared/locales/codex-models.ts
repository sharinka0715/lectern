/** src/codex/models.ts, settings.ts, observation.ts and their displays: Codex CLI's models, levels, quota and permission
 * modes. Shown text says Codex CLI or Codex. */
export const codexModels = {
  // Notes Lectern adds to a level's own words in the level menus (ModelChoice.effortNotes, effortDescription).
  persistentNote: ['长时间运行：一轮可能持续数小时，Codex 会等一段时间再检查，答复后仍继续跟进；其间发的消息排到这一轮结束，点「立即发送队列」插话可让它马上看到，点停止结束这一轮',
    'Long-running: a turn can last for hours; Codex waits and checks again, and keeps following up after it answers. A message sent meanwhile waits until the turn ends: "Send queue now" steers it in at once, and Stop ends the turn'],
  fasterUsageNote: ['更快消耗额度', 'Uses up quota faster'],
  // Permission modes (codexExecutionMode): Codex's presets and approval policies.
  modeAskForApproval: ['请求批准', 'Ask for approval'],
  modeApproveForMe: ['替我批准', 'Approve for me'],
  modeUntrusted: ['仅可信命令免问', 'Untrusted'],
  modeOnFailure: ['失败时询问', 'On failure'],
  modeGranular: ['细分审批', 'Granular'],
  modeNever: ['从不询问', 'Never ask'],
  modeFullAccess: ['完全访问', 'Full Access'],
  helpDefault: ['Codex 在工作区里读写文件、运行命令；联网或修改工作区以外的文件之前先请你批准（细分审批按配置的规则决定哪些要问）。',
    'Codex reads and edits the workspace and runs commands there, asking you before internet access or edits outside it (granular approvals ask by the rules configured).'],
  helpAuto: ['Codex 自行批准大多数操作，只有被判定为可能不安全的才请你确认。', 'Codex approves most actions itself and asks you only about those judged potentially unsafe.'],
  helpPlan: ['计划模式：Codex 先调研并写出方案、不改文件，你确认后才开始实施。', 'Plan mode: Codex researches and writes a plan without editing files, and starts only after you confirm it.'],
  helpFullAccess: ['完全访问：Codex 可以修改工作区以外的文件、联网，都不再请你批准。只适合可以随时恢复的环境。',
    'Full Access: Codex can edit files outside the workspace and use the internet without asking you. Only for environments you can restore.'],
  helpReadOnly: ['只读：Codex 只读取工作区里的文件，修改文件或联网之前都要先请你批准。', 'Read only: Codex only reads the workspace, asking you before any edit or internet access.'],
  helpNever: ['从不询问：命令在沙箱里运行，被拦下的直接把失败交给 Codex，不会请你批准。', 'Never ask: commands run in the sandbox, and one it stops fails back to Codex instead of asking you.'],
  helpOther: ['Lectern 不认识这组权限设置，按 Codex CLI 状态栏的原文显示。', "Lectern doesn't know these permission settings, so they are shown as Codex CLI's status line says them."],
  modeFromStatusLine: ['取自 Codex CLI 状态栏的审批方式和权限，以及提示行的计划模式。', "Taken from Codex CLI's status line (approvals, permissions) and its hint row (Plan mode)."],
  modeSwitchHint: ['在原生终端里按 Shift + Tab 进出计划模式；改权限用 /permissions。', 'In the native terminal, Shift + Tab goes in and out of Plan mode; /permissions changes the permissions.'],
  // Quota windows by length (Codex names them by window_minutes; its primary is not always the 5-hour one).
  quotaTitle: ['{span}订阅额度', '{span} subscription usage'],
  spanHours: ['{n} 小时', '{n}-hour'],
  spanDays: ['{n} 天', '{n}-day'],
  spanOther: ['其他窗口', 'Other window'],
  quotaPlan: ['套餐：{plan}', 'Plan: {plan}'],
};
