// A real Codex CLI (sandbox CODEX_HOME, loopback fake service, private tmux) filled the way Lectern's box sends: images
// its text @-mentions attached by their paths first (one with a space), an image Codex cannot take refused with the box
// left clean, @ file mentions and a $skill as text, the "$" list's skills read without a model request. Then the
// images again with every target command 250 ms late, as over SSH. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { MessageDisplay } from '../src/core/message-display';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

const ROUND_TRIP_MS = 250;
const PNG = readFileSync(new URL('../docs/images/chat-en.png', import.meta.url));
const TINY = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function harness(world: Awaited<ReturnType<typeof codexWorld>>, transport: Transport, label: string, id: string) {
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), world.sandbox.binary);
  const workspace: Workspace = { id, name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (session: string): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, session);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const idle = (session: string) => until(async () => { const result = await read(session); return result.active && codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.busy ? result : undefined; }, 'an idle box', 60_000);
  const start = async () => { const { id: session } = await backend.createSession(workspace); display = new MessageDisplay(session); await idle(session); return session; };
  /** A reply came after the prompt `text` (as read back from the rollout). */
  const replied = (session: string, text: string) => until(async () => {
    await read(session);
    const all = display.getMessages();
    let at = all.length - 1;
    while (at >= 0 && !(all[at].role === 'user' && all[at].text === text)) at--;
    return at >= 0 && all.slice(at + 1).some(message => message.role === 'assistant' && message.source === 'jsonl' && message.text.startsWith('REPLY to:')) || undefined;
  }, `the reply to ${text}`, 60_000);
  return { backend, workspace, read, idle, start, replied, messages: () => display.getMessages() };
}
/** The last main request's last prompt: its text parts and how many images. */
function lastPrompt(world: Awaited<ReturnType<typeof codexWorld>>) {
  const request = world.fake.requests.filter(entry => entry.kind === 'main').at(-1)!;
  const users = (request.body.input as { role?: string; content?: { type: string; text?: string }[] }[]).filter(entry => entry.role === 'user');
  const content = users.at(-1)?.content ?? [];
  return { texts: content.filter(part => part.type === 'input_text').map(part => part.text ?? ''), images: content.filter(part => part.type === 'input_image').length,
    all: users.flatMap(entry => entry.content ?? []).map(part => part.text ?? '') };
}

