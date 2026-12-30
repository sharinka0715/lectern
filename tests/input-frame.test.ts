import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { inputFrame, inputPaneMatches } from '../src/backend/input-frame';
import { quoteShell as q, type Transport } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';

const workspace: Workspace = { kind: 'local', id: 'frame', cwd: '/tmp', name: 'frame' };
const session = '0f3c2a64-5d1e-4c8b-9a7f-2b6e1d0c9a31';
const row = (pane: string, id: string) => [pane, '17', '/tmp/a b', 'tmux', 'agy', '0', id].join('|~lectern~|');

test('one shell invocation captures only the checked pane, preserving other rows, ANSI, Unicode and final newlines',
  { skip: process.platform === 'win32' }, async () => {
    let calls = 0, captures = 0;
    const transport = { run: async (_ws: Workspace, script: string) => {
      calls++;
      const stdout = execFileSync('sh', ['-c', script]);
      if (stdout.includes('目标')) captures++;
      return { stdout };
    } } as unknown as Transport;
    const rows = [row('%1', 'other'), row('%12', session.toUpperCase()), row('%3', 'third')].join('\n');
    const probe = `printf '%s\\n' ${q(rows)}`, capture = `printf '\\033[32m目标 %s\\n\\n'`;
    const check = (seen: string) => { assert.equal(seen, rows); return { id: '%12' }; };
    const result = await inputFrame(transport, workspace, session, 'frame', probe, capture, check);
    assert.deepEqual(result, { pane: { id: '%12' }, frame: '\x1b[32m目标 %12\n\n' });
    assert.equal(calls, 1);
    const expected = { paneId: '%12', pid: 17 };
    assert.deepEqual(await inputFrame(transport, workspace, session, 'frame', probe, capture, check, expected), result);
    assert.equal(captures, 2);
    await assert.rejects(inputFrame(transport, workspace, session, 'frame', probe, capture, check, { ...expected, paneId: '%3' }));
    await assert.rejects(inputFrame(transport, workspace, session, 'frame', probe, capture, check, { ...expected, pid: 18 }));
    await assert.rejects(inputFrame(transport, workspace, 'missing', 'frame', probe, capture, check));
    assert.equal(captures, 2, 'never captured an unrelated pane while checking the binding');
  });

test('a truncated probe or changed target cannot supply an input frame', async () => {
  for (const broken of ['rows', 'rows\0%7', 'rows\0%72\0draft']) {
    const transport = { run: async () => ({ stdout: Buffer.from(broken) }) } as unknown as Transport;
    await assert.rejects(inputFrame(transport, workspace, session, 'frame', '', '', () => ({ id: '%7' })));
  }
});

test('submission requires the same managed process and a complete pane row on the target',
  { skip: process.platform === 'win32' }, () => {
    const expected = { id: '%7', pid: 17, command: '/opt/test programs/codex', sessionId: session };
    const values = ['%7', '17', '/tmp', 'lectern-codex-session', expected.command, '0', session.toUpperCase(),
      '', '/tmp', '120', '50', '1', '1', '1', '', '', 'title'];
    const row = (fields: string[]) => fields.join('|~lectern~|');
    const submit = (rows: string) => {
      const guard = inputPaneMatches(`printf '%s\\n' ${q(rows)}`, expected, 'codex');
      return execFileSync('sh', ['-c', `${guard} && printf Enter || printf refused`], { encoding: 'utf8' });
    };
    assert.equal(submit(row(values)), 'Enter');
    for (const [i, value] of [[0, '%5'], [1, '171'], [4, 'node'], [5, '1'], [6, 'unknown']] as const) {
      const modified = [...values];
      modified[i] = value;
      assert.equal(submit(row(modified)), 'refused');
      assert.equal(submit(row(modified) + '\n' + row(values)), i === 6 ? 'Enter' : 'refused');
    }
    assert.equal(submit(row(values.slice(0, -1))), 'refused');
    assert.equal(submit(''), 'refused');
    assert.throws(() => inputPaneMatches('true', { ...expected, sessionId: undefined }, 'codex'));
  });
