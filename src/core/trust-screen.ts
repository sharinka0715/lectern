import { stripTerminalEscapes } from './screen';
import { inTranscriptExample } from './dialog-boundary';
import { onlyHints } from './key-hints';
import type { TrustReach } from '../shared/types';

/** Observation only: consuming this value never authorizes trusting a directory. */
export interface DirectoryTrustDialog {
  /** The consent to run with --dangerously-skip-permissions (`parseBypassConsent`), not a folder:
   * no `cwd`; "trust" is its "Yes, I accept", "exit" its "No, exit". */
  kind?: 'bypass';
  cwd: string;
  /** Never infer persistence or home-directory behavior from the path alone. */
  scope: 'session' | 'unspecified';
  acceptLabel: string;
  cancelLabel: string;
  focused: 'trust' | 'exit' | 'continue';
  cancelDecision: 'exit' | 'continue';
  warnings?: string[];
  /** Claude 2.1.327+: "Trusting this folder loads …", the files trust will load. */
  disclosure?: string;
  /** Claude 2.1.345+: Yes trusts more than this folder (see `TrustReach`). */
  reach?: TrustReach;
  /** The window is too short for the whole prompt (`parseClippedTrust`): Lectern offers no trust. */
  blocked?: 'window-too-short';
  /** Zero-based positions are available even in Claude's unnumbered chooser. */
  acceptIndex: number;
  cancelIndex: number;
  acceptOrdinal?: number;
  cancelOrdinal?: number;
  confirmKey: 'Enter';
  cancelKey: 'Escape';
  signature: string;
}

const safetyText = "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first. Claude Code'll be able to read, edit, and execute files here.";
const homeSafetyText = safetyText.replace('files here.', 'files here. This is your home folder, so Yes lasts for this session only.');
const rule = /^[─━═▔╌┄-]{5,}$/u;
/** 2.1.347: before "Security guide", on the same line when both fit. */
const FILES_RUN = 'Files here can run code and change settings without asking.';
const SECURITY_GUIDE = 'Security guide';
// A terminal without hyperlink support prints the entire link (2.1.348).
const SECURITY_GUIDE_LINK = 'Security guide: https://code.claude.com/docs/en/security';
/** 2.1.353+: compact trust prompt ("Trust this folder?" / "Trust this repository?"). */
const COMPACT_FILES_RUN = 'Files here can run code without asking. Learn more';
const HOME_SESSION_NOTE = 'This is your home folder, so Yes lasts for this session only.';
const ACCEPT_REPOSITORY = 'Yes, I trust this folder and its repository';
const ACCEPT_REPOSITORY_COMPACT = 'Yes, I trust this repository';
const REPOSITORY_HEAD = 'This folder is part of the repository at:';
/** The block after "Security guide" (2.1.345+) when the folder is in a git repository (a linked worktree's
 * is its main one, a bare repository's its .git folder): this heading, the repository's path, Claude
 * Code's sentence on what Yes covers; a short window shows a heading of its own and the path only.
 * The program has worktree forms too ("This folder says it's in a worktree of:", "Trust every worktree
 * of:", "Yes, trust every listed worktree") and "No, continue without trusting the repository"; never
 * seen in the sandbox (scripts/cc-matrix/probe-trust.mjs), so not recognized: such a prompt stays in
 * the terminal, never a card. */
const REACH_FORMS: readonly { kind: TrustReach['kind']; head: string; note?: string }[] = [
  { kind: 'repository', head: REPOSITORY_HEAD, note: 'Saying yes trusts that whole repository, including anything added there later, and its settings can run commands.' },
  { kind: 'home-repository', head: REPOSITORY_HEAD, note: "This repository holds your home folder. Saying yes trusts every folder in it, including anything added later, but not other repositories. This repository's settings can run commands." },
  { kind: 'repository', head: 'Trust the whole repository:' },
  { kind: 'home-repository', head: 'Trust repo and home folder:' },
];
const optionPattern = /^(❯\s*)?(?:(\d+)\.\s*)?(Yes, I trust this (?:(?:folder|directory)(?: and its repository)?|repository)|No, (?:exit|continue without these permissions))$/;
const WARNING_ENDING = 'These will apply without asking. Only proceed if you trust this configuration.';
const isAbsolute = (text: string) => /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\)/.test(text);
const joined = (lines: readonly string[]) => lines.join(' ').replace(/\s+/g, ' ');

