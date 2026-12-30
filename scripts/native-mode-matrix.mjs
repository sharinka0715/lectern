// Real stock TUI and Electron. No model turns. Full access has its own matrix
// (cc-matrix/bypass-scenario.mjs), including consent, rejection and root refusal.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startFakeApi } from './cc-matrix/fake-api.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { _electron } from './fixtures/electron.mjs';
import { openConversation } from './fixtures/sidebar-folders.mjs';
import { Backend } from '../src/backend/index.ts';
import { parseExecutionMode } from '../src/core/session-telemetry.ts';

const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 't-mode-')));
const config = path.join(root,'config'), work = path.join(root,'workspace'), profile = path.join(root,'profile');
const logs = path.resolve('test-results','native-mode-matrix-' + Date.now());
const ws = {id:'mode-proof',kind:'local',cwd:work,name:'本机模式测试'};
// A label for the launch screen. No prompts are sent.
const model = process.env.LECTERN_NATIVE_MODEL || 'claude-sonnet-5-5';
const modeMap = { manual: 'default', plan: 'plan', auto: 'auto', acceptEdits: 'acceptEdits', dontAsk: 'dontAsk' };
const sessions = [], report = { success: false, modes: [] };
let app, privateServer, api;
try {
  api = await startFakeApi();
  const env = {
    ...offlineEnv(process.env, root), LANG: 'en_US.UTF-8', SHELL: '/bin/sh', TERM: 'xterm-256color',
    CLAUDE_CONFIG_DIR: config, TMUX_TMPDIR: path.join(root, 'sockets'),
    ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'lectern-mode-fixture',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', LECTERN_USER_DATA: profile,
    LECTERN_LOG_DIR: path.join(logs, 'diagnostics'), LECTERN_DIAGNOSTIC_CONTENT: '0',
  };
  for (const dir of [work, config, profile, env.TMUX_TMPDIR, logs]) await mkdir(dir, { recursive: true, mode: 0o700 });
  privateServer = createPrivateTmux(env.TMUX_TMPDIR, { env });
  for (const key of Object.keys(process.env)) if (!Object.hasOwn(privateServer.env, key)) delete process.env[key];
  Object.assign(process.env, privateServer.env);
  await writeFile(path.join(config, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, lastOnboardingVersion: '2.1.326', theme: 'dark',
    projects: { [work]: { hasTrustDialogAccepted: true } },
    customApiKeyResponses: { approved: [env.ANTHROPIC_API_KEY], rejected: [] },
  }));
  await writeFile(path.join(config, 'settings.json'), JSON.stringify({ model }));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([ws]));
  const tmux = (...args) => privateServer.tmux(...args).trimEnd();
  for(const [mode,expected] of Object.entries(modeMap)){
    console.log('[modes] launching', mode);
    const backend=new Backend({claudeArgs:['--model',model,'--strict-mcp-config','--permission-mode',mode]});
    try { sessions.push({mode,expected,...await backend.createSession(ws)}); } finally {await backend.dispose();}
  }
  const exe=process.argv[2]; app=await _electron.launch({args:exe?[]:['.'],env,...(exe?{executablePath:path.resolve(exe)}:{})});
  const page=await app.firstWindow();page.setDefaultTimeout(35000);
  await page.evaluate(()=>{window.desktop.onSnapshot(s=>{window.__mode=s;});});
  for(const s of sessions) {
    console.log('[modes] checking', s.mode);
    await openConversation(page,ws.id,s.id);
    await page.waitForFunction(({id,mode})=>window.__mode?.sessionId===id &&
      window.__mode.executionMode?.mode===mode && !!window.__mode.statusLine?.modelId &&
      document.querySelector('[data-execution-mode]')?.getAttribute('data-execution-mode')===mode,{id:s.id,mode:s.expected});
    const { observation, modelId, viewport } = await page.evaluate(() => ({
      observation: window.__mode.executionMode, modelId: window.__mode.statusLine.modelId, viewport: window.__mode.viewport,
    }));
    const screen=await tmux('capture-pane','-p','-J','-t',s.paneId);
    assert.equal(observation.source, 'native-footer');
    const liveObservation = parseExecutionMode(screen);
    assert.ok(observation.evidence && (screen.includes(observation.evidence) || (viewport?.includes(observation.evidence) && liveObservation?.mode === s.expected)),
      `expected native footer for ${s.mode}: evidence=${JSON.stringify(observation.evidence)} live=${JSON.stringify(liveObservation?.evidence)}`);
    // The banner can spell the model as "Sonnet 5.5". The managed callback supplies its stable ID.
    assert.equal(modelId, model);
    report.modes.push({launch:s.mode,displayed:s.expected,evidence:observation.evidence});
    await writeFile(path.join(logs,s.mode+'.txt'),screen);
  }
  assert.equal(api.requests.filter(r => r.kind === 'main' || r.kind === 'agent').length, 0, 'no model turns on mode startup');
  report.success=true;
} catch(e) {report.error=String(e.stack||e);process.exitCode=1;}
finally {
  try { await app?.close(); }
  finally {
    try { privateServer?.killAll(); }
    finally {
      try { await api?.close(); }
      finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
    }
  }
  await writeFile(path.join(logs,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({logs,...report}));
}
