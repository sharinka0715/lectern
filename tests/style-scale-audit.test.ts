import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// UI v2, C16: corners come from the seven --r-* tokens and weights from the four --fw-* ones (styles.css :root).
// Each package adds its own stylesheets and styles.css sections here as it finishes its share; once all three
// have, this checks every stylesheet. Allowed besides the tokens: 0, 50% (dots), inherit; weights as keywords.
const renderer = new URL('../src/renderer/', import.meta.url);
const scope = {
  // B package (the conversation and the input area).
  files: ['activity-float.css', 'activity.css', 'question-card.css', 'turn-progress.css', 'turn-controls.css', 'conversation-search.css',
    'composer-completion.css', 'reply-activities.css', 'conversation-tasks.css', 'transcript-load.css', 'turn-rail.css', 'attachment-cards.css',
    'btw-panel.css', 'goal-status.css', 'shell-run.css', 'edit-diff.css', 'answered-question.css', 'entrance.css',
    // UI v3: the right panel (B).
    'side-panel.css', 'file-tree.css'],
  sections: ['Transcript', 'Messages', 'Markdown', 'Tool calls', 'Composer', 'Terminal', 'Directory trust', 'Session settings & telemetry', 'Responsive',
    // UI v3, V01: the dialogs, fields, buttons and banners (Shell, Main pane and Motion are left for V24).
    'Dialogs', 'Forms', 'Buttons', 'Banners'],
};

const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
const radius = /border(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;}]*)/g;
const weight = /font-weight\s*:\s*([^;}]*)|(?<![\w-])font\s*:\s*(\d{3})\b/g;

function failures(name: string, css: string, firstLine = 1): string[] {
  const found: string[] = [];
  withoutComments(css).split('\n').forEach((line, index) => {
    for (const match of line.matchAll(radius)) if (/\d(?:\.\d+)?px/.test(match[1])) found.push(`${name}:${firstLine + index}: border-radius ${match[1].trim()}`);
    for (const match of line.matchAll(weight)) if (match[2] || /\d/.test(match[1] ?? '')) found.push(`${name}:${firstLine + index}: font-weight ${(match[1] ?? match[2]).trim()}`);
  });
  return found;
}

/** styles.css's sections by their `/* ───────── Name ───────── *\/` headings, with the line each starts on. */
function sections(css: string) {
  const marks = [...css.matchAll(/\/\* ───────── (.+?) ───────── \*\//g)];
  return marks.map((mark, index) => ({ name: mark[1], line: css.slice(0, mark.index).split('\n').length,
    text: css.slice(mark.index, marks[index + 1]?.index ?? css.length) }));
}

test('stylesheets take corner radii and font weights from the scale tokens', () => {
  const found = scope.files.flatMap(file => failures(file, readFileSync(new URL(file, renderer), 'utf8')));
  const styles = sections(readFileSync(new URL('styles.css', renderer), 'utf8'));
  for (const name of scope.sections) {
    const section = styles.find(item => item.name === name);
    assert.ok(section, `styles.css has a ${name} section`);
    found.push(...failures(`styles.css (${name})`, section.text, section.line));
  }
  assert.deepEqual(found, []);
});
