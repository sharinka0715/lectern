// A real agy (sandbox HOME, loopback fake gateway, private tmux) started with AGY_CLI_AUTO_COMPACT_OVERRIDE: Lectern
// reads it from agy's environment and shows that threshold; without it, agy's value for the model. Skipped where agy
// is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();

test('agy compact threshold: AGY_CLI_AUTO_COMPACT_OVERRIDE from its environment', { skip: !agy && 'agy is not installed', timeout: 180000 }, async () => {
  const gateway = await startGateway({ plans: {}, modelIds: ['gemini-4-carbon'] });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const env = { ...sandbox.env, AGY_CLI_AUTO_COMPACT_OVERRIDE: '300K' };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const tmux = isolateTmux('agycompact');
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', 'agycompact', ...args].map(q).join(' '), 'agycompact', agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-folder', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  const threshold = async (id: string) => {
    for (const end = Date.now() + 60000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 300))) {
      const line = (await backend.readSession(workspace, id)).statusLine;
      if (line?.compactThreshold) return line.compactThreshold;
    }
    throw new Error('no status line with a threshold');
  };
  try {
    const created = await backend.createSession(workspace);
    await backend.sendMessage(workspace, created.id, 'hello').catch(async () => {
      await new Promise(resolve => setTimeout(resolve, 3000));
      await backend.sendMessage(workspace, created.id, 'hello');
    });
    assert.deepEqual(await threshold(created.id), { tokens: 300000, source: 'override', override: '300K' });
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
