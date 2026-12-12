import { quoteShell as q } from '../backend/transport';

/**
 * Codex's Linux sandbox runs a command as codex-linux-sandbox → bubblewrap → codex-linux-sandbox → the command, the outer
 * and inner helper each the leader of a process group of its own. Codex stops a terminal (/stop, /quit, its exit) by
 * killing the outer group; where bubblewrap gets no PID namespace of its own (CI's Ubuntu, AppArmor) the inner group lives
 * on under init, its command still running. Before Lectern ends a Codex pane it notes the sandbox groups below it
 * (codexSandboxGroupsScript); after, it ends those still running (codexReapScript), as Codex meant to. A process the
 * command started in a session of its own (setsid: a server it meant to keep) is in no such group and stays.
 */

export interface CodexSandboxGroup { pid: number; start: string }

/** "<pid>\t<start time>" for each codex-linux-sandbox process below `panePid` that leads its process group. By its first
 * argument: the inner helper runs from a file descriptor (Codex pins it), so its process name is not codex-linux-sandbox. */
export function codexSandboxGroupsScript(panePid: number): string {
  const root = Math.max(0, Math.floor(panePid));
  return `ps -A -o pid= -o ppid= -o pgid= -o args= 2>/dev/null | awk -v root=${root} '{ up[$1] = $2; group[$1] = $3; name[$1] = $4 }
END { for (p in up) { if (group[p] != p || name[p] !~ /(^|\\/)codex-linux-sandbox$/) continue
  q = p; for (n = 0; n < 64 && (q in up) && q != root; n++) q = up[q]
  if (q == root) print p } }' | while read -r p; do
  s=$(ps -o lstart= -p "$p" 2>/dev/null); [ -n "$s" ] && printf '%s\\t%s\\n' "$p" "$s"
done
exit 0`;
}

export function parseCodexSandboxGroups(output: string): CodexSandboxGroup[] {
  return output.split('\n').flatMap(line => {
    const [pid, start] = line.split('\t');
    return /^\d+$/.test(pid ?? '') && Number(pid) > 1 && start?.trim() ? [{ pid: Number(pid), start: start.trim() }] : [];
  });
}

/** Ends the groups still running that started when noted (a PID reused since is another process): TERM, then KILL a
 * second later. Prints the PIDs it signalled. */
export function codexReapScript(groups: CodexSandboxGroup[]): string {
  const checks = groups.map(({ pid, start }) =>
    `s=$(ps -o lstart= -p ${pid} 2>/dev/null | sed 's/^ *//; s/ *$//'); [ "$s" = ${q(start)} ] && kill -TERM -${pid} 2>/dev/null && ended="$ended ${pid}"`);
  return `ended=
${checks.join('\n')}
if [ -n "$ended" ]; then sleep 1; for p in $ended; do kill -KILL "-$p" 2>/dev/null; done; printf '%s\\n' $ended; fi
exit 0`;
}
