/** src/codex/dialogs.ts, questions.ts, question-keys.ts, dialog-keys.ts, plan-mode.ts: Codex CLI's dialogs, questions
 * and Plan mode as Lectern's cards show them. Shown text says Codex CLI or Codex. */
export const codexDialogs = {
  escEndsTurn: ['拒绝（或按 Esc 取消）会让 Codex 跳过这一步并结束本轮。选「No, and tell Codex what to do differently」可以写下接下来怎么做，Codex 结束本轮后 Lectern 把它作为下一条消息发出。',
    'Declining (or Esc to cancel) makes Codex skip this step and end the turn. With "No, and tell Codex what to do differently" you can write what to do instead; once Codex has ended the turn, Lectern sends it as the next message.'],
  guidanceNotSent: ['Codex 已经拒绝并结束本轮，但你写的说明没有发出：{reason}。你写的是：{text}', 'Codex declined and ended the turn, but what you wrote was not sent: {reason}. You wrote: {text}'],
  actionUnavailable: ['Codex CLI 的问答现在不能这样操作（先写完或结束备注），请重新查看。', "Codex CLI's question can't do that right now (finish or close the notes first); take another look."],
  planModeIdleOnly: ['只能在 Codex CLI 空闲、没有对话框时切换计划模式。', 'Plan mode can be switched only while Codex CLI is idle with no dialog open.'],
  planModeUnconfirmed: ['已在 Codex CLI 里按下 Shift+Tab，但没有看到计划模式切换，请查看终端。', 'Shift+Tab went to Codex CLI, but Plan mode was not seen switching; check the terminal.'],
  planModeOn: ['进入计划模式', 'Enter Plan mode'],
  planModeOff: ['退出计划模式', 'Leave Plan mode'],
  planModeHint: ['点击在计划模式与默认模式之间切换（在 Codex CLI 里按 Shift+Tab）；改权限用 /permissions。', 'Click to switch between Plan mode and the default mode (Shift+Tab in Codex CLI); /permissions changes the permissions.'],
  chooseGuidance: ['选择即提交；也可以先给选项写备注（铅笔按钮）。', 'Choosing submits; you can add notes to a choice first (the pencil button).'],
  cancelEndsTurn: ['取消并中断本轮', 'Cancel and interrupt the turn'],
  asyncTitle: ['Codex 的提问（不等待回答）', 'Questions from Codex (not waiting for an answer)'],
  asyncOptions: ['建议：{options}', 'Suggested: {options}'],
  asyncNote: ['Codex 没有停下来等待；在下一条消息里回答即可。', 'Codex did not stop to wait; answer in your next message.'],
  guidanceHint: ['拒绝这一步，并写下 {assistant} 接下来该怎么做', 'Decline this step and write what {assistant} should do instead'],
  guidanceLabel: ['接下来怎么做', 'What to do instead'],
  guidanceSubmit: ['拒绝并发送', 'Decline and send'],
  writeInInvalid: ['说明不能为空，最多 2000 个字符，且不能含控制字符。', 'The guidance must not be empty, may have up to 2,000 characters and no control characters.'],
};
