// Switching a running Codex CLI conversation's model or reasoning effort (docs/adding-a-cli.md, step 5). Codex 0.177.3
// takes `/model [<slug>] [--reasoning=<level>] [--speed=<tier>]` typed in its box (tui/src/chatwidget/model_command.rs):
// it applies to this session only (config.toml is not written, so new sessions keep the machine's defaults and the
// model list need not be read again) and answers in its history, one row per command: "• Model changed to <slug>
// [<level>] [<tier>] for this session only", or "■ <why not>" (an unknown model, a level or speed the model does not
// take, "Session is still starting…"), the status line following a switch at once. Samples, real codex in a sandbox:
// tests/fixtures/codex/screens/switch-*.txt.
//
// What CodexBackend.switchSetting does with these (the steps, each guarded as every key Lectern sends):
//  1. Only while the box is shown and empty, no turn runs and no dialog is open (the screen adapter's settingsReady):
//     read the screen (`before`) and the status line's model and level.
//  2. Type codexSwitchCommand(…) into the box, check the box holds exactly it (codexBoxHolds), press Enter.
//  3. Read the screen again until codexSwitchOutcome(before, after, expected) is not `pending` (about 3 s at most;
//     Codex answers within one frame in the samples). `confirmed`: done (the session menu marks the new row).
//     `refused`: nothing changed; report `message` (Codex's own words) to the user; `retry` (still starting, saving
//     the default provider) may be tried once more a moment later. Still pending: unconfirmed — never type it again.
//  4. A command left in the box (Enter not taken): take it back only while the box still holds exactly it.
import type { ModelCatalog } from '../shared/model-catalog';
import { isEffortLevel, isModelValue } from '../shared/model-catalog';
import { parseCodexScreen, screenRows } from './screen';

/** The inline `/model` command. Without `model` it keeps the session's model, which may be one the picker hides (a
 * hidden slug given as an argument is refused: "Model '…' is unavailable"). */
export function codexModelCommand(options: { model?: string; effort?: string; speed?: string }): string {
  const { model, effort, speed } = options;
  if (model !== undefined && !isModelValue(model)) throw new Error(`Not a Codex CLI model: ${JSON.stringify(model)}`);
  if (effort !== undefined && !isEffortLevel(effort)) throw new Error(`Not a Codex CLI reasoning level: ${JSON.stringify(effort)}`);
  if (speed !== undefined && !/^[a-z][a-z0-9_-]{0,31}$/u.test(speed)) throw new Error(`Not a Codex CLI speed: ${JSON.stringify(speed)}`);
  return ['/model', ...model !== undefined ? [model] : [], ...effort !== undefined ? [`--reasoning=${effort}`] : [], ...speed !== undefined ? [`--speed=${speed}`] : []].join(' ');
}

/** The command for a switch from the session menu. A level: `/model --reasoning=<level>` (the session's model, whatever
 * it is now). A model: `/model <slug>`, keeping the session's level when that model takes it (`--reasoning=<level>`;
 * without one Codex starts the model at its own default level). */
export function codexSwitchCommand(kind: 'model' | 'effort', value: string, current: { effort?: string }, catalog?: ModelCatalog): string {
  if (kind === 'effort') return codexModelCommand({ effort: value });
  const row = catalog?.models.find(item => item.value === value);
  const keep = current.effort !== undefined && isEffortLevel(current.effort) && row?.efforts.includes(current.effort) ? current.effort : undefined;
  return codexModelCommand({ model: value, ...(keep && { effort: keep }) });
}

/** A row Codex writes for a model switch. `scope`: `session` ("for this session only": /model with arguments, `s` in
 * the picker), `conversation` (a resumed conversation's own), `mode` (entering or leaving Plan mode changes the level:
 * "… medium for Plan mode."), `default` (Enter in the picker: also saved to config.toml). */
export type CodexSwitchRow =
  | { kind: 'changed'; model: string; effort?: string; speed?: string; scope: 'session' | 'conversation' | 'mode' | 'default'; text: string }
  | { kind: 'refused'; reason: CodexRefusal; text: string };
/** Why Codex refused a `/model`: a level (`effort`) or speed the model does not take, an unknown or hidden `model`, a
 * bad `argument`, the session `starting`, the provider being saved (`saving`), and anything else (`other`). */
export type CodexRefusal = 'effort' | 'speed' | 'model' | 'argument' | 'starting' | 'saving' | 'other';