test('codex composer: images by their paths, a refused image, @ mentions and a $skill, the "$" list', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxcomposer' });
  const transport = new Transport(undefined, {});
  const { work, home, codexHome } = world.sandbox;
  writeFileSync(path.join(work, 'shot one.png'), PNG);
  writeFileSync(path.join(work, 'tiny.png'), TINY);
  writeFileSync(path.join(work, 'README.md'), '# readme\n');
  const skill = (dir: string, name: string) => { mkdirSync(path.join(dir, name), { recursive: true }); writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: A test skill\n---\nDo ${name}.\n`); };
  skill(path.join(work, '.agents', 'skills'), 'proj-skill');
  skill(path.join(home, '.agents', 'skills'), 'user-skill');
  skill(path.join(codexHome, 'skills'), 'home-skill');
  const { backend, workspace, read, idle, start, replied, messages } = harness(world, transport, 'cxcomposer', 'codex-composer');
  try {
    const id = await start();
    // Two images the text mentions (one with a space): both reach the model as images, the mentions stay in the text.
    const text = 'compare @"shot one.png" and @tiny.png\nsecond line';
    await backend.sendMessage(workspace, id, text);
    await replied(id, text);
    const sent = lastPrompt(world);
    assert.equal(sent.images, 2);
    assert.equal(sent.texts.at(-1), `[Image #1] [Image #2] ${text}`);
    // Read back: the prompt as sent (claims Lectern's bubble), no image a second time.
    const prompt = messages().filter(message => message.role === 'user').at(-1)!;
    assert.equal(prompt.text, text);
    assert.equal(prompt.attachments?.length ?? 0, 0);
    // An image Codex keeps as text (no such file): said, nothing sent, the box empty again.
    await idle(id);
    const requests = world.fake.requests.length;
    await assert.rejects(backend.sendMessage(workspace, id, 'see @tiny.png and @missing.png'), /missing\.png/);
    const after = await idle(id);
    assert.equal(codexRead(after)?.screen.composer?.empty, true);
    assert.equal(world.fake.requests.length, requests);
    // @ file mentions are text (Codex's own @ list puts paths so); one at the end gets the space that closes the list.
    await backend.sendMessage(workspace, id, 'read @README.md then @README.md');
    await replied(id, 'read @README.md then @README.md');
    assert.deepEqual([lastPrompt(world).texts.at(-1), lastPrompt(world).images], ['read @README.md then @README.md', 0]);
    // A $skill in the text: Codex hands the model the skill, the prompt reads as typed.
    await idle(id);
    await backend.sendMessage(workspace, id, 'use $proj-skill');
    await replied(id, 'use $proj-skill');
    assert.ok(lastPrompt(world).all.some(part => part.startsWith('<skill>\n<name>proj-skill</name>')), JSON.stringify(lastPrompt(world).all.map(part => part.slice(0, 40))));
    assert.equal(messages().filter(message => message.role === 'user').at(-1)?.text, 'use $proj-skill');
    // The "$" list: Codex's own reading of the folder's skills, without a request to the model service.
    const before = { requests: world.fake.requests.length, others: world.fake.others.length };
    const skills = await backend.skillCatalog(workspace);
    assert.deepEqual(Object.fromEntries(skills.filter(item => !['imagegen', 'openai-docs', 'skill-creator', 'skill-installer'].includes(item.value)).map(item => [item.value, item.source])),
      { 'proj-skill': 'project', 'user-skill': 'user', 'home-skill': 'user' });
    assert.ok(skills.some(item => item.value === 'skill-creator' && item.source === 'builtin'), JSON.stringify(skills));
    assert.deepEqual({ requests: world.fake.requests.length, others: world.fake.others.length }, before);
    // Every prompt went in once.
    assert.deepEqual(messages().filter(message => message.role === 'user' && message.source === 'jsonl').map(message => message.text),
      [text, 'read @README.md then @README.md', 'use $proj-skill']);
    await read(id);
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex composer over a slow link: the images and the text go in once each', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxcomposerslow' });
  const transport = new Transport(undefined, {});
  const slow = new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => { await new Promise(resolve => setTimeout(resolve, ROUND_TRIP_MS)); return target.run(...args); }
    : Reflect.get(target, key) });
  writeFileSync(path.join(world.sandbox.work, 'shot one.png'), PNG);
  writeFileSync(path.join(world.sandbox.work, 'tiny.png'), TINY);
  const { backend, workspace, idle, start, replied, messages } = harness(world, slow, 'cxcomposerslow', 'codex-composer-slow');
  try {
    const id = await start();
    const began = Date.now();
    await backend.sendMessage(workspace, id, 'slow @"shot one.png" @tiny.png');
    const took = Date.now() - began;
    await replied(id, 'slow @"shot one.png" @tiny.png');
    assert.equal(lastPrompt(world).images, 2);
    await assert.rejects(backend.sendMessage(workspace, id, 'and @gone.png'), /gone\.png/);
    assert.equal(codexRead(await idle(id))?.screen.composer?.empty, true);
    await backend.sendMessage(workspace, id, 'after the refused one');
    await replied(id, 'after the refused one');
    assert.deepEqual(messages().filter(message => message.role === 'user' && message.source === 'jsonl').map(message => message.text),
      ['slow @"shot one.png" @tiny.png', 'after the refused one']);
    console.log(`two images and a text over a 250 ms link: ${took} ms`);
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});
