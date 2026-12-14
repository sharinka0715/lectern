// Every place that shows a conversation's times takes the zone of that conversation: with "each machine's own time
// zone", an SSH conversation's is its machine's (read by the host check), a local one's this computer's.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHostProbe } from '../src/backend/host-probe';
import { SessionTelemetryDisplay } from '../src/renderer/SessionTelemetryDisplay';
import { conversationZone, MACHINE_ZONE } from '../src/renderer/quota-time';
import { probeReply } from './helpers/host-probe';

const kolkata = ['tz_link=/usr/share/zoneinfo/Asia/Kolkata', 'tz_offset=+0530'];
const decode = (text: string) => text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

test("a reply's end time and the turn rail's clock follow the conversation's machine", async () => {
  (globalThis as any).window = { desktop: { checkHost: async (target: { kind: string; host?: string }) =>
    ({ ok: true, tools: parseHostProbe(probeReply({ extra: target.host === 'gpu-box' ? kolkata : [] })) }) } };
  const { checkHostTools } = await import('../src/renderer/host-tools');
  const { setDesktop } = await import('../src/renderer/desktop-state');
  const { ConversationClock } = await import('../src/renderer/conversation-zone');
  const { TurnTimingLabel } = await import('../src/renderer/TurnTiming');
  try {
    await checkHostTools({ kind: 'ssh', host: 'gpu-box' });
    await checkHostTools({ kind: 'local' });
    setDesktop({ quotaTimeZone: MACHINE_ZONE, connections: [{ id: 'gpu', name: 'GPU 机器', host: 'gpu-box' }] });
    // Monday 2026-11-23 11:00 UTC: 16:30 in Kolkata.
    const label = (workspace?: { kind: 'local' | 'ssh'; host?: string }) => decode(renderToStaticMarkup(createElement(ConversationClock, { workspace,
      children: createElement(TurnTimingLabel, { timing: { at: '2026-11-23T11:00:00Z', workMs: 5000 } }) })));
    const ssh = label({ kind: 'ssh', host: 'gpu-box' });
    assert.match(ssh, /title="结束于 2026\/11\/23 周一 16:30（GPU 机器 的系统时区 Asia\/Kolkata，UTC\+5:30）/u);
    assert.match(ssh, /16:30<\/time>/u);
    assert.match(label({ kind: 'local' }), /（本机时区，UTC[+−±][\d:]+）/u);
    assert.match(label(), /（本机时区，UTC[+−±][\d:]+）/u);
    // A machine whose zone is not known (never checked, or its check failed): this computer's, said so.
    assert.match(label({ kind: 'ssh', host: 'lab' }), /（本机时区，UTC[+−±][\d:]+；未读到 lab 的时区）/u);
    // Another choice applies to every conversation alike.
    setDesktop({ quotaTimeZone: 'Etc/GMT-8' });
    assert.match(label({ kind: 'ssh', host: 'gpu-box' }), /周一 19:00（UTC\+8）[^]*19:00<\/time>/u);
    setDesktop({ quotaTimeZone: '' });
    assert.match(label({ kind: 'ssh', host: 'gpu-box' }), /（本机时区，UTC[+−±][\d:]+）/u);
  } finally {
    setDesktop({ quotaTimeZone: '', connections: [] });
    delete (globalThis as any).window;
  }
});

test("the status row's 7d reset and prompt cache expiry are in the conversation's zone", () => {
  const now = Math.floor(Date.now() / 1000), zone = conversationZone(MACHINE_ZONE, { name: 'GPU 机器', zone: { names: ['Asia/Kolkata'], offset: '+0530' } });
  const resetsAt = now + 3 * 86400 + 3600, expires = now + 40 * 60;
  const clock = (seconds: number) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(seconds * 1000);
  const html = decode(renderToStaticMarkup(createElement(SessionTelemetryDisplay, { statusLineManaged: true, showCacheTtl: true, timeZone: zone, statusLine: {
    sessionId: 's', modelId: 'claude-opus-5-5', quotaAsOf: now - 60, promptCache: { ttl: '1h', expiresAt: expires, warm: true },
    sevenDay: { usedPercentage: 46, resetsAt } } })));
  assert.ok(html.includes(`${clock(resetsAt)} UTC+5:30`), 'the 7d reset in the machine\'s zone');
  assert.ok(html.includes('GPU 机器 的系统时区 Asia/Kolkata，UTC+5:30'), 'its card says which zone');
  assert.ok(html.includes(`${clock(expires)} UTC+5:30`), 'the cache expiry in the same zone');
});
