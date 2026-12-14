import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDesktopState } from '../src/renderer/desktop-state';
import { conversationZone, fullResetTime, LOCAL_ZONE, MACHINE_ZONE, machineZone, offsetMinutes, quotaCountdown, timeZoneChoices, validTimeZone, zonedAsOf,
  zonedPastTime, zonedReset, zoneOffset, zonePreference, zoneTitle } from '../src/renderer/quota-time';
import { setLocale } from '../src/shared/i18n';

// 2026-11-20 (Friday) 12:00 UTC.
const noon = Date.UTC(2026, 10, 20, 12, 0) / 1000;

test('the 5h window counts down in hours and minutes', () => {
  assert.equal(quotaCountdown(2 * 3600 + 15 * 60), '2时15分后');
  assert.equal(quotaCountdown(42 * 60 - 20), '42分后');
  assert.equal(quotaCountdown(5), '1分后');
  assert.equal(quotaCountdown(-30), '1分后');
});

test('the 7d refill time is shown in the chosen zone with its UTC offset', () => {
  // Monday 2026-11-23 11:00 UTC.
  const monday = Date.UTC(2026, 10, 23, 11, 0) / 1000;
  assert.equal(zonedReset(monday, noon, 'UTC'), '周一 11:00 UTC±0');
  assert.equal(zonedReset(monday, noon, 'Asia/Shanghai'), '周一 19:00 UTC+8');
  assert.equal(zonedReset(monday, noon, 'Asia/Kolkata'), '周一 16:30 UTC+5:30');
  assert.equal(zonedReset(monday, noon, 'America/Los_Angeles'), '周一 03:00 UTC−8');
  // Today and tomorrow are counted in that zone: 20:00 UTC is already Saturday in Shanghai.
  const evening = Date.UTC(2026, 10, 20, 20, 0) / 1000;
  assert.equal(zonedReset(evening, noon, 'UTC'), '20:00 UTC±0');
  assert.equal(zonedReset(evening, noon, 'Asia/Shanghai'), '明天 04:00 UTC+8');
  assert.equal(zonedReset(noon + 10 * 86400, noon, 'UTC'), '11/30 12:00 UTC±0');
  assert.match(fullResetTime(monday, 'Asia/Shanghai'), /^2026\/11\/23 周一 19:00（Asia\/Shanghai，UTC\+8）$/);
  assert.match(fullResetTime(monday), /（本机时区，UTC/);
});

test('how recent the figures are: the time today, yesterday or the date, in the chosen zone', () => {
  // 2026-11-20 12:00 UTC is 20:00 in Shanghai, 04:00 in Los Angeles.
  assert.equal(zonedAsOf(noon - 2 * 3600, noon, 'UTC'), '10:00 UTC±0');
  assert.equal(zonedAsOf(noon - 2 * 3600, noon, 'Asia/Shanghai'), '18:00 UTC+8');
  // The day is counted in that zone: 03:00 UTC is still the day before in Los Angeles, the same day in Shanghai.
  const early = Date.UTC(2026, 10, 20, 3, 0) / 1000;
  assert.equal(zonedAsOf(early, noon, 'Asia/Shanghai'), '11:00 UTC+8');
  assert.equal(zonedAsOf(early, noon, 'America/Los_Angeles'), '昨天 19:00 UTC−8');
  assert.equal(zonedAsOf(noon - 3 * 86400, noon, 'UTC'), '11/17 12:00 UTC±0');
  assert.equal(zonedAsOf(Date.UTC(2025, 11, 31, 23, 30) / 1000, noon, 'UTC'), '2025/12/31 23:30 UTC±0');
  assert.match(zonedAsOf(noon - 60, noon), /\d\d:\d\d UTC[+−±]\d+(?::\d\d)?$/, "this computer's zone when none is chosen");
  // A reply's end time: the same day words in the same zone, without the offset.
  assert.equal(zonedPastTime(early, noon, 'America/Los_Angeles'), '昨天 19:00');
  assert.equal(zonedPastTime(noon - 3 * 86400, noon, 'UTC'), '11/17 12:00');
  setLocale('en');
  try {
    assert.equal(zonedAsOf(early, noon, 'America/Los_Angeles'), 'yesterday 19:00 UTC−8');
    assert.equal(zonedAsOf(noon - 3 * 86400, noon, 'UTC'), '11/17 12:00 UTC±0');
  } finally { setLocale('zh-CN'); }
});