/** Removes the repository block ending `body` and returns it; undefined when there is none, false when
 * a heading is there but the block does not read exactly as Claude Code writes it (a wrapped path too). */
function takeReach(body: string[]): TrustReach | undefined | false {
  if (!body.some(line => REACH_FORMS.some(form => form.head === line))) return undefined;
  for (const form of REACH_FORMS) {
    const at = body.lastIndexOf(form.head), root = body[at + 1], rest = body.slice(at + 2);
    if (at < 0 || !root || !isAbsolute(root) || (form.note ? joined(rest) !== form.note : rest.length)) continue;
    body.splice(at);
    return { kind: form.kind, root, ...(form.note && { note: form.note }) };
  }
  return false;
}

/** Removes "Security guide", which ends the prose: a line of its own, or after 2.1.347's "Files here can
 * run code…" on one line. That sentence goes too, however it wraps. */
function takeSecurityGuide(body: string[]): boolean {
  const raw = body.pop();
  const last = raw?.endsWith(SECURITY_GUIDE_LINK) ? raw.slice(0, -SECURITY_GUIDE_LINK.length) + SECURITY_GUIDE : raw;
  if (last !== SECURITY_GUIDE) {
    if (!last?.endsWith(' ' + SECURITY_GUIDE)) return false;
    body.push(last.slice(0, -SECURITY_GUIDE.length).trimEnd());
  }
  for (let count = 1; count <= Math.min(body.length, 8); count++) {
    if (joined(body.slice(-count)) === FILES_RUN) { body.splice(-count); return true; }
  }
  return last === SECURITY_GUIDE;
}

/** 2.1.347's short warnings, "This folder " and these as an English list ("adds agents, configures
 * plugins, pre-approves MCP servers, and changes where memory is saved"). */
const SHORT_WARNINGS = ['adds agents', 'adds skills or plugins', 'configures plugins', 'pre-approves MCP servers', 'changes where memory is saved'];
const englishList = (items: readonly string[]) => items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
/** Warnings of one line with no ending of their own: hooks (2.1.345+), and SHORT_WARNINGS. */
function standaloneWarning(header: string): boolean {
  if (/^This folder configures hooks that can run commands without asking, declared in \S.*$/u.test(header)) return true;
  const listed = /^This folder (.+)$/u.exec(header)?.[1] ?? '', items = listed.split(/, and |, | and /);
  return items.every(item => SHORT_WARNINGS.includes(item)) && new Set(items).size === items.length && englishList(items) === listed;
}
/** Claude Code's warnings about the folder's own settings, each kind as it writes it: what settings grant
 * (each with its detail line, the group closed by WARNING_ENDING), and `standaloneWarning`s (alone, or
 * after a closed group). */
