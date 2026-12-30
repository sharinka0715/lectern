// How `npm run test:all` (scripts/test-all.mjs) splits its steps across CI jobs
// (`--shard i/n`) and which steps apply on which platform. Kept apart from the
// step list itself so adding, merging or renaming an e2e needs no change here:
// an unknown step costs `defaultSeconds` and runs on macOS and Linux.
// Importing this module runs nothing.
import { readFileSync } from 'node:fs';

/** Linux scheduling weights, in seconds. GitHub run 49518544399 (2026-12-15), with local Linux
 * medians for seven desktop steps that differed by >=10 s in all three 2026-12-30 runs.
 * Recalibrate using clean attempts in test-results/test-all/summary.json. The unit weight covers
 * the whole suite, each shard runs its share (unitPart). */
export const stepSeconds = {
  'activity-float-e2e': 5, 'agent-tabs-e2e': 27, 'agy-commands-e2e': 36, 'agy-composer-e2e': 13,
  'agy-gateway-effort-e2e': 20, 'agy-models-e2e': 19, 'agy-rewind-e2e': 45, 'agy-schedule-e2e': 10,
  'agy-transcript-e2e': 32, 'agy-ui-e2e': 102, 'agy-unread-e2e': 47, 'artifacts-ui-e2e': 41, 'attachment-thumbnail-e2e':
  6, 'attachment-ui-e2e': 15, 'background-work-e2e': 13, 'bang-command-e2e': 11, build: 1, 'cache-ttl-e2e': 22,
  'chat-image-thumbnail-e2e': 6, 'chat-tabs-e2e': 21, 'chat-tabs-reading-e2e': 11, 'codex-activity-e2e': 63,
  'codex-commands-e2e': 26, 'codex-composer-e2e': 10, 'codex-dialogs-e2e': 26, 'codex-display-e2e': 13,
  'codex-persistent-e2e': 20, 'codex-reads-e2e': 28, 'codex-settings-e2e': 22, 'codex-ui-e2e': 45, 'composer-chips-e2e':
  25, 'composer-completion-ui': 1, 'composer-focus-e2e': 33, 'content-fade-e2e': 56, 'context-menu-e2e': 8,
  'conversation-load-e2e': 26, 'conversation-progress-ui': 8, 'conversation-search-e2e': 14,
  'conversation-settings-e2e': 46, 'e2e': 51, 'file-index-e2e': 23, 'foreground-shell-e2e': 17, 'goal-status-ui-e2e':
  47, 'handoff-history-ui-e2e': 4, 'history-e2e': 4, 'history-images-e2e': 2, 'history-pagination-e2e': 17,
  'history-resume-bar-e2e': 38, 'host-check-e2e': 4, 'i18n-ui-e2e': 7, 'launch-options-e2e': 35, 'manual-ui-e2e': 11,
  'merged-sidebar-e2e': 19, 'native-dialog-ui-e2e': 11, 'permission-early-e2e': 11, 'permission-hooks-e2e': 26,
  'permission-ui-e2e': 23, 'pet-ui-e2e': 50, 'question-early-e2e': 12, 'question-early-hooks-e2e': 15,
  'question-ui-e2e': 8, 'quit-dialog-e2e': 40, 'release-notes-ui-e2e': 3, 'saved-history-ui-e2e': 15,
  'scroll-anchor-e2e': 9, 'session-rename-ui-e2e': 12, 'settings-e2e': 15, 'side-panel-e2e': 6, 'sidebar-folds-e2e': 6,
  'sidebar-layout-e2e': 30, 'sidebar-notifications-e2e': 33, 'sidebar-paging-e2e': 5, 'sidebar-pins-e2e': 14,
  'ssh-config-import-e2e': 3, 'ssh-login-ui-e2e': 26, 'ssh-persistence-ui-e2e': 2,
  'ssh-status-ui-e2e': 7, 'ssh-ui-e2e': 25, 'subagent-column-e2e': 29, 'task-column-e2e': 21, 'theme-ui-e2e': 25,
  'time-zone-e2e': 7, 'titlebar-ui-e2e': 13, 'tray-ui-e2e': 10, 'trust-ui-e2e': 9, 'turn-rail-e2e': 17, typecheck: 10,
  unit: 573, 'update-ui-e2e': 13, 'workbench-ui-e2e': 27,
  // New or reinstated steps. Linux desktop measurements with two workers, until the next CI calibration.
  'ssh-harness-e2e': 27, 'sidebar-split-e2e': 3, 'multi-window-chrome-e2e': 13, 'html-preview-e2e': 5,
  'flowchart-ui-e2e': 5, 'vscode-open-e2e': 10, 'usage-e2e': 3, 'native-branch-ui': 14, 'native-mode-matrix': 10, 'accounts-e2e': 24,
};
/** A step missing from the table (new or renamed) is assumed to take about the mean e2e time. */
export const defaultSeconds = 15;
/** Seconds per step on the macOS runner (macos-latest, CI run 49518544399, two steps at a time as CI runs them
 * there, `unit` alone), used there instead of `stepSeconds`; a step missing here falls back to `stepSeconds`. The unit
 * tests take about 3x Linux there (the real Antigravity and Codex CLI tests), the e2e about 1.5x. */