const CHANGED = /^• Model changed to (\S+)((?: \S+)*?)(?: for (this session only|this conversation|(\S+) mode\.))?$/u;
const REFUSALS: [RegExp, CodexRefusal][] = [
  [/^Reasoning level '.*' is unavailable for /u, 'effort'], [/^Speed '.*' is unavailable for /u, 'speed'],
  [/^Model '.*' is unavailable\./u, 'model'], [/^Unexpected argument '/u, 'argument'],
  [/^Session is still starting/u, 'starting'], [/^Saving the default provider\./u, 'saving'],
];

/** The switch rows among history rows. One may wrap: an info row's next rows are indented two spaces, an error row's
 * start at the left edge ("■ Reasoning level 'high' is unavailable for gpt-fake-mini." / "Available: low, medium." at 60
 * columns); either way they follow it directly and start with no item mark. */
export function codexSwitchRows(lines: string[]): CodexSwitchRow[] {
  const items: string[] = [];
  let open = false;
  for (const line of lines) {
    if (/^[•■] /u.test(line)) { items.push(line.trimEnd()); open = true; }
    else if (open && line.trim() && !/^\s*[•■›»↳└▸✗✓⚠│╭╰]/u.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    else { open = false; if (line.trim()) items.push(''); }
  }
  return items.flatMap((text): CodexSwitchRow[] => {
    const changed = CHANGED.exec(text);
    if (changed) {
      const [, model, rest, scope, mode] = changed;
      const extra = rest.trim() ? rest.trim().split(' ') : [];
      // codex-auto-* models have no level in the row; a level shows as "default" when none is set.
      const [effort, speed] = model.startsWith('codex-auto-') ? [undefined, extra[0]] : extra;
      return [{ kind: 'changed', model, ...(effort && { effort }), ...(speed && { speed }),
        scope: scope === 'this session only' ? 'session' : scope === 'this conversation' ? 'conversation' : mode ? 'mode' : 'default', text: text.slice(2) }];
    }
    if (!text.startsWith('■ ')) return [];
    const message = text.slice(2);
    // An interrupted turn's row is no answer to /model.
    if (/^Conversation interrupted/u.test(message)) return [];
    return [{ kind: 'refused', reason: REFUSALS.find(([pattern]) => pattern.test(message))?.[1] ?? 'other', text: message }];
  });
}

/** The conversation's rows on a screen (above the busy row, pending inputs, box or dialog). */
export function codexHistoryRows(capture: string): string[] {
  return screenRows(capture).lines.slice(0, parseCodexScreen(capture).conversationEnd);
}

/** The rows `after` adds to `before`: `after` starts with the end of `before` (all of it, or what is left once the
 * history scrolled), then the new rows. The longest such overlap wins: a command repeated adds one row, not none. */
export function addedRows(before: string[], after: string[]): string[] {
  for (let overlap = Math.min(before.length, after.length); overlap > 0; overlap--) {
    let same = true;
    for (let index = 0; index < overlap && same; index++) same = after[index] === before[before.length - overlap + index];
    if (same) return after.slice(overlap);
  }
  return after;
}

/** What a switch came to: `confirmed` by its row (or, the row not on screen, by the status line), `refused` with
 * Codex's words (`retry`: nothing was wrong with the command, Codex was busy starting or saving), `other` (a row for
 * another change, e.g. a Plan mode switch, came instead), or `pending` (nothing yet). */
export type CodexSwitchOutcome =
  | { state: 'confirmed'; model?: string; effort?: string; by: 'row' | 'status-line' }
  | { state: 'refused'; message: string; reason: CodexRefusal; retry: boolean }
  | { state: 'other'; row: CodexSwitchRow }
  | { state: 'pending' };

/** The switch sent between screens `before` and `after`: the newest switch row `after` adds (rows are lined up on the
 * switch rows alone, so the start screen's logo going away or the history scrolling does not matter). `expected`: the
 * model (slug) and level asked for, and the model's name as the status line shows it (`label`). */
export function codexSwitchOutcome(before: string, after: string, expected: { model?: string; effort?: string; label?: string }): CodexSwitchOutcome {
  const rows = (capture: string) => codexSwitchRows(codexHistoryRows(capture));
  const earlier = rows(before), later = rows(after);
  const added = addedRows(earlier.map(row => row.kind + row.text), later.map(row => row.kind + row.text));
  const row = added.length ? later[later.length - 1] : undefined;
  const level = (value?: string) => value === 'none' ? 'default' : value;
  if (row?.kind === 'refused') return { state: 'refused', message: row.text, reason: row.reason, retry: row.reason === 'starting' || row.reason === 'saving' };
  if (row?.kind === 'changed') {
    const fits = row.scope === 'session' && (expected.model === undefined || row.model === expected.model)
      && (expected.effort === undefined || row.effort === level(expected.effort));
    return fits ? { state: 'confirmed', model: row.model, ...(row.effort && { effort: row.effort }), by: 'row' } : { state: 'other', row };
  }
  // No row (yet): the status line already showing what was asked (the model's name, the level) is enough.
  const line = parseCodexScreen(after).statusLine, was = parseCodexScreen(before).statusLine;
  if (line?.animating) return { state: 'pending' };
  const shows = !!line && (expected.label === undefined || line.model === expected.label) && (expected.effort === undefined || line.reasoning === level(expected.effort));
  const changed = !!was && (was.model !== line?.model || was.reasoning !== line?.reasoning);
  return shows && changed ? { state: 'confirmed', ...(line!.reasoning && { effort: line!.reasoning }), by: 'status-line' } : { state: 'pending' };
}
