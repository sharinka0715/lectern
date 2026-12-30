import type { Workspace } from '../shared/types';
import { t } from '../shared/i18n';
import { quoteShell as q, type Transport } from './transport';

/** Agy and Codex share the first seven tmux fields, including the session
 * option. Select just its pane for capture. The CLI's regular validator
 * checks the entire probe and must agree with the captured pane before use. */
export async function inputFrame<P extends { id: string }>(
  transport: Transport, workspace: Workspace, sessionId: string, tag: string,
  probe: string, capture: string, check: (rows: string) => P, expected?: { paneId: string; pid: number },
): Promise<{ pane: P; frame: string }> {
  // Never ask tmux to capture a stale expected id. Match it against the
  // session and process in this probe first, then validate again locally.
  const filter = expected ? `-v wanted=${q(expected.paneId)} -v pid=${q(String(expected.pid))}` : '';
  const target = `$(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' -v s=${q(sessionId.toLowerCase())} ${filter} '
    $1 ~ /^%[0-9]+$/ && tolower($7) == s {
      if ($6 == "0" && (!wanted || ($1 == wanted && $2 == pid))) print $1
      exit
    }')`;
  const { stdout } = await transport.run(workspace, `lectern_panes=$(${probe})
p=${target}
printf '%s\\0%s\\0' "$lectern_panes" "$p"
if [ -n "$p" ]; then ${capture} "$p" 2>/dev/null; fi`, { tag });
  const end = stdout.indexOf(0), start = stdout.indexOf(0, end + 1);
  if (end < 0 || start < 0) throw new Error(t('controller.sessionOrTerminalChanged'));
  const pane = check(stdout.toString('utf8', 0, end));
  if (pane.id !== stdout.toString('utf8', end + 1, start)) throw new Error(t('controller.sessionOrTerminalChanged'));
  return { pane, frame: stdout.toString('utf8', start + 1) };
}

/** Check the first pane bound to this session again on the target, in the
 * same command as submission. The probe already filters managed sessions.
 * The original pane was checked by the CLI-specific parser in inputFrame.
 * A missing, partial or replaced row must fail before a key is sent. */
export function inputPaneMatches(probe: string, pane: {
  id: string; pid: number; sessionId?: string; command: string;
}, cli: 'agy' | 'codex'): string {
  if (!pane.sessionId || !Number.isSafeInteger(pane.pid) || pane.pid <= 0 || !/^%\d+$/.test(pane.id)) {
    throw new Error(t('controller.sessionOrTerminalChanged'));
  }
  const fields = cli === 'agy' ? 14 : 17;
  return `${probe} | awk -F '[|]~lectern~[|]' -v s=${q(pane.sessionId.toLowerCase())} -v p=${q(pane.id)} -v pid=${pane.pid} -v cmd=${q(pane.command)} '
    $1 ~ /^%[0-9]+$/ && tolower($7) == s {
      ok = (NF >= ${fields} && $1 == p && $2 == pid && $5 == cmd && $6 == "0")
      exit
    }
    END { exit !ok }'`;
}
