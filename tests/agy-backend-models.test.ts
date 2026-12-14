// A real agy signed in with Application Default Credentials (sandbox HOME, a fake service account and Vertex AI
// behind the loopback gateway, private tmux): the model list with efforts, a new chat on a chosen model and effort,
// switching both while it runs, and the new defaults agy saves. Skipped where agy or openssl is missing.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolateTmux } from './helpers/private-tmux';
import { ROUND_TRIP_MS, slowLink } from './helpers/slow-link';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { decodeAgyStatus, readAgyStatusSample } from '../src/agy/status-line';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer, vertexCertificates } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const openssl = (() => { try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 20000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

for (const latency of [0, ROUND_TRIP_MS]) test(`agy models and efforts: a signed-in account (ADC)${latency ? `, ${latency} ms before each command as over SSH` : ''}`, { skip: (!agy && 'agy is not installed') || (!openssl && 'openssl is missing'), timeout: 240000 }, async () => {
  const certificateDir = mkdtempSync(join(tmpdir(), 'lectern-agy-ca-')), certificates = vertexCertificates(certificateDir);
  const gateway = await startGateway({ tls: certificates });
  const sandbox = agySandbox({ gatewayPort: gateway.port, adc: { ca: certificates.ca } });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agymodelslag' : 'agymodels';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(slowLink(transport, latency), (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  // The Orchestrator's roles as agy saves them from its /model panel (which this sign-in doesn't show).
  const settingsFile = join(sandbox.state, 'settings.json'), roles = { planner: 'Gemini 4 Neon (High)', executor: 'Gemini 3.5 Flash (Low)' };
  writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(readFileSync(settingsFile, 'utf8')), orchestrator: roles }, null, 2));
  const workspace: Workspace = { id: 'agy-adc', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  const status = async (id: string) => (await backend.readSession(workspace, id)).statusLine;
  try {
    const catalog = await backend.modelCatalog(workspace);
    // Signed in, not through a gateway: efforts switch mid-conversation (/effort), not at launch only.
    assert.equal(catalog.gateway, undefined);
    const neon = catalog.models.find(row => row.value === 'gemini-4-neon');
    assert.deepEqual(neon && [neon.label, neon.efforts], ['Gemini 4 Neon', ['low', 'medium', 'high', 'xhigh']]);
    assert.ok(catalog.defaults.settingModel && catalog.defaults.effort, JSON.stringify(catalog.defaults));
    // A new chat on a chosen model and effort: agy starts on that variant, before anything is sent. agy 1.5.30 refuses
    // --model and --effort while it starts ("failed to apply model override", its models not read yet; on a Google
    // account it then runs the saved default): the launch names the variant as its own `model` setting instead. The
    // sign-in's model catalog arrives after agy has started, as a Google account's does.
    gateway.setCatalogDelay(3000);
    const created = await backend.createSession(workspace, undefined, { model: 'gemini-4-neon', effort: 'high' });
    const id = created.id;
    const sample = async () => decodeAgyStatus((await transport.run(workspace, readAgyStatusSample(created.paneId!, socket))).stdout.toString('ascii').replace(/\0$/, ''));
    assert.equal((await until(async () => (await sample())?.modelName, 'the model agy reports')), 'Gemini 4 Neon (High)');
    const refused = () => readdirSync(join(sandbox.state, 'log')).filter(name => readFileSync(join(sandbox.state, 'log', name), 'utf8').includes('failed to apply model override'));
    assert.deepEqual(refused(), []);
    gateway.setCatalogDelay(0);
    // Only this conversation's: agy's default for new sessions is as it was.
    assert.deepEqual((await backend.modelCatalog(workspace)).defaults, catalog.defaults);
    await until(async () => agyRead(await backend.readSession(workspace, id))?.screen.composer?.empty || undefined, 'an idle box');
    await backend.sendMessage(workspace, id, 'hello adc');
    await until(async () => { const line = await status(id); return line?.modelFamily === 'Gemini 4 Neon' && line.effort === 'high' ? line : undefined; }, 'Gemini 4 Neon at high');
    const asked = gateway.requests.filter(item => !item.title && item.request === 'hello adc').at(-1);
    assert.deepEqual([asked?.url.split('/').pop()?.split(':')[0], asked?.thinking?.thinkingLevel], ['gemini-4-neon', 'HIGH']);
    const started = await backend.readSession(workspace, id);
    assert.deepEqual(agyRead(started)?.launch, { model: 'gemini-4-neon', effort: 'high', bypass: false, gateway: false });
    assert.equal(started.statusLine?.agyGateway, undefined);
    const pid = started.panePid;
    const idle = () => until(async () => { const read = await backend.readSession(workspace, id); return agyRead(read)?.screen.composer?.empty && !agyRead(read)!.screen.busy || undefined; }, 'an idle box');
    await idle();
    // The effort, then the model (a base id: agy keeps the family's default effort), while it runs.
    await backend.switchSetting(workspace, id, pid, 'effort', 'low', 'low');
    assert.equal((await status(id))?.effort, 'low');
    await idle();
    await backend.switchSetting(workspace, id, pid, 'model', 'gemini-4-carbon', 'Gemini 4 Carbon');
    assert.equal((await status(id))?.modelFamily, 'Gemini 4 Carbon');
    // agy saved both as the defaults of new sessions: the list read again says so.
    const again = await backend.modelCatalog(workspace);
    assert.equal(again.defaults.settingModel, 'gemini-4-carbon');
    assert.equal(again.defaults.effort, (await status(id))?.effort);
    // An effort the model lacks is refused by agy, and the switch reports agy's words.
    await idle();
    await assert.rejects(backend.switchSetting(workspace, id, pid, 'effort', 'xhigh', 'xhigh'), /has no "xhigh" effort/);
    // The Orchestrator in one step (`/model <id>`, its saved Planner and Executor kept), with no effort of its own; and back.
    const orchestrator = again.models.find(row => row.orchestrator);
    assert.deepEqual(orchestrator && [orchestrator.value, orchestrator.label, orchestrator.orchestrator], ['gemini-pro-orchestrator', 'Orchestrator', roles]);
    await idle();
    await backend.switchSetting(workspace, id, pid, 'model', orchestrator!.value, orchestrator!.label);
    assert.deepEqual([(await status(id))?.modelFamily, (await status(id))?.effort], ['Orchestrator', undefined]);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).orchestrator, roles);
    const saved = await backend.modelCatalog(workspace);
    assert.deepEqual([saved.defaults.settingModel, saved.models.find(row => row.orchestrator)?.orchestrator], ['gemini-pro-orchestrator', roles]);
    await idle();
    await assert.rejects(backend.switchSetting(workspace, id, pid, 'effort', 'high', 'high'), /isn't adjustable for Orchestrator/);
    await idle();
    await backend.switchSetting(workspace, id, pid, 'model', 'gemini-4-neon', 'Gemini 4 Neon');
    assert.equal((await status(id))?.modelFamily, 'Gemini 4 Neon');
  } finally {
    await transport.dispose();
    // agy writes its caches as it quits: the sandbox goes once it has.
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    rmSync(certificateDir, { recursive: true, force: true });
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