test('zones are checked; the menu offers this computer\'s zone, each machine\'s own and UTC−12 to UTC+12', () => {
  assert.equal(validTimeZone(''), true);
  assert.equal(validTimeZone('Asia/Tokyo'), true);
  assert.equal(validTimeZone('Mars/Olympus'), false);
  assert.equal(zoneOffset('Asia/Tokyo', noon), 'UTC+9');
  const choices = timeZoneChoices(noon);
  assert.equal(choices.length, 27);
  assert.deepEqual(choices.slice(0, 2).map(choice => choice.value), ['', MACHINE_ZONE]);
  assert.match(choices[0].label, /^本机时区（UTC[+−±]\d+(?::\d\d)?）$/u);
  assert.equal(choices[1].label, '每台机器各自的时区');
  const hours = Array.from({ length: 25 }, (_, index) => index - 12);
  assert.deepEqual(choices.slice(2).map(choice => choice.label), hours.map(hour => hour === 0 ? 'UTC±0' : `UTC${hour > 0 ? '+' : '\u2212'}${Math.abs(hour)}`));
  // Each is IANA's Etc/GMT zone of that offset, whose sign is the reverse, and Intl shows it at that offset.
  assert.equal(choices.find(choice => choice.label === 'UTC+8')?.value, 'Etc/GMT-8');
  assert.equal(choices.find(choice => choice.label === 'UTC\u22125')?.value, 'Etc/GMT+5');
  assert.equal(choices.find(choice => choice.label === 'UTC±0')?.value, 'Etc/GMT');
  assert.deepEqual(choices.slice(2).map(choice => zoneOffset(choice.value, noon)), hours.map(hour => hour === 0 ? 'UTC±0' : `UTC${hour < 0 ? '−' : '+'}${Math.abs(hour)}`));
  setLocale('en');
  try {
    const english = timeZoneChoices(noon);
    assert.match(english[0].label, /^Local time zone \(UTC[+−±]\d+(?::\d\d)?\)$/u);
    assert.equal(english[1].label, "Each machine's own time zone");
    assert.equal(english[10].label, 'UTC\u22124');
  } finally { setLocale('zh-CN'); }
});

test('a region saved by an earlier version becomes its offset now: a whole hour is that UTC offset, any other this computer\'s zone', () => {
  const summer = Date.UTC(2026, 6, 1, 12, 0) / 1000;
  assert.equal(zonePreference('Asia/Shanghai', noon), 'Etc/GMT-8');
  assert.equal(zonePreference('Asia/Tokyo', noon), 'Etc/GMT-9');
  assert.equal(zonePreference('UTC', noon), 'Etc/GMT');
  // By the offset it has at that moment: Los Angeles is UTC−8 in November, UTC−7 in July.
  assert.equal(zonePreference('America/Los_Angeles', noon), 'Etc/GMT+8');
  assert.equal(zonePreference('America/Los_Angeles', summer), 'Etc/GMT+7');
  assert.equal(zonePreference('Pacific/Pago_Pago', noon), 'Etc/GMT+11');
  // Half and three-quarter hours, and whole hours past ±12, have no choice: this computer's zone.
  for (const zone of ['Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Adelaide', 'America/St_Johns', 'Pacific/Tongatapu', 'Pacific/Kiritimati'])
    assert.equal(zonePreference(zone, noon), '', zone);
  // The menu's own values stay; anything else is this computer's zone.
  for (const value of ['', MACHINE_ZONE, 'Etc/GMT', 'Etc/GMT-12', 'Etc/GMT+12', 'Etc/GMT-8']) assert.equal(zonePreference(value, summer), value);
  // Etc/GMT-14 (UTC+14) is a real zone, but past the menu's UTC+12.
  for (const value of ['Mars/Olympus', 'Etc/GMT-14', 8, null, undefined, {}]) assert.equal(zonePreference(value, noon), '', String(value));
  // Read with the saved preferences.
  const read = (value: unknown) => loadDesktopState({ getItem: () => JSON.stringify(value) }).quotaTimeZone;
  assert.equal(read({}), '');
  assert.equal(read({ quotaTimeZone: 'Asia/Tokyo' }), 'Etc/GMT-9');
  assert.equal(read({ quotaTimeZone: 'Asia/Kolkata' }), '');
  assert.equal(read({ quotaTimeZone: MACHINE_ZONE }), MACHINE_ZONE);
  assert.equal(read({ quotaTimeZone: 'Etc/GMT+3' }), 'Etc/GMT+3');
  assert.equal(read({ quotaTimeZone: 'Mars/Olympus' }), '');
  assert.equal(read({ quotaTimeZone: 8 }), '');
});

