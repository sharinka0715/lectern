// A Codex CLI conversation names its CLI Codex CLI / Codex, never Claude or Antigravity: every message with {cli} or
// {assistant} reads Codex for it, Codex's own messages name no other CLI, the helpers that word its texts take its
// CLI, and Claude Code's and Antigravity's conversations read as they did before (agy-wording.test.ts checks those
// entries one by one too; scratch's base comparison in docs: every entry rendered at 0a1d2c9 and now).
import test from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries } from '../src/shared/locales';
import { agentWords, assistantName, cliName, locales, placeholders, setLocale, translate, type MessageKey } from '../src/shared/i18n';
import { closeConfirmation } from '../src/renderer/close-confirmation';
import { sessionSidebarState } from '../src/renderer/sidebar-status';
import { quitWords } from '../src/shared/quit';
import { isMissingToolsError, missingToolsMessage } from '../src/shared/host-tools';
import { CLI_DISPLAY } from '../src/renderer/agents';

const entries = Object.entries(dictionaries).flatMap(([space, messages]) =>
  Object.entries(messages as Record<string, readonly [string, string]>).map(([key, [zh, en]]) => ({ key: `${space}.${key}` as MessageKey, zh, en })));
const sample = (zh: string, en: string) => Object.fromEntries([...placeholders(zh), ...placeholders(en)].map(name => [name, name === 'count' || name === 'n' ? 2 : 'x']));
const codex = agentWords('codex');

test('a message that names the agent reads Codex CLI / Codex for a Codex conversation, in both languages', () => {
  const named = entries.filter(({ zh, en }) => /\{(?:cli|assistant)\}/.test(zh + en));
  assert.ok(named.length > 60, `messages name the agent (${named.length})`);
  for (const { key, zh, en } of named) for (const locale of locales) {
    const text = translate(locale, key, { ...sample(zh, en), ...codex });
    assert.doesNotMatch(text, /Claude|Antigravity/, `${key} (${locale}): ${text}`);
    if (/\{(?:cli|assistant)\}/.test(locale === 'en' ? en : zh)) assert.match(text, /Codex/, `${key} (${locale}) names it: ${text}`);
  }
  assert.deepEqual([cliName('codex'), assistantName('codex')], ['Codex CLI', 'Codex']);
});

test('Codex CLI\'s own messages name no other CLI; texts a Codex chat shows that once said Claude Code now take its CLI', () => {
  for (const { key, zh, en } of entries.filter(entry => /^codex[A-Z.]/.test(entry.key))) for (const locale of locales) {
    const text = translate(locale, key, sample(zh, en));
    assert.doesNotMatch(text, /Claude|Antigravity|\bagy\b/, `${key} (${locale}): ${text}`);
  }
  // The `!` command's label and the goal clear confirmation: Claude Code's read as before.
  for (const locale of locales) {
    assert.match(translate(locale, 'chat.shellCommandLabel', codex), /Codex CLI/);
    assert.match(translate(locale, 'chat.shellCommandLabel'), /Claude Code/);
    assert.match(translate(locale, 'telemetry.goalClearMessage', { ...codex, condition: 'x' }), /Codex CLI/);
    assert.match(translate(locale, 'telemetry.goalClearMessageUnknown'), /Claude Code/);
  }
  assert.equal(translate('en', 'chat.shellCommandLabel'), 'Shell command (starts with !, run by Claude Code itself)');
  assert.equal(translate('zh-CN', 'telemetry.goalClearMessage', { condition: 'c' }), 'Lectern 会发送 /goal clear，Claude Code 不再检查这个条件：\nc');
  // The user guide names all three CLIs; its Codex rows name no other.
  for (const locale of locales) {
    assert.match(translate(locale, 'help.window1How'), /Claude Code.*Antigravity.*Codex/s);
    for (const key of ['help.clis4How', 'help.clis5How', 'help.clis6How'] as const)
      assert.doesNotMatch(translate(locale, key), /Claude|Antigravity/, key);
  }
});

test('the helpers that word a Codex conversation\'s texts take its CLI', () => {
  for (const locale of locales) {
    setLocale(locale);
    assert.doesNotMatch(JSON.stringify(closeConfirmation(false, undefined, true, 'codex')), /Claude|Antigravity/);
    assert.match(JSON.stringify(closeConfirmation(false, undefined, true, 'codex')), /Codex/);
    const session = { id: '00000000-0000-4000-8000-000000000001', title: 'x', mapping: 'exact' as const, status: 'working' as const, paneId: '%1' };
    for (const status of ['working', 'idle', 'waiting', 'error'] as const)
      assert.doesNotMatch(sessionSidebarState({ ...session, status }, { agent: 'codex' }).detail ?? '', /Claude|Antigravity/, status);
    assert.deepEqual(quitWords([{ agent: 'codex' }]), codex);
    assert.match(String(quitWords([{ agent: 'agy' }, {}, { agent: 'codex' }]).cli), /Claude Code.*Antigravity CLI.*Codex CLI/);
    const missing = missingToolsMessage('box', ['codex']);
    assert.doesNotMatch(missing, /Claude|Antigravity/);
    assert.ok(isMissingToolsError(missing));
  }
  setLocale('zh-CN');
});

test('what a Codex conversation takes (a settings file: its TOML profile), and how it shows (no HTML, the time with waits)', () => {
  assert.deepEqual([CLI_DISPLAY.claude.settingsFile, CLI_DISPLAY.agy.settingsFile, CLI_DISPLAY.codex.settingsFile], [true, true, true]);
  assert.deepEqual([CLI_DISPLAY.claude.replyHtml, CLI_DISPLAY.agy.replyHtml, CLI_DISPLAY.codex.replyHtml], [false, true, false]);
  // A turn's time: Codex counts the waits for approvals and answers (task_complete duration_ms), Claude Code does not.
  assert.deepEqual([CLI_DISPLAY.claude.timeWithWaits, CLI_DISPLAY.agy.timeWithWaits, CLI_DISPLAY.codex.timeWithWaits], [false, false, true]);
  assert.match(translate('zh-CN', 'chat.turnWorkNoteWithWaits', codex), /^用时取自 Codex CLI 的记录.*含等你确认/);
  assert.equal(translate('zh-CN', 'chat.turnWorkNote'), '用时取自 Claude Code 的记录，不含等你确认权限或回答问题的时间');
});
