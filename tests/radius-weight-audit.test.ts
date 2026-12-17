import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// UI v2, C16: corners and weights come from the :root tokens (--r-xs … --r-full, --fw-regular … --fw-bold), so the
// same kind of element has the same corner and Latin text is as heavy as the bundled Chinese font's three weights.
// 50%, 0 and inherit are no corner sizes. Covers the side bar, menus, panels and dialogs package (C); the other
// packages' files join the lists as they finish theirs.
const renderer = new URL('../src/renderer/', import.meta.url);
const files = ['activity-bar.css', 'machine-tree.css', 'workbench.css', 'settings-pane.css', 'usage-pane.css', 'context-menu.css', 'task-column.css', 'artifacts.css',
  'theme/theme.css', 'quit-dialog.css', 'ssh-login.css', 'host-tools.css', 'pet-settings.css', 'workspace-directory-picker.css',
  'panel-entrance.css', 'tooltip.css', 'side-panel.css', 'file-tree.css'];
/** Corners only: the hover card keeps its look, weights included (spec 4.4). */
const radiusOnly = new Set(['tooltip.css']);
/** The package's sections of styles.css, by their ───────── headings, and the rules after .machine-prompt. */
const sections = ['Rail (sidebar)', 'Empty states', 'Bind / help', 'History import', 'Diagnostics', 'Release notes'];

function styleSections(css: string) {
  const heads = [...css.matchAll(/\/\* ─+ (.+?) ─+ \*\//g)];
  const parts = heads.flatMap((head, index) => {
    if (!sections.includes(head[1])) return [];
    let end = heads[index + 1]?.index ?? css.length;
    if (head[1] === 'Release notes') end = css.indexOf('.message-interrupted', head.index);
    return [css.slice(head.index, end)];
  });
  return [...parts, css.slice(css.indexOf('.welcome-folder-switch {'))];
}

function failures(name: string, css: string, weights: boolean) {
  const found: string[] = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, value] of plain.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)/g)) {
    const corners = value.trim().split(/[\s/]+/);
    if (!corners.every(corner => /^(?:var\(--r-[\w-]+\)|0|50%|inherit)$/.test(corner))) found.push(`${name}: border-radius: ${value.trim()}`);
  }
  if (weights) for (const [declaration] of plain.matchAll(/font(?:-weight)?\s*:\s*[^;}]*\b\d{3}\b[^;}]*/g))
    if (/font-weight|^font\s*:\s*\d{3}\b/.test(declaration)) found.push(`${name}: ${declaration.trim()}`);
  return found;
}

test('the C package\'s corners and weights are tokens', () => {
  const found = files.flatMap(file => failures(file, readFileSync(new URL(file, renderer), 'utf8'), !radiusOnly.has(file)));
  const styles = readFileSync(new URL('styles.css', renderer), 'utf8');
  const parts = styleSections(styles);
  assert.equal(parts.length, sections.length + 1, 'every section is found');
  for (const part of parts) found.push(...failures('styles.css', part, true));
  assert.deepEqual(found, []);
});

test('the audit sees pixel corners and numeric weights', () => {
  assert.deepEqual(failures('x', '.a { border-radius: 7px; font-weight: 560; }', true),
    ['x: border-radius: 7px', 'x: font-weight: 560']);
  assert.deepEqual(failures('x', '.a { border-radius: 0 0 var(--r-sm) 50%; font: 600 1rem/1 sans; }', true), ['x: font: 600 1rem/1 sans']);
  assert.deepEqual(failures('x', '.a { border-radius: var(--r-md); font-weight: var(--fw-bold); } /* radius: 9px */', true), []);
});
