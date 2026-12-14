// An SSH machine's time zone, read with its host check (src/backend/host-probe.ts) and shown by the window
// (src/renderer/quota-time.ts machineZone): the reply samples are what Linux and macOS machines give.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHostProbe, zoneName } from '../src/backend/host-probe';
import { conversationZone, fullResetTime, MACHINE_ZONE, machineZone } from '../src/renderer/quota-time';
import { probeReply } from './helpers/host-probe';

const read = (...extra: string[]) => parseHostProbe(probeReply({ extra })).timeZone;

test('the zone lines of a check reply: IANA names in the order given and the offset, on Linux and macOS', () => {
  // Debian and Ubuntu: /etc/timezone and the link agree.
  assert.deepEqual(read('tz_file=Asia/Shanghai', 'tz_link=/usr/share/zoneinfo/Asia/Shanghai', 'tz_offset=+0800'), { names: ['Asia/Shanghai'], offset: '+0800' });
  // Fedora, RHEL: a relative link and no /etc/timezone; Arch's posix/ and right/ trees.
  assert.deepEqual(read('tz_link=../usr/share/zoneinfo/America/New_York', 'tz_offset=-0500'), { names: ['America/New_York'], offset: '-0500' });
  assert.deepEqual(read('tz_link=/usr/share/zoneinfo/posix/Europe/Berlin', 'tz_offset=+0100'), { names: ['Europe/Berlin'], offset: '+0100' });
  assert.deepEqual(read('tz_link=/usr/share/zoneinfo/right/UTC', 'tz_offset=+0000'), { names: ['UTC'], offset: '+0000' });
  // NixOS keeps its zoneinfo under /etc.
  assert.deepEqual(read('tz_link=/etc/zoneinfo/Asia/Seoul', 'tz_offset=+0900')?.names, ['Asia/Seoul']);
  // macOS: /var/db/timezone/zoneinfo since 10.13, /usr/share/zoneinfo before.
  assert.deepEqual(read('tz_link=/var/db/timezone/zoneinfo/Asia/Tokyo', 'tz_offset=+0900'), { names: ['Asia/Tokyo'], offset: '+0900' });
  assert.deepEqual(read('tz_link=/usr/share/zoneinfo/America/Los_Angeles', 'tz_offset=-0800')?.names, ['America/Los_Angeles']);
  // A container with a copied /etc/localtime: timedatectl under systemd, else only the offset.
  assert.deepEqual(read('tz_timedatectl=Europe/London', 'tz_offset=+0000'), { names: ['Europe/London'], offset: '+0000' });
  assert.deepEqual(read('tz_offset=+0530'), { names: [], offset: '+0530' });
  // $TZ: glibc's ":name", a zoneinfo path, or a POSIX rule (name-shaped; the window's Intl turns it down).
  assert.deepEqual(read('tz_env=:Asia/Kolkata', 'tz_offset=+0530')?.names, ['Asia/Kolkata']);
  assert.deepEqual(read('tz_env=:/usr/share/zoneinfo/Europe/Paris', 'tz_offset=+0100')?.names, ['Europe/Paris']);
  assert.deepEqual(read('tz_env=CST-8', 'tz_offset=+0800'), { names: ['CST-8'], offset: '+0800' });
  // Both files, disagreeing: /etc/timezone first (the order asked for); the same name once.
  assert.deepEqual(read('tz_file=Etc/UTC', 'tz_link=/usr/share/zoneinfo/Asia/Shanghai', 'tz_offset=+0800')?.names, ['Etc/UTC', 'Asia/Shanghai']);
  // A link elsewhere or text that is no name gives no name; an offset not `date +%z`-shaped is dropped.
  assert.deepEqual(read('tz_link=/etc/localtime.real', 'tz_file=Asia/Shanghai # set by hand', 'tz_offset=+08'), undefined);
  assert.deepEqual(read('tz_link=localtime-copy', 'tz_offset=-0330'), { names: ['localtime-copy'], offset: '-0330' });
  // No zone lines (this computer's check, or one from before): no zone.
  assert.equal(read(), undefined);
  assert.equal(zoneName('  '), undefined);
});

