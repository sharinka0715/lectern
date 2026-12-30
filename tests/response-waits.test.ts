import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';

// Process exit catches leaked timers, even when every response promise resolved.
test('mock streams release listeners and long timers on cancellation, release, timeout and close', () => {
  const fixture = new URL('../scripts/fixtures/response-waits.mjs', import.meta.url);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { EventEmitter } from 'node:events';
    import { responseGates, responseWait } from ${JSON.stringify(fixture.href)};
    const a = new EventEmitter(), b = new EventEmitter(), gates = responseGates();
    const wait = responseWait(a, 120_000);
    const one = gates.wait(a, 'same', 120_000), two = gates.wait(b, 'same', 120_000);
    a.destroyed = true;
    a.emit('close');
    await Promise.all([wait, one, responseWait(a, 120_000)]);
    assert.equal(gates.reached('same'), 2);
    assert.equal(a.listenerCount('close'), 0);
    assert.equal(b.listenerCount('close'), 1);
    gates.release('same');
    await two;
    await gates.wait(b, 'same', 120_000);
    await gates.wait(b, 'short', 1);
    assert.equal(b.listenerCount('close'), 0);
    const pending = gates.wait(b, 'end');
    gates.close();
    await pending;
    assert.equal(b.listenerCount('close'), 0);
    console.log('done');
  `], { encoding: 'utf8', timeout: 8_000 });
  assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  assert.equal(run.stdout.trim(), 'done');
});

test('the long-run gateway times compressed requests and preserves prompt precedence, step and media', async t => {
  const gateway = await startGateway({ profile: true });
  t.after(() => gateway.close());
  const typed = (text: string) => ({ role: 'user', parts: [{ text: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` }] });
  const note = (sender: string) => ({ role: 'user', parts: [{ text: `[Message] timestamp=now sender=${sender} content=task\n</SYSTEM_MESSAGE>` }] });
  const reply = { role: 'model', parts: [{ text: 'old' }] };
  const post = async (contents: unknown[]) => {
    const body = Buffer.from(JSON.stringify({ contents }));
    const compressed = gzipSync(body);
    const res = await fetch(`http://127.0.0.1:${gateway.port}/v1:streamGenerateContent`, {
      method: 'POST', body: new Uint8Array(compressed), headers: { 'content-encoding': 'gzip' },
    });
    assert.equal(res.status, 200);
    await res.text();
    const request = gateway.requests.at(-1)!;
    assert.ok(request.arrived! <= Date.parse(request.at));
    assert.equal(request.wireBytes, compressed.length);
    assert.equal(request.bodyBytes, body.length);
    return [request.request, request.step, request.media];
  };
  const latest = typed('长会话 🐾');
  const image = { ...latest, parts: [...latest.parts, { inlineData: { mimeType: 'image/png' } }] };
  const past = Array.from({ length: 3_000 }, () => [typed('old'), reply]).flat();
  assert.deepEqual(await post([...past, image, reply, note('child'), reply]), ['长会话 🐾', 2, ['image/png']]);
  assert.deepEqual(await post([note('child'), reply, note('system')]), ['task', 1, []]);
});
