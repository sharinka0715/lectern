// Codex CLI's input box as Lectern fills it: images attached by pasting their paths alone (codex/attachments.ts), the
// prompt read back without Codex's "[Image #N]" placeholders and without the images a second time. Screens from
// codex-cli 0.177.3 in the sandbox (tests/fixtures/codex/screens/images-*.txt, image-refused).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { codexImageMentions, codexPastedPath, imageOutcome, imagesAttached, mentionsShowImages, promptText, withoutImages } from '../src/codex/attachments';
import { codexBoxRefusal, codexPasteLanded, codexPasteText } from '../src/codex/send';
import { translateLines } from '../src/codex/transcript';
import { project } from './helpers/codex-fixtures';

const capture = (name: string, styled = true) => readFileSync(new URL(`./fixtures/codex/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');

test('codex images: the mentioned images, their pasted paths, and the box once Codex attached them', () => {
  const text = 'compare @"shot one.png" and @shot.png with @notes.txt, @/abs/b.JPG and @~/c.webp\nsecond line';
  assert.deepEqual(codexImageMentions(text, '/home/user/project'),
    ['/home/user/project/shot one.png', '/home/user/project/shot.png', '/abs/b.JPG', '~/c.webp']);
  assert.equal(codexPastedPath('/home/user/project/shot one.png'), '/home/user/project/shot\\ one.png');
  for (const styled of [true, false]) {
    const frame = capture('images-text', styled), box = parseCodexScreen(frame).composer!;
    assert.equal(box.images, 2);
    assert.equal(withoutImages(box.text), 'compare @"shot one.png" and @shot.png\nsecond line');
    // The text pasted after the images landed; the box is no stranger's draft for this message.
    assert.equal(codexPasteLanded(box, codexPasteText('compare @"shot one.png" and @shot.png\nsecond line')), true);
    assert.equal(codexPasteLanded(box, codexPasteText('compare @"shot one.png"')), false);
    assert.equal(imageOutcome(frame, 2), 'refused', 'text after the images is not an attach of one more');
  }
  // Only the images: what attachImages waits for, and what the text's paste is bound to.
  const only = capture('images-text').replace(/ compare @"shot one\.png" and @shot\.png/u, '').replace(/\n {2}second line/u, '');
  assert.equal(imageOutcome(only, 2), 'attached');
  assert.equal(imageOutcome(only, 3), 'pending');
  assert.equal(imagesAttached(parseCodexScreen(only).composer, 2), true);
  assert.equal(codexBoxRefusal(parseCodexScreen(only), 2), undefined);
  assert.equal(codexBoxRefusal(parseCodexScreen(only), 1), 'draft', 'one image more than Lectern attached is a draft');
  assert.equal(codexBoxRefusal(parseCodexScreen(only)), 'draft');
  // A path Codex kept as text (not an image, a model without images, still starting): refused; after Ctrl+U and
  // Backspace the box is empty again, the attached images gone too.
  assert.equal(imageOutcome(capture('image-refused'), 1), 'refused');
  assert.equal(parseCodexScreen(capture('images-erased')).composer?.empty, true);
  assert.equal(imageOutcome(capture('images-erased'), 1), 'pending');
});

const R = '01a26950-0000-7000-8000-000000000001', T = '01a26950-0000-7000-8000-0000000000aa';
const envelope = (ordinal: number, type: string, payload: object) => JSON.stringify({ timestamp: `2026-12-12T09:00:${String(ordinal).padStart(2, '0')}.000Z`, ordinal, type, payload });
const item = (ordinal: number, value: object) => envelope(ordinal, 'event_msg', { type: 'item_completed', thread_id: R, turn_id: T, item: value, completed_at_ms: 1797066000000 + ordinal });
const turn = (body: string[]) => [envelope(0, 'session_meta', { id: R, history_mode: 'paginated' }),
  envelope(1, 'event_msg', { type: 'task_started', turn_id: T, turn_attribution: { turn_id: T, turn_trigger: 'user' } }), ...body,
  envelope(90, 'event_msg', { type: 'task_complete', turn_id: T, duration_ms: 1500, last_agent_message: 'ok' })];
function shown(lines: string[]) {
  let at = 0;
  const source = lines.map(text => { const line = { text, offset: at }; at += Buffer.byteLength(text) + 1; return line; });
  return project(translateLines(source, { rollout: R, sessionId: R, cwd: '/home/user/project' }), R);
}
/** A prompt as Codex 0.177.3 writes it with two images pasted before its text (probe-image2.mjs). */
const imagePrompt = (text: string) => [
  envelope(2, 'response_item', { type: 'message', role: 'user', content: [
    { type: 'input_text', text: '<image name=[Image #1] path="/tmp/codex-clipboard-a.png">' }, { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' }, { type: 'input_text', text: '</image>' },
    { type: 'input_text', text: '<image name=[Image #2] path="/tmp/codex-clipboard-b.png">' }, { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgp=' }, { type: 'input_text', text: '</image>' },
    { type: 'input_text', text: `[Image #1] [Image #2] ${text}` }] }),
  item(3, { type: 'UserMessage', id: 'u1', content: [{ type: 'local_image', path: '/tmp/codex-clipboard-a.png' }, { type: 'local_image', path: '/tmp/codex-clipboard-b.png' },
    { type: 'text', text: `[Image #1] [Image #2] ${text}`, text_elements: [{ byte_range: { start: 0, end: 10 }, placeholder: '[Image #1]' }, { byte_range: { start: 11, end: 21 }, placeholder: '[Image #2]' }] }] }),
  item(4, { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'two pictures' }], phase: 'final_answer' }),
];

