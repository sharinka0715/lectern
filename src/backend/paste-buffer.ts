type Tmux = (...args: string[]) => string;

/**
 * tmux 3.2a sometimes reports a successful stdin load followed by "no buffer"
 * on the very next command. Stage and read back the text in the same tmux
 * client. A second load is safe only here, before any paste or keystroke.
 * The shell holds the text, never putting it in tmux's argv or returning it
 * over SSH. A final dot preserves trailing newlines in command substitution.
 * Inputs are nonempty, NUL-free text. In the C locale the length is in bytes.
 */
export function checkedBufferLoad(tmux: Tmux, name: string, bytes?: number): string {
  const readBack = tmux('load-buffer', '-b', name, '-', ';', 'save-buffer', '-b', name, '-');
  return `(
export LC_ALL=C
lectern_data=$(cat && printf .) || exit 1
[ "\${#lectern_data}" ${bytes === undefined ? '-gt 1' : `-eq ${bytes + 1}`} ] || exit 1
for lectern_attempt in 1 2; do
  if lectern_copy=$(printf '%s' "\${lectern_data%.}" | ${readBack} 2>/dev/null && printf .) &&
     [ "$lectern_copy" = "$lectern_data" ]; then exit 0; fi
  if [ "$lectern_attempt" = 1 ]; then printf '%s\\n' 'lectern: reloading unverified tmux buffer' >&2; fi
done
${tmux('delete-buffer', '-b', name)} 2>/dev/null || true
printf '%s\\n' 'tmux could not verify the input buffer before paste' >&2
exit 1
)`;
}
