import { quoteShell } from './transport';

/** After TERM, the server may be shutting down with its last pane. Recheck
 * only the read on that target, without repeating any signal or key. An
 * ambiguous result must still fail if the follow-up cannot confirm it. */
export function stoppedPaneLookup(listPanes: string, paneId: string): string {
  return `list_target() {
 lookups=0
 while :; do
  if all=$(${listPanes} 2>&1); then
   printf '%s\\n' "$all" | awk -F '|' -v id=${quoteShell(paneId)} '$1 == id'
   return
  fi
  case "$all" in
   (*'no server running'*|*'no sessions'*|*'No such file or directory'*) return 0;;
   ('no current target'|'server exited unexpectedly'|'lost server')
    if [ "$lookups" -lt 2 ]; then
     lookups=$((lookups + 1))
     sleep 0.1
     continue
    fi;;
  esac
  echo "$all" >&2
  return 1
 done
}`;
}
