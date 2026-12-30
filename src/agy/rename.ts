import { randomUUID } from 'node:crypto';
import { checkedBufferLoad } from '../backend/paste-buffer';
import type { Transport } from '../backend/transport';
import { quoteShell as q } from '../backend/transport';
import type { Workspace } from '../shared/types';
import { agentWords, t } from '../shared/i18n';
import { parseAgyScreen } from './screen';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const squash = (text: string) => text.replace(/\s+/gu, '');

/** agy's receipt for /rename ("⎿  Conversation renamed to: <title>"), the rows joined. */
export function renameReceipts(screen: string, title: string): number {
  return screen.split('\n').filter(row => /Conversation renamed to: /.test(row) && squash(row.replace(/^.*?Conversation renamed to: /, '')) === squash(title)).length;
}

/**
 * Rename a saved agy conversation (agy has no rename outside its TUI): resume it in a private tmux
 * server of its own (never the user's), type `/rename <title>` into the empty box, and wait until
 * agy's index has the title. The target shell ends that server when Lectern stops watching
 * (a lost connection included), and Lectern ends it when done.
 */
export async function renameSavedConversation(transport: Transport, workspace: Workspace, options: {
  command: string; cwd: string; conversation: string; title: string; readTitle: () => Promise<string | undefined>;
}): Promise<void> {
  const { command, cwd, conversation, title, readTitle } = options;
  const directory = `/tmp/lectern-agy-rename-${randomUUID()}`;
  const socket = q(`${directory}/socket`);
  const tmux = `tmux -u -S ${socket}`;
  const close = `${tmux} kill-server 2>/dev/null || true`;
  const start = `set -eu
umask 077
mkdir ${q(directory)}
trap ${q(close + '; rm -f ' + socket + '; rmdir ' + q(directory))} EXIT
trap 'exit 1' HUP INT TERM
${tmux} -f /dev/null new-session -d -s rename -x 120 -y 40 -c ${q(cwd)} ${q(`exec ${q(command)} ${q(`--conversation=${conversation}`)}`)}
lectern_n=0
while [ "$lectern_n" -lt 120 ]; do
  lectern_n=$((lectern_n + 1))
  ${tmux} has-session -t rename 2>/dev/null || exit 0
  sleep 0.4
done
exit 1`;
  let ended = false, failure: unknown;
  const supervisor = transport.run(workspace, start, { tag: 'agy.rename.terminal', timeoutMs: 60_000 })
    .catch(error => { failure = error; }).finally(() => { ended = true; });
  const screen = async () => (await transport.run(workspace, `${tmux} capture-pane -p -J -t rename: 2>/dev/null || true`,
    { tag: 'agy.rename.observe', maxBytes: 64 * 1024 })).stdout.toString('utf8');
  try {
    let sent = false, receipts = 0;
    const deadline = Date.now() + 40_000;
    while (!ended && Date.now() < deadline) {
      const text = await screen(), parsed = parseAgyScreen(text);
      if (parsed.dialog?.kind === 'trust') throw new Error(t('backend.renameNeedsTrust', agentWords('agy')));
      if (!sent && parsed.composer?.empty && !parsed.busy && !parsed.dialog) {
        receipts = renameReceipts(text, title);
        const buffer = `lectern-agy-${randomUUID()}`, input = `/rename ${title}`;
        const load = checkedBufferLoad((...args) => tmux + ' ' + args.map(q).join(' '), buffer, Buffer.byteLength(input));
        await transport.run(workspace, `${load} && ${tmux} paste-buffer -p -d -b ${buffer} -t rename:`,
          { tag: 'agy.rename.paste', input });
        const want = squash(`/rename ${title}`);
        for (let attempt = 0; ; attempt++) {
          const box = parseAgyScreen(await screen()).composer;
          if (box && squash(box.text) === want) break;
          if (attempt >= 20) throw new Error(t('agy.notLanded'));
          await delay(100);
        }
        await transport.run(workspace, `${tmux} send-keys -t rename: Enter`, { tag: 'agy.rename.enter' });
        sent = true;
      }
      // agy's index has the title (it writes it a moment after its receipt; ending agy before then loses it). A
      // machine whose index cannot be read (no sqlite3 or Python) has only the receipt, and a pause for the write.
      if (sent) {
        const indexed = await readTitle();
        if (indexed === title) return;
        if (indexed === undefined && renameReceipts(text, title) > receipts) { await delay(1500); return; }
      }
      await delay(200);
    }
    if (failure) throw failure;
    throw new Error(t('backend.renameUnverified', agentWords('agy')));
  } finally {
    try { await transport.run(workspace, close, { tag: 'agy.rename.close', timeoutMs: 8_000 }); }
    finally { await supervisor; }
  }
}
