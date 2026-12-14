/**
 * POSIX sh, for scripts on the target: `lectern_alive <pid>` is true while that process runs. `kill -0` alone also
 * succeeds on a zombie (exited, not yet reaped by its parent): a user's tmux server was seen keeping an exited Codex
 * as one, and Lectern's watcher waiting for that Codex to end (to remove its catalog copy) then never ended. A zombie
 * counts as gone, as when Lectern closes Claude Code (Backend.closeSession). No `ps`: as `kill -0` says.
 */
export const SHELL_ALIVE = `lectern_alive() { kill -0 "$1" 2>/dev/null || return 1; case "$(ps -p "$1" -o stat= 2>/dev/null)" in (*Z*) return 1 ;; esac; return 0; }`;