function validWarnings(warnings: readonly string[]): boolean {
  let open = false;
  for (let index = 0; index < warnings.length; index++) {
    if (warnings[index] === WARNING_ENDING) {
      if (!open) return false;
      open = false;
      continue;
    }
    const header = warnings[index].replace(/^⚠️?\s*/u, '');
    if (!open && standaloneWarning(header)) continue;
    open = true;
    if (/^This folder runs commands to mint HTTP headers \(headersHelper\), declared in .+$/u.test(header)) continue;
    if (!/^This folder (?:pre-approves [1-9]\d* tool permissions? in|adds [1-9]\d* director(?:y|ies) to the workspace in) .+:$/u.test(header)) return false;
    const detail = warnings[++index];
    if (!detail || detail === WARNING_ENDING || /^(?:⚠|This folder|❯|⏺|●|⎿|`)/u.test(detail)) return false;
  }
  return !open;
}

/** Removes 2.1.353's compact warning sentence at the end of `body`, however it wraps. */
function takeCompactFilesRun(body: string[]): boolean {
  for (let count = 1; count <= Math.min(body.length, 4); count++) {
    if (joined(body.slice(-count)) === COMPACT_FILES_RUN) { body.splice(-count); return true; }
  }
  return false;
}

/** Claude Code 2.1.353+: compact "Trust this folder?" / "Trust this repository?" prompt. */
function parseCompactTrust(lines: readonly string[], start: number, isRepo: boolean): DirectoryTrustDialog | undefined {
  const before = lines.slice(0, start).filter(Boolean);
  if (before.length && !rule.test(before.at(-1)!)) return;
  if (inTranscriptExample(before)) return;
  const section = lines.slice(start + 1).filter(Boolean);
  if (!onlyHints(section.at(-1) ?? '', 'Enter to confirm', 'Esc to cancel')) return;
  const cwd = section[0];
  if (!cwd || !isAbsolute(cwd)) return;
  const firstOption = section.findIndex(line => optionPattern.test(line));
  if (firstOption < 2) return;
  const body = section.slice(1, firstOption);
  if (!takeCompactFilesRun(body)) return;
  const disclosureStart = body.findIndex(line => /^Trusting this (?:folder|directory|repository) loads /.test(line));
  const disclosure = disclosureStart >= 0 ? joined(body.splice(disclosureStart)) : undefined;
  if (disclosure !== undefined && !/^Trusting this (?:folder|directory|repository) loads [^❯⏺●⎿⚠`]{1,600}\.$/u.test(disclosure)) return;
  const warningStart = body.findIndex(line => /^(?:⚠️?\s*)?This folder (?:pre-approves|adds|runs commands to mint|configures (?:hooks|plugins)|changes where memory)/u.test(line));
  const warnings = warningStart >= 0 ? body.splice(warningStart) : undefined;
  if (warnings && !validWarnings(warnings)) return;
  const rest = joined(body);
  if (rest !== '' && rest !== HOME_SESSION_NOTE) return;
  const scope = rest === HOME_SESSION_NOTE ? 'session' as const : 'unspecified' as const;
  const optionLines = section.slice(firstOption, -1);
  if (optionLines.length !== 2) return;
  const choices = optionLines.map(line => optionPattern.exec(line));
  if (choices.some(choice => !choice)) return;
  const acceptIndex = choices.findIndex(choice => choice![3].startsWith('Yes, I trust this '));
  const cancelIndex = choices.findIndex(choice => choice![3].startsWith('No, '));
  if (acceptIndex < 0 || cancelIndex < 0 || choices.filter(choice => !!choice![1]).length !== 1) return;
  const accept = choices[acceptIndex]!, cancel = choices[cancelIndex]!;
  if (!!accept[2] !== !!cancel[2]) return;
  if (isRepo ? accept[3] !== ACCEPT_REPOSITORY_COMPACT : !/^Yes, I trust this (?:folder|directory)$/.test(accept[3])) return;
  const acceptOrdinal = accept[2] ? Number(accept[2]) : undefined, cancelOrdinal = cancel[2] ? Number(cancel[2]) : undefined;
  if (acceptOrdinal !== undefined && (!Number.isSafeInteger(acceptOrdinal) || !Number.isSafeInteger(cancelOrdinal)
    || acceptOrdinal < 1 || cancelOrdinal! < 1 || acceptOrdinal === cancelOrdinal)) return;
  const cancelDecision = cancel[3] === 'No, exit' ? 'exit' as const : 'continue' as const;
  const reach = isRepo ? { kind: 'repository' as const, root: cwd } : undefined;
  const value = { cwd, scope, warnings, disclosure, ...(reach && { reach }), cancelDecision, acceptLabel: accept[3], cancelLabel: cancel[3], focused: accept[1] ? 'trust' as const : cancelDecision,
    acceptIndex, cancelIndex, acceptOrdinal, cancelOrdinal, confirmKey: 'Enter' as const, cancelKey: 'Escape' as const };
  return { ...value, signature: JSON.stringify(value) };
}

/** Recognize the complete native directory-trust dialog, never a generic permission menu. */
export function parseDirectoryTrust(viewport: string): DirectoryTrustDialog | undefined {
  const lines = stripTerminalEscapes(viewport).split('\n').map(line => line.trim());
  while (lines.length && !lines.at(-1)) lines.pop();
  let start = -1;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index] === 'Accessing workspace:' || lines[index] === 'Trust this folder?' || lines[index] === 'Trust this repository?') { start = index; break; }
  }
  if (start < 0) return parseClippedTrust(lines);
  if (lines[start] !== 'Accessing workspace:') return parseCompactTrust(lines, start, lines[start] === 'Trust this repository?');
  const before = lines.slice(0, start).filter(Boolean);
  if (before.length && !rule.test(before.at(-1)!)) return;
  if (inTranscriptExample(before)) return;
  const section = lines.slice(start + 1).filter(Boolean);
  if (!onlyHints(section.at(-1) ?? '', 'Enter to confirm', 'Esc to cancel')) return;
  const cwd = section[0];
  // Never reconstruct a clipped/multiline/relative path. The backend compares
  // this exact observation with the session's validated directory aliases.
  if (!cwd || !isAbsolute(cwd)) return;
  const firstOption = section.findIndex(line => optionPattern.test(line));
  if (firstOption < 2) return;
  const body = section.slice(1, firstOption);
  // Order on screen: safety text, warnings, disclosure, [Files here can run code…] Security guide, repository.
  const reach = takeReach(body);
  if (reach === false || !takeSecurityGuide(body)) return;
  // Newer Claude Code names the settings and MCP files trust will load, after
  // any warnings and possibly wrapped. Shown verbatim and part of the signature.
  const disclosureStart = body.findIndex(line => /^Trusting this (?:folder|directory) loads /.test(line));
  const disclosure = disclosureStart >= 0 ? joined(body.splice(disclosureStart)) : undefined;
  if (disclosure !== undefined && !/^Trusting this (?:folder|directory) loads [^❯⏺●⎿⚠`]{1,600}\.$/u.test(disclosure)) return;
  const warningStart = body.findIndex(line => /^(?:⚠️?\s*)?This folder (?:pre-approves|adds|runs commands to mint|configures (?:hooks|plugins)|changes where memory)/u.test(line));
  const warnings = warningStart >= 0 ? body.splice(warningStart) : undefined;
  const explanation = joined(body);
  if (explanation !== safetyText && explanation !== homeSafetyText) return;
  const scope = explanation === homeSafetyText ? 'session' as const : 'unspecified' as const;
  if (warnings && !validWarnings(warnings)) return;
  const optionLines = section.slice(firstOption, -1);
  if (optionLines.length !== 2) return;
  const choices = optionLines.map(line => optionPattern.exec(line));
  if (choices.some(choice => !choice)) return;
  const acceptIndex = choices.findIndex(choice => choice![3].startsWith('Yes, I trust this '));
  const cancelIndex = choices.findIndex(choice => choice![3].startsWith('No, '));
  if (acceptIndex < 0 || cancelIndex < 0 || choices.filter(choice => !!choice![1]).length !== 1) return;
  const accept = choices[acceptIndex]!, cancel = choices[cancelIndex]!;
  if (!!accept[2] !== !!cancel[2]) return;
  // The repository's Yes comes with its block, and only with it.
  if (accept[3] === ACCEPT_REPOSITORY_COMPACT || !!reach !== (accept[3] === ACCEPT_REPOSITORY)) return;
  const acceptOrdinal = accept[2] ? Number(accept[2]) : undefined;
  const cancelOrdinal = cancel[2] ? Number(cancel[2]) : undefined;
  if (acceptOrdinal !== undefined && (!Number.isSafeInteger(acceptOrdinal) || !Number.isSafeInteger(cancelOrdinal)
    || acceptOrdinal < 1 || cancelOrdinal! < 1 || acceptOrdinal === cancelOrdinal)) return;
  const cancelDecision = cancel[3] === 'No, exit' ? 'exit' as const : 'continue' as const;
  const value = { cwd, scope, warnings, disclosure, ...(reach && { reach }), cancelDecision, acceptLabel: accept[3], cancelLabel: cancel[3], focused: accept[1] ? 'trust' as const : cancelDecision,
    acceptIndex, cancelIndex, acceptOrdinal, cancelOrdinal, confirmKey: 'Enter' as const, cancelKey: 'Escape' as const };
  return { ...value, signature: JSON.stringify(value) };
}

/** Claude Code 2.1.347 in a window too short for the whole prompt: its top scrolls away and "Folder: <cwd>"
 * follows the key hints; under about ten rows it offers no Yes at all (2.1.345 too, without that line,
 * so it is not recognized). Lectern never offers trust from it, as warnings may be out of sight: the
 * card explains and offers No. The visible end must still read as the prompt's: "Security guide" (after
 * "Files here can run code…"), maybe the repository block, the choices, the hints, the folder. */
function parseClippedTrust(lines: readonly string[]): DirectoryTrustDialog | undefined {
  const section = lines.filter(Boolean);
  const cwd = /^Folder: (.+)$/.exec(section.at(-1) ?? '')?.[1];
  if (!cwd || !isAbsolute(cwd) || !onlyHints(section.at(-2) ?? '', 'Enter to confirm', 'Esc to cancel')) return;
  let firstOption = section.length - 2;
  while (firstOption > 0 && optionPattern.test(section[firstOption - 1])) firstOption--;
  const choices = section.slice(firstOption, -2).map(line => optionPattern.exec(line)!);
  const body = section.slice(0, firstOption);
  if (!choices.length || choices.length > 2 || takeReach(body) === false) return;
  const guide = body.at(-1);
  if (guide !== SECURITY_GUIDE && guide !== `${FILES_RUN} ${SECURITY_GUIDE}` && guide !== COMPACT_FILES_RUN || inTranscriptExample(body)) return;
  const acceptIndex = choices.findIndex(choice => choice[3].startsWith('Yes, '));
  const cancelIndex = choices.findIndex(choice => choice[3] === 'No, exit');
  if (cancelIndex < 0 || choices.length !== (acceptIndex < 0 ? 1 : 2) || choices.some(choice => choice[2]) || choices.filter(choice => choice[1]).length !== 1) return;
  const value = { cwd, scope: 'unspecified' as const, blocked: 'window-too-short' as const, cancelDecision: 'exit' as const, acceptLabel: '', cancelLabel: 'No, exit',
    focused: choices[cancelIndex][1] ? 'exit' as const : 'trust' as const, acceptIndex, cancelIndex, confirmKey: 'Enter' as const, cancelKey: 'Escape' as const };
  return { ...value, signature: JSON.stringify(value) };
}

const BYPASS_TITLE = 'WARNING: Claude Code running in Bypass Permissions mode';
/** Its text, whitespace removed: a narrow pane wraps it anywhere, the link too. */
const bypassText = ('In Bypass Permissions mode, Claude Code will not ask for your approval before running potentially dangerous commands. ' +
  'This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged. ' +
  'By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode. https://code.claude.com/docs/en/security').replace(/\s+/g, '');

/** The consent Claude Code asks for the first time it starts with --dangerously-skip-permissions on a
 * machine, before anything else (2.1.300–2.1.341, the same text; 2.1.341 writes the keys' names in lower case):
 * "No, exit", focused at first, or "Yes, I accept" (unnumbered; Enter confirms, Esc exits as well). Accepting writes
 * `skipDangerousModePermissionPrompt` to the user's settings, and it is not asked again. */
export function parseBypassConsent(viewport: string): DirectoryTrustDialog | undefined {
  const lines = stripTerminalEscapes(viewport).split('\n').map(line => line.trim());
  while (lines.length && !lines.at(-1)) lines.pop();
  const start = lines.lastIndexOf(BYPASS_TITLE);
  if (start < 0) return;
  const before = lines.slice(0, start).filter(Boolean);
  if (before.length && !rule.test(before.at(-1)!)) return;
  if (inTranscriptExample(before)) return;
  const section = lines.slice(start + 1).filter(Boolean);
  if (section.length < 4 || !onlyHints(section.at(-1)!, 'Enter to confirm', 'Esc to cancel')) return;
  const choices = section.slice(-3, -1).map(line => /^(❯\s*)?(No, exit|Yes, I accept)$/.exec(line));
  if (choices[0]?.[2] !== 'No, exit' || choices[1]?.[2] !== 'Yes, I accept' || !!choices[0][1] === !!choices[1][1]) return;
  if (section.slice(0, -3).join('').replace(/\s+/g, '') !== bypassText) return;
  const value = { kind: 'bypass' as const, cwd: '', scope: 'unspecified' as const, cancelDecision: 'exit' as const, acceptLabel: 'Yes, I accept', cancelLabel: 'No, exit',
    focused: choices[1][1] ? 'trust' as const : 'exit' as const, acceptIndex: 1, cancelIndex: 0, confirmKey: 'Enter' as const, cancelKey: 'Escape' as const };
  return { ...value, signature: JSON.stringify(value) };
}
