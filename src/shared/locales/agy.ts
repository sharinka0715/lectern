/** src/agy: Antigravity CLI folders. */
export const agy = {
  indexUnavailable: ['这台机器上既没有 sqlite3 也没有 python3，读不到 agy 的会话列表；只列出运行中的对话和 Lectern 新建的对话。',
    "Neither sqlite3 nor python3 is on this machine, so agy's conversation list can't be read; only running conversations and ones Lectern started are listed."],
  noPane: ['这段 agy 对话没有在运行，请先续接。', "This agy conversation isn't running; resume it first."],
  notAgy: ['这个终端里运行的不是 agy，Lectern 不会往里发送按键。', "Something other than agy runs in this terminal; Lectern won't send keys to it."],
  draftInBox: ['agy 的输入框里已有文字，Lectern 没有发送。请在终端里清空它或稍后再试。', "agy's input box already holds text, so Lectern didn't send. Clear it in the terminal or try again."],
  notLanded: ['消息没有完整出现在 agy 的输入框里，Lectern 没有按回车。', "The message didn't fully appear in agy's input box, so Lectern didn't press Enter."],
  dialogChanged: ['agy 的对话框已经变化，请看最新的卡片。', "agy's dialog has changed; see the latest card."],
  unsupported: ['agy 对话暂不支持这个操作。', "This isn't supported for agy conversations yet."],
  commandInTerminal: ['{name} 会打开 agy 自己的面板，请在终端里使用。', '{name} opens a panel of agy\'s own; use it in the terminal.'],
  startFailed: ['agy 没能启动：{reason}', "agy didn't start: {reason}"],
} as const;