export const platformSeconds = {
  darwin: {
    'activity-float-e2e': 6, 'agent-tabs-e2e': 137, 'agy-commands-e2e': 51, 'agy-composer-e2e': 23,
    'agy-gateway-effort-e2e': 31, 'agy-models-e2e': 28, 'agy-rewind-e2e': 57, 'agy-schedule-e2e': 20,
    'agy-transcript-e2e': 89, 'agy-ui-e2e': 115, 'agy-unread-e2e': 32, 'artifacts-ui-e2e': 47, 'attachment-thumbnail-e2e':
    18, 'attachment-ui-e2e': 36, 'background-work-e2e': 53, 'bang-command-e2e': 34, build: 2, 'cache-ttl-e2e': 32,
    'chat-image-thumbnail-e2e': 16, 'chat-tabs-e2e': 26, 'chat-tabs-reading-e2e': 64, 'codex-activity-e2e': 47,
    'codex-commands-e2e': 53, 'codex-composer-e2e': 20, 'codex-dialogs-e2e': 42, 'codex-display-e2e': 23,
    'codex-persistent-e2e': 29, 'codex-reads-e2e': 43, 'codex-settings-e2e': 48, 'codex-ui-e2e': 76, 'composer-chips-e2e':
    38, 'composer-completion-ui': 3, 'composer-focus-e2e': 47, 'content-fade-e2e': 70, 'context-menu-e2e': 8,
    'conversation-load-e2e': 37, 'conversation-progress-ui': 9, 'conversation-search-e2e': 37,
    'conversation-settings-e2e': 64, 'e2e': 58, 'file-index-e2e': 34, 'foreground-shell-e2e': 31, 'goal-status-ui-e2e':
    56, 'handoff-history-ui-e2e': 10, 'history-e2e': 25, 'history-images-e2e': 10, 'history-pagination-e2e': 20,
    'history-resume-bar-e2e': 49, 'host-check-e2e': 18, 'i18n-ui-e2e': 21, 'launch-options-e2e': 59, 'manual-ui-e2e': 26,
    'merged-sidebar-e2e': 20, 'native-dialog-ui-e2e': 23, 'permission-early-e2e': 24, 'permission-hooks-e2e': 34,
    'permission-ui-e2e': 33, 'pet-ui-e2e': 78, 'question-early-e2e': 24, 'question-early-hooks-e2e': 35,
    'question-ui-e2e': 10, 'quit-dialog-e2e': 157, 'release-notes-ui-e2e': 10, 'saved-history-ui-e2e': 19,
    'scroll-anchor-e2e': 31, 'session-rename-ui-e2e': 19, 'settings-e2e': 17, 'side-panel-e2e': 8, 'sidebar-folds-e2e':
    12, 'sidebar-layout-e2e': 38, 'sidebar-notifications-e2e': 38, 'sidebar-paging-e2e': 7, 'sidebar-pins-e2e': 15,
    'ssh-config-import-e2e': 7, 'ssh-login-ui-e2e': 39, 'ssh-persistence-ui-e2e': 3,
    'ssh-status-ui-e2e': 12, 'ssh-ui-e2e': 35, 'subagent-column-e2e': 30, 'task-column-e2e': 43, 'theme-ui-e2e': 65,
    'time-zone-e2e': 8, 'titlebar-ui-e2e': 23, 'tray-ui-e2e': 21, 'trust-ui-e2e': 28, 'turn-rail-e2e': 45, unit: 1833,
    'update-ui-e2e': 16, 'workbench-ui-e2e': 24,
  },
};
/** Seconds per unit test file (names under tests/) by platform, from the unit log of the same CI run: the files taking
 * 3 s or more on either runner; any other file counts `unitFileDefault`. Used only to cut the unit tests into parts of
 * about the same time (unitPart). */
const unitFileSeconds = JSON.parse(readFileSync(new URL('./unit-file-seconds.json', import.meta.url), 'utf8'));
export const unitFileDefault = 0.5;
/** Part `index` (1-based) of `count` of the unit test files `files` (names under tests/): longest first, each to the
 * lightest part (ties to the lower part), so the same files always split the same. Files keep their order. */