test('codex images: the prompt reads as sent (no placeholders); images its mentions name show through them, others as images', () => {
  assert.equal(promptText('[Image #1] [Image #2] compare them', [{ byte_range: { start: 0, end: 10 }, placeholder: '[Image #1]' }, { byte_range: { start: 11, end: 21 }, placeholder: '[Image #2]' }]), 'compare them');
  assert.equal(promptText('see [Image #1] here', [{ byte_range: { start: 4, end: 14 }, placeholder: '[Image #1]' }]), 'see here');
  assert.equal(promptText('日本 [Image #1] x', [{ byte_range: { start: 7, end: 17 }, placeholder: '[Image #1]' }]), '日本 x', 'byte ranges, not characters');
  assert.equal(promptText('[Image #1] kept', [{ byte_range: { start: 0, end: 99 }, placeholder: '[Image #1]' }]), '[Image #1] kept', 'a range past the text: as written');
  assert.equal(promptText('[Pasted Content 1200 chars]', [{ byte_range: { start: 0, end: 27 }, placeholder: '[Pasted Content 1200 chars]' }]), '[Pasted Content 1200 chars]');
  assert.equal(mentionsShowImages('compare @a.png and @b.png', 2), true);
  assert.equal(mentionsShowImages('compare them', 2), false);
  assert.equal(mentionsShowImages('compare @a.png', 2), false);
  // Lectern sent it with the images for its two mentions: the text as typed, no image a second time.
  const sent = shown(turn(imagePrompt('compare @"shot one.png" and @shot.png\nsecond line')));
  const prompt = sent.find(message => message.role === 'user')!;
  assert.equal(prompt.text, 'compare @"shot one.png" and @shot.png\nsecond line');
  assert.equal(prompt.attachments?.length ?? 0, 0);
  // Attached in the terminal (no mentions): the images show with the prompt, its text without the placeholders.
  const terminal = shown(turn(imagePrompt('what are these')));
  const own = terminal.find(message => message.role === 'user')!;
  assert.equal(own.text, 'what are these');
  assert.equal(own.attachments?.length, 2);
});