test("an SSH machine's zone: the first name this runtime knows, else the offset its check read", () => {
  assert.equal(machineZone({ names: ['Asia/Kolkata'], offset: '+0530' }), 'Asia/Kolkata');
  assert.equal(machineZone({ names: ['Not/A_Zone', 'Europe/Berlin'], offset: '+0100' }), 'Europe/Berlin');
  // A POSIX rule in $TZ is no IANA name: its offset (`date` follows $TZ).
  assert.equal(machineZone({ names: ['CST-8'], offset: '+0800' }), '+08:00');
  assert.equal(machineZone({ names: [], offset: '+0545' }), '+05:45');
  assert.equal(machineZone({ names: [], offset: '-0330' }), '-03:30');
  assert.equal(machineZone({ names: [], offset: '+0000' }), '+00:00');
  for (const read of [undefined, { names: [] }, { names: [], offset: 'CST' }, { names: [], offset: '+0575' }]) assert.equal(machineZone(read), undefined);
  assert.deepEqual(['+0530', '-0800', '+05:30', '-03:30', '+2460', '0800', '+08'].map(offsetMinutes), [330, -480, 330, -210, undefined, undefined, undefined]);
  // Node's V8, like Electron 45's (time-zone-e2e checks the window's), takes an offset as a zone. Without that: a whole
  // hour as its Etc/GMT zone, a half hour not at all (the conversation then uses this computer's zone, said so).
  assert.equal(validTimeZone('+05:30'), true);
  const noOffsets = (zone: string) => !/^[+-]/.test(zone) && validTimeZone(zone);
  assert.equal(machineZone({ names: [], offset: '+0800' }, noOffsets), 'Etc/GMT-8');
  assert.equal(machineZone({ names: [], offset: '-0500' }, noOffsets), 'Etc/GMT+5');
  assert.equal(machineZone({ names: [], offset: '+0000' }, noOffsets), 'Etc/GMT');
  assert.equal(machineZone({ names: [], offset: '+0530' }, noOffsets), undefined);
});

test("each conversation's zone: the setting's, or with each machine's own the zone of its machine", () => {
  const kolkata = { name: 'dev-box', zone: { names: ['Asia/Kolkata'], offset: '+0530' } };
  assert.deepEqual(conversationZone(''), LOCAL_ZONE);
  assert.deepEqual(conversationZone('', kolkata), LOCAL_ZONE, "this computer's zone for every conversation");
  assert.deepEqual(conversationZone('Etc/GMT-8', kolkata), { kind: 'fixed', zone: 'Etc/GMT-8' });
  assert.deepEqual(conversationZone(MACHINE_ZONE), LOCAL_ZONE, "a conversation on this computer: this computer's");
  assert.deepEqual(conversationZone(MACHINE_ZONE, kolkata), { kind: 'machine', zone: 'Asia/Kolkata', machine: 'dev-box' });
  assert.deepEqual(conversationZone(MACHINE_ZONE, { name: 'lab' }), { kind: 'unread', zone: '', machine: 'lab' });
  // Monday 2026-11-23 11:00 UTC: the time, and on hover which zone it is in and its offset.
  const monday = Date.UTC(2026, 10, 23, 11, 0) / 1000;
  const nepal = conversationZone(MACHINE_ZONE, { name: 'nepal-box', zone: { names: [], offset: '+0545' } });
  assert.equal(zonedReset(monday, noon, conversationZone(MACHINE_ZONE, kolkata)), '周一 16:30 UTC+5:30');
  assert.equal(fullResetTime(monday, conversationZone(MACHINE_ZONE, kolkata)), '2026/11/23 周一 16:30（dev-box 的系统时区 Asia/Kolkata，UTC+5:30）');
  assert.equal(fullResetTime(monday, nepal), '2026/11/23 周一 16:45（nepal-box 的系统时区，UTC+5:45）');
  assert.match(fullResetTime(monday, conversationZone(MACHINE_ZONE, { name: 'lab' })), /（本机时区，UTC[+−±][\d:]+；未读到 lab 的时区）$/u);
  assert.equal(fullResetTime(monday, conversationZone('Etc/GMT-8')), '2026/11/23 周一 19:00（UTC+8）');
  assert.equal(fullResetTime(monday, 'Etc/GMT+5'), '2026/11/23 周一 06:00（UTC−5）');
  assert.equal(zonedPastTime(monday, monday, conversationZone('Etc/GMT')), '11:00');
  assert.match(zoneTitle(LOCAL_ZONE, monday), /^本机时区，UTC[+−±][\d:]+$/u);
  setLocale('en');
  try {
    assert.equal(fullResetTime(monday, conversationZone(MACHINE_ZONE, kolkata)), "2026/11/23 Mon 16:30 (dev-box's system time zone Asia/Kolkata, UTC+5:30)");
    assert.equal(zoneTitle(nepal, monday), "nepal-box's system time zone, UTC+5:45");
    assert.match(zoneTitle(conversationZone(MACHINE_ZONE, { name: 'lab' }), monday), /^local time, UTC[+−±][\d:]+; lab's time zone could not be read$/u);
    assert.equal(zoneTitle(conversationZone('Etc/GMT+12'), monday), 'UTC−12');
  } finally { setLocale('zh-CN'); }
});
