/** src/codex/transcript.ts: notes in Codex CLI conversations where its rollout leaves something out. Shown text says Codex CLI or Codex. */
export const codexTranscript = {
  // CommandExecution output (64 KiB) and MCP errors are cut in the middle when Codex writes its rollout; nothing else keeps them.
  truncated: ['〔Codex CLI 写入会话记录时省去了这里的一段输出，没有别处保存，Lectern 无法读回〕',
    "[Codex CLI left part of the output out here when it wrote the conversation, and keeps it nowhere else, so Lectern can't read it back]"],
  declined: ['命令被拒绝，没有运行。', 'The command was declined and did not run.'],
  patchFailed: ['修改没有应用。', "The change wasn't applied."],
  searched: ['已搜索，Codex 没有记录结果。', "Searched; Codex didn't record the results."],
  argumentsOmitted: ['参数太长，Codex CLI 没有写入会话记录。', "The arguments were too long for Codex CLI to write to the conversation."],
  viewedImage: ['已查看图片 {path}', 'Viewed the image {path}'],
  // A command still running when its call returned: Codex goes on with it as a background terminal.
  runningInBackground: ['命令转到后台继续运行。', 'The command went on running in the background.'],
  // A command a cell's script names that Codex has no record of running (the script did not get to it).
  commandNotRun: ['Codex CLI 没有这条命令运行的记录。', 'Codex CLI has no record of this command running.'],
  encryptedTask: ['〔子代理 {name} 的任务：任务内容已加密，Codex CLI 只保存了密文〕', "[Subagent {name}'s task: the task's content is encrypted; Codex CLI keeps only its ciphertext]"],
  encryptedMessage: ['〔代理之间的这条消息是加密的，Codex CLI 只保存了密文〕', "[This message between agents is encrypted; Codex CLI keeps only its ciphertext]"],
  legacy: ['这段对话由旧版 Codex CLI 保存（legacy 格式），Lectern 只能显示其中的提问、回复和工具调用，部分内容可能缺失。',
    'An older Codex CLI saved this conversation (legacy format): Lectern shows its prompts, replies and tool calls only, and some of it may be missing.'],
  rolledBack: ['Codex CLI 在这里撤回了之前的 {count} 轮（旧格式记录，撤回的内容仍显示在上方）。',
    'Codex CLI rolled back the {count} turns before this (legacy record: what it rolled back still shows above).'],
};
