import type { Namespace } from './types';

/** src/codex/attachments.ts: Codex CLI's input box as Lectern fills it (images). Shown text says Codex CLI or Codex. */
export const codexComposer = {
  imageNotAttached: ['Codex CLI 没有把 {name} 当作图片附上（文件读不到、不是图片，或当前模型不接收图片），消息没有发送。',
    "Codex CLI didn't attach {name} as an image (it can't read the file, it isn't an image, or the model takes no images), so the message wasn't sent."],
} as const satisfies Namespace;
