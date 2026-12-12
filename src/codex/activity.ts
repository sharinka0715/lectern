/**
 * Codex CLI's commands while they run (0.177.3, probed in the sandbox 2026-12-12; scratch/codex/impl/activity-probe).
 * Codex writes a command's CommandExecution item only when it ends: in code mode a cell's nested ones carry ids of their
 * own (`exec-<uuid>`), not the cell's call id; with function tools the item's id is the exec_command call's. A command
 * still running after its yield (yield_time_ms, 10 s by default) goes on as a background terminal: exec_command returns
 * its session id (the item's process_id later), which a cell's output shows only when the script prints the result.
 * So a command shows from its call on: a function call names it; a cell's script names it when it passes a literal
 * (`tools.exec_command({cmd: "…"})`, 96 % of the calls in a real user's rollouts). These helpers read that.
 */

/** exec_command's yield when the call gives none (core/src/tools/handlers/shell_spec.rs). */
export const DEFAULT_YIELD_MS = 10_000;

/** A JavaScript string literal at `at` (quote, escapes; a template without `${…}`): its value and where it ends. */
function literal(source: string, at: number): { value: string; end: number } | undefined {
  const quote = source[at];
  if (quote !== '"' && quote !== "'" && quote !== '`') return;
  const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', '0': '\0' };
  let value = '';
  for (let i = at + 1; i < source.length; i++) {
    const char = source[i];
    if (char === '\\') {
      const next = source[i + 1] ?? '';
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) { value += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16)); i += 5; continue; }
      if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(source.slice(i + 2, i + 4))) { value += String.fromCharCode(parseInt(source.slice(i + 2, i + 4), 16)); i += 3; continue; }
      if (next !== '\n') value += escapes[next] ?? next;
      i++;
      continue;
    }
    if (quote === '`' && char === '$' && source[i + 1] === '{') return;
    if (char === quote) return { value, end: i + 1 };
    if (char === '\n' && quote !== '`') return;
    value += char;
  }
}

/** The object literal's top-level keys from `{` at `open`: string values as such, numbers as numbers (others skipped). */
function objectFields(source: string, open: number): Map<string, string | number> {
  const fields = new Map<string, string | number>();
  let depth = 0, key: string | undefined, expectKey = true;
  for (let i = open; i < source.length; i++) {
    const char = source[i];
    if (char === '"' || char === "'" || char === '`') {
      const read = literal(source, i);
      if (!read) return fields;
      // A value only when the literal is all of it ("ls " + dir is not).
      if (depth === 1 && expectKey) key = read.value;
      else if (depth === 1 && key !== undefined) { if (/^\s*[,}]/.test(source.slice(read.end, read.end + 64))) fields.set(key, read.value); key = undefined; }
      i = read.end - 1;
      continue;
    }
    if (char === '{' || char === '[' || char === '(') { depth++; continue; }
    if (char === '}' || char === ']' || char === ')') { if (--depth === 0) return fields; continue; }
    if (depth !== 1) continue;
    if (char === ',') { expectKey = true; key = undefined; continue; }
    if (char === ':') { expectKey = false; continue; }
    if (expectKey && /[A-Za-z_$]/.test(char)) {
      const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i))![0];
      key = word;
      i += word.length - 1;
      continue;
    }
    if (!expectKey && key !== undefined && /[0-9]/.test(char)) {
      const number = /^\d[\d_]*(?:\.\d+)?/.exec(source.slice(i))![0];
      fields.set(key, Number(number.replace(/_/g, '')));
      key = undefined;
      i += number.length - 1;
    }
  }
  return fields;
}

/** The exec_command calls a code-mode cell's script makes, in order, with what is known of each: the command when it is
 * a literal (undefined otherwise), its yield. */
export function cellCommands(script: string): { command?: string; yieldMs: number }[] {
  const calls: { command?: string; yieldMs: number }[] = [];
  for (const match of script.matchAll(/\btools\s*\.\s*exec_command\s*\(\s*\{/g)) {
    const fields = objectFields(script, match.index! + match[0].length - 1);
    const command = fields.get('cmd'), yieldMs = fields.get('yield_time_ms');
    calls.push({ ...(typeof command === 'string' && command && { command }), yieldMs: typeof yieldMs === 'number' && yieldMs > 0 ? yieldMs : DEFAULT_YIELD_MS });
  }
  return calls;
}

/** A command's card id in code mode: from the turn that ran it and its text (its item's id names neither the cell nor
 * the card), so that its end in a later turn finds the card. `nth`: the same command again in that turn. */
export function commandCardId(turnId: string, command: string, nth = 1): string {
  // FNV-1a, 64 bits.
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(`${turnId}\n${command}`, 'utf8')) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return `cxcmd-${hash.toString(16).padStart(16, '0')}${nth > 1 ? `-${nth}` : ''}`;
}

/** The background terminals a tool output names, in order: exec_command's JSON result (`"session_id":N`, as a cell's
 * script prints it) or its text ("Process running with session ID N", function tools). */
export function sessionIdsOf(output: string): string[] {
  return [...output.matchAll(/"session_id"\s*:\s*"?(\d{1,12})"?|\bProcess running with session ID (\d{1,12})\b/g)].map(match => match[1] ?? match[2]);
}
/** How long a cell ran, from its output's head ("Script completed\nWall time 0.6 seconds"). */
export function wallTimeMs(output: string): number | undefined {
  const seconds = /^Script (?:completed|failed)[^\n]*\nWall time ([\d.]+) seconds/.exec(output)?.[1];
  return seconds === undefined ? undefined : Math.round(Number(seconds) * 1000);
}
/** A cell Esc stopped ("aborted by user after 1.5s"): its commands go on (Esc does not end background terminals). */
export const abortedCell = (output: string) => /^aborted by user\b/.test(output);
/** A cell that yielded (still running; `wait` gets the rest). */
export const yieldedCell = (output: string) => /^Script running with cell ID \d+/.test(output);
/**
 * The background terminals Codex tells the model of before each request when they changed (world state
 * `command_sessions`, core/src/context/world_state/command_sessions.rs, on by default: a developer message
 * `<command_sessions>running 57167 3021 (in use) | exited; poll to collect 44278 | 2 omitted</command_sessions>`): their
 * session ids, the ones still running and the ones that ended uncollected. Written right after the call that left one
 * running (its next request), so it names a command a cell's script did not print the result of. Undefined: no such note.
 */
export function commandSessions(text: string): { running: string[]; exited: string[] } | undefined {
  const body = /<command_sessions>([\s\S]*?)<\/command_sessions>/.exec(text)?.[1];
  if (body === undefined) return;
  const ids = (label: string) => body.split('|').map(part => part.trim()).filter(part => part.startsWith(label))
    .flatMap(part => [...part.slice(label.length).matchAll(/\b(\d{1,12})\b(?:\s+\(in use\))?/g)].map(match => match[1]));
  return { running: ids('running '), exited: ids('exited; poll to collect ') };
}
