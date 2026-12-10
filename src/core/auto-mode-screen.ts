import { onlyHints } from './key-hints';

/** "Make auto mode your default permission mode?", which Claude Code 2.1.300+
 * shows at startup to a user whose own default permission mode is manual. Lectern
 * starts its sessions with auto mode as the default (launch-settings.ts), so it does
 * not appear for them in 2.1.300–2.1.330; should a release ask anyway, the backend
 * answers "No, keep manual mode", which keeps the session in auto mode and leaves
 * the user's settings files unchanged.
 * Layouts: 2.1.300–2.1.321 indent the title one cell and the rest three; 2.1.329+
 * indent everything two. Only the complete dialog at the bottom of the screen,
 * below a full-width rule and with nothing after its two choices, is recognized. */
export interface AutoModeNudge { focused: 'yes' | 'no'; signature: string }

const TITLE = 'Make auto mode your default permission mode?';
const YES = 'Yes, set auto mode as my default permission mode';
const NO = 'No, keep manual mode';
const BODY = 'Auto mode lets Claude handle permission prompts automatically. Claude checks each tool call for risky actions and prompt injection before executing, runs the ones it assesses as lower-risk, and blocks the rest.';

/** Lines without terminal escapes (screen.ts parseAutoModeNudge takes a viewport); this file
 * imports nothing that imports screen.ts, so the screen classifier can use it without a cycle. */
export function parseAutoModeNudgeLines(rawLines: readonly string[]): AutoModeNudge | undefined {
  const lines = rawLines.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  if (lines.length < 6) return;
  const choice = (line: string) => /^( {2,4})(❯ | {2})(.+)$/u.exec(line);
  const yes = choice(lines.at(-2)!), no = choice(lines.at(-1)!);
  if (!yes || !no || yes[1] !== no[1] || yes[3] !== YES || no[3] !== NO) return;
  const focusedYes = yes[2] === '❯ ', focusedNo = no[2] === '❯ ';
  if (focusedYes === focusedNo) return;
  let title = lines.length - 3;
  while (title >= 0 && lines[title].trim() !== TITLE) title--;
  if (title < 1 || !/^ {1,4}\S/u.test(lines[title])) return;
  let rule = title - 1;
  while (rule > 0 && !lines[rule]) rule--;
  if (!/^─{40,}$/u.test(lines[rule])) return;
  const body = lines.slice(title + 1, -2);
  if (body.some(line => line && !/^ {2,4}\S/u.test(line))) return;
  if (body.filter(Boolean).map(line => line.trim()).join(' ') !== BODY) return;
  const focused = focusedYes ? 'yes' as const : 'no' as const;
  return { focused, signature: JSON.stringify({ focused, indent: yes[1].length }) };
}

/** "Auto mode can't check actions in this session" (Claude Code 2.1.321+), which
 * holds a tool call when auto mode's safety check is to run on the server and does
 * not: the requests go through a gateway or other third-party endpoint that does
 * not pass the check through, and the server-side check is on (it is unless the
 * user's CLAUDE_CODE_AUTO_MODE_SERVER=0 turns it off; Lectern leaves it alone).
 * It replaces the input box until answered and has no numbered choices, only keys:
 *
 *   ────────────────────────────── (full-width rule)
 *     Auto mode can't check actions in this session
 *
 *     Auto mode's safety check runs on the server. Your requests go through …
 *
 *     You can stay in auto mode and approve each action that needs the check yourself.
 *
 *     Or you can leave for accept edits mode, … This turn stops, …
 *
 *     To get the check back, …
 *
 *     Enter to stay in auto mode · shift+Tab to leave for accept edits mode and stop · Esc to cancel
 *
 * Shift+Tab is refused while the dialog does not fit the terminal; the footer then
 * says "… and stop (needs a taller window)". Esc stops the turn. 2.1.341 writes the keys'
 * names in lower case ("enter to stay … · shift+tab to leave … · esc to cancel"). Never
 * answered by Lectern on its own: the choice is a safety decision. */
export interface AutoModeUnavailable { title: string; paragraphs: string[]; footer: string; canLeave: boolean }

export const AUTO_MODE_UNAVAILABLE_TITLE = "Auto mode can't check actions in this session";
const STAY = 'Enter to stay in auto mode', LEAVE = 'shift+Tab to leave for accept edits mode and stop', CANCEL = 'Esc to cancel';

/** A keyed dialog: its exact `heading` under a full-width rule, with only paragraphs
 * indented alike below it, as the last thing on screen; also when a short terminal cuts
 * off its end (and footer). Returns the lines below the heading without their indent. */