test('from the reply to what the window shows: a known name, else the offset, else this computer\'s zone said so', () => {
  const monday = Date.UTC(2026, 10, 23, 11, 0) / 1000;
  const shown = (...extra: string[]) => fullResetTime(monday, conversationZone(MACHINE_ZONE, { name: 'lab', zone: read(...extra) }));
  assert.equal(shown('tz_link=/var/db/timezone/zoneinfo/Asia/Kolkata', 'tz_offset=+0530'), '2026/11/23 周一 16:30（lab 的系统时区 Asia/Kolkata，UTC+5:30）');
  assert.equal(shown('tz_env=CST-8', 'tz_offset=+0800'), '2026/11/23 周一 19:00（lab 的系统时区，UTC+8）');
  assert.equal(shown('tz_link=localtime-copy', 'tz_offset=-0330'), '2026/11/23 周一 07:30（lab 的系统时区，UTC−3:30）');
  assert.match(shown(), /（本机时区，UTC[+−±][\d:]+；未读到 lab 的时区）$/u);
  assert.equal(machineZone(read('tz_link=/usr/share/zoneinfo/posix/Europe/Berlin', 'tz_offset=+0100')), 'Europe/Berlin');
});

test('the probe reads the zone only when asked, $TZ alone when it is set', { skip: process.platform === 'win32' ? 'POSIX shell' : false }, async () => {
  const { runCommand } = await import('../src/backend/transport');
  const { hostProbeScript } = await import('../src/backend/host-probe');
  const local = { id: 'probe', name: 'probe', kind: 'local' as const, cwd: '/' };
  const probe = async (timeZone: boolean) => parseHostProbe((await runCommand(local, hostProbeScript({ claude: 'true', version: false, timeZone }),
    { timeoutMs: 20_000 })).stdout.toString()).timeZone;
  const saved = process.env.TZ;
  try {
    assert.equal(await probe(false), undefined, "this computer's check does not read it");
    process.env.TZ = 'Asia/Kathmandu';
    assert.deepEqual(await probe(true), { names: ['Asia/Kathmandu'], offset: '+0545' });
    process.env.TZ = ':Pacific/Auckland';
    assert.deepEqual((await probe(true))?.names, ['Pacific/Auckland']);
    process.env.TZ = 'XYZ-3';
    assert.deepEqual(await probe(true), { names: ['XYZ-3'], offset: '+0300' });
    delete process.env.TZ;
    // Without $TZ: whatever this machine's files say, and `date`'s offset.
    const own = await probe(true);
    assert.match(own?.offset ?? '', /^[+-]\d{4}$/);
    assert.ok(own?.names.every(name => /^[A-Za-z]/.test(name)), JSON.stringify(own));
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

test('the backend asks SSH machines for their zone, not this computer', async () => {
  const { Backend } = await import('../src/backend');
  const backend = new Backend({ claudeCommand: 'false' });
  const scripts: { kind: string; zone: boolean }[] = [];
  (backend as any).transport.run = async (workspace: { kind: string }, script: string) => {
    scripts.push({ kind: workspace.kind, zone: script.includes('tz_offset') });
    return { stdout: Buffer.from(probeReply({ extra: workspace.kind === 'ssh' ? ['tz_file=Asia/Shanghai', 'tz_offset=+0800'] : [] })), stderr: '' };
  };
  try {
    const remote = await backend.checkHost({ kind: 'ssh', host: 'gpu-box' });
    assert.deepEqual(remote.ok && remote.tools.timeZone, { names: ['Asia/Shanghai'], offset: '+0800' });
    const here = await backend.checkHost({ kind: 'local' });
    assert.equal(here.ok && here.tools.timeZone, undefined);
    await backend.checkHost({ kind: 'ssh', host: 'gpu-box' });
    assert.deepEqual(scripts, [{ kind: 'ssh', zone: true }, { kind: 'local', zone: false }], 'read once per machine, with its check');
  } finally { await backend.dispose(); }
});