export function unitPart(files, index, count, platform = process.platform) {
  const table = unitFileSeconds[platform] ?? unitFileSeconds.linux;
  const seconds = file => table[file] ?? unitFileSeconds.linux[file] ?? unitFileDefault;
  const loads = Array(count).fill(0), owner = new Map();
  const ranked = files.map((file, order) => ({ file, order })).sort((a, b) => seconds(b.file) - seconds(a.file) || a.order - b.order);
  for (const { file } of ranked) {
    const lightest = loads.indexOf(Math.min(...loads));
    owner.set(file, lightest);
    loads[lightest] += seconds(file);
  }
  return files.filter(file => owner.get(file) === index - 1);
}

/** Steps every shard runs (the e2e need dist/); all others go to exactly one shard. */
export const everyShard = new Set(['build']);

/** With --jobs, steps that use the system clipboard (one per desktop session, also under
 * Xvfb) never run beside each other. A synthetic ClipboardEvent, a replaced
 * IPC handler, or an in-process clipboard stub doesn't touch the OS clipboard. */
export const oneAtATime = new Set([
  'e2e', 'artifacts-ui-e2e', 'flowchart-ui-e2e', 'context-menu-e2e', 'attachment-ui-e2e',
  'composer-chips-e2e', 'saved-history-ui-e2e', 'bang-command-e2e',
]);

/** With --jobs, steps that run with nothing beside them, after the others (one after another,
 * so no job idles waiting for them). Next to another step on the 3-core macOS runner these failed: the unit tests
 * drive tmux and mock TUIs that redraw every 40–250 ms (screen guards refused), the real CLI
 * did not take the answer of a permission or billing-notice card, the resume bar's layout
 * measurements moved, and the 120,000-file index missed its time limits. The content fade
 * test measures individual animation frames and also needs an uncontended display on Linux. */
export const runsAlone = new Set(['unit', 'content-fade-e2e', 'history-resume-bar-e2e', 'permission-ui-e2e', 'permission-hooks-e2e', 'native-dialog-ui-e2e', 'file-index-e2e']);

/** Steps that do not apply on macOS or Linux, each with its reason. */
const skipped = { darwin: {}, linux: {} };

/** Why `step` does not run on `platform` (undefined when it does). */
export function skipReason(platform, step) {
  return skipped[platform]?.[step];
}

/** The steps of shard `index` (1-based) of `count`: `everyShard` steps in every shard, and `unit` too (each shard runs
 * its part of the unit tests, unitPart: a `count`th of their time); the rest split greedily by `stepSeconds` (longest
 * first, each to the currently lightest shard, ties to the lower shard), so the same step list and --jobs always give
 * the same split. With `jobs` steps at a time a step counts 1/jobs of its time, except those in `alone`. Steps keep
 * their order within a shard. Returns the steps and the shard's estimated seconds. */
export function shardOf(names, index, count, jobs = 1, alone = runsAlone, platform = process.platform) {
  const seconds = name => (platformSeconds[platform]?.[name] ?? stepSeconds[name] ?? defaultSeconds) / (alone.has(name) ? 1 : jobs);
  const inEach = name => everyShard.has(name) || name === 'unit';
  const loads = Array(count).fill(names.includes('unit') ? seconds('unit') / count : 0);
  const owner = new Map();
  const shared = names.filter(name => everyShard.has(name));
  const ranked = names.filter(name => !inEach(name))
    .map((name, order) => ({ name, order })).sort((a, b) => seconds(b.name) - seconds(a.name) || a.order - b.order);
  for (const { name } of ranked) {
    const lightest = loads.indexOf(Math.min(...loads));
    owner.set(name, lightest);
    loads[lightest] += seconds(name);
  }
  const steps = names.filter(name => inEach(name) || owner.get(name) === index - 1);
  const shardSeconds = loads[index - 1] + shared.reduce((sum, name) => sum + seconds(name), 0);
  return { steps, seconds: shardSeconds };
}

/** Pick an eligible step without launching a child. A failed build blocks its
 * dependants, but typecheck and unit are still valuable. End each parallel run
 * with the timing-sensitive steps, exclusively. */
export function nextStep(pending, busy, jobs, build) {
  if (busy.length >= jobs || busy.some(step => runsAlone.has(step.name))) return;
  const eligible = pending.filter(step => !step.e2e || build === 'passed');
  const together = eligible.filter(step => jobs === 1 || !runsAlone.has(step.name));
  if (!together.length) return busy.length ? undefined : eligible[0];
  const clipboardBusy = busy.some(step => oneAtATime.has(step.name));
  return together.find(step => !clipboardBusy || !oneAtATime.has(step.name));
}