function keyedDialog(rawLines: readonly string[], heading: string) {
  const lines = rawLines.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  let title = lines.length - 1;
  while (title >= Math.max(0, lines.length - 80) && lines[title].trim() !== heading) title--;
  if (title < 1 || !/^ {1,4}\S/u.test(lines[title])) return;
  let rule = title - 1;
  while (rule > 0 && !lines[rule]) rule--;
  if (!/^─{40,}$/u.test(lines[rule])) return;
  // Paragraphs below the title, each line indented alike.
  const body = lines.slice(title + 1);
  const indent = /^( {1,4})\S/u.exec(body.find(Boolean) ?? '')?.[1];
  if (!indent || body.some(line => line && !(line.startsWith(indent) && /\S/u.test(line[indent.length])))) return;
  return body.map(line => line.slice(indent.length));
}
/** Paragraphs with their wrapped lines joined; the last one is the key hint (a narrow terminal wraps it too). */
const paragraphsOf = (body: string[]) => body.join('\n').split(/\n{2,}/u).map(part => part.trim().split('\n').join(' ')).filter(Boolean);
const unavailableDialog = (lines: readonly string[]) => keyedDialog(lines, AUTO_MODE_UNAVAILABLE_TITLE);

/** True while the dialog holds the screen, readable or not (screen.ts classifies it as waiting). */
export function showsAutoModeUnavailable(lines: readonly string[]): boolean {
  return !!unavailableDialog(lines);
}

export function parseAutoModeUnavailableLines(rawLines: readonly string[]): AutoModeUnavailable | undefined {
  const body = unavailableDialog(rawLines);
  if (!body) return;
  const paragraphs = paragraphsOf(body);
  const footer = paragraphs.pop() ?? '';
  const canLeave = onlyHints(footer, STAY, LEAVE, CANCEL);
  if (!canLeave && !onlyHints(footer, STAY, `${LEAVE} (needs a taller window)`, CANCEL) || paragraphs.length < 2) return;
  return { title: AUTO_MODE_UNAVAILABLE_TITLE, paragraphs, footer, canLeave };
}

/** Claude Code 2.1.300–2.1.310 in the same situation as "Auto mode can't check actions"
 * (server-side check on, requests through a gateway that does not pass it through):
 * before the first action that needs the check, a notice that auto mode falls back to
 * its own, billed classifier requests here. Same layout, two keys:
 *
 *   ────────────────────────────── (full-width rule)
 *     We're changing auto mode to no longer charge for classifier requests in Claude Code.
 *
 *     However, this session isn't eligible because your requests go through 127.0.0.1:…, …
 *
 *     Nothing breaks: auto mode keeps working, and its classifier requests are billed as before.
 *
 *     To fix it and access the new version of auto mode, ask your gateway to implement: …
 *
 *     Enter to continue · Esc to cancel
 *
 * Enter goes on with the local (billed) check and, with a gateway named, saves
 * autoModeClassifierBillingNoticeAcknowledgedAt: no notice for 24 hours, in new sessions
 * too. Esc interrupts the turn; the action does not run and the next one asks again.
 * Later releases keep the notice (with other paragraphs) for when the server check falls
 * back, so it is read by its heading and footer, not by version. Only the card answers it. */
export interface AutoModeBillingNotice { title: string; paragraphs: string[]; footer: string }
export const AUTO_MODE_BILLING_TITLE = "We're changing auto mode to no longer charge for classifier requests in Claude Code.";

/** True while the notice holds the screen, readable or not (screen.ts classifies it as waiting). */
export function showsAutoModeBillingNotice(lines: readonly string[]): boolean {
  return !!keyedDialog(lines, AUTO_MODE_BILLING_TITLE);
}

export function parseAutoModeBillingNoticeLines(rawLines: readonly string[]): AutoModeBillingNotice | undefined {
  const body = keyedDialog(rawLines, AUTO_MODE_BILLING_TITLE);
  if (!body) return;
  const paragraphs = paragraphsOf(body);
  const footer = paragraphs.pop() ?? '';
  if (!onlyHints(footer, 'Enter to continue', CANCEL) || paragraphs.length < 2) return;
  // Every known wording says why this session is left out and that the requests stay billed.
  if (!/^However, this session isn't eligible\b/u.test(paragraphs[0]) || !paragraphs.some(part => /\bclassifier requests are billed as before\b/u.test(part))) return;
  return { title: AUTO_MODE_BILLING_TITLE, paragraphs, footer };
}
