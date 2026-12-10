// An Antigravity conversation never reads "Claude": messages name the agent with {cli} / {assistant}, which are
// Claude Code / Claude unless a conversation passes agentWords('agy'); the helpers that build its texts take the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dictionaries } from '../src/shared/locales';
import { agentWords, assistantName, cliName, locales, placeholders, setLocale, translate, type MessageKey } from '../src/shared/i18n';
import { closeConfirmation } from '../src/renderer/close-confirmation';
import { sessionSidebarState } from '../src/renderer/sidebar-status';
import { quitWords } from '../src/shared/quit';
import { isMissingToolsError, missingToolsMessage } from '../src/shared/host-tools';

const entries = Object.entries(dictionaries).flatMap(([space, messages]) =>
  Object.entries(messages as Record<string, readonly [string, string]>).map(([key, [zh, en]]) => ({ key: `${space}.${key}` as MessageKey, zh, en })));
/** Every placeholder filled with something plain, so only the template's own words remain. */
const sample = (zh: string, en: string) => Object.fromEntries([...placeholders(zh), ...placeholders(en)].map(name => [name, name === 'count' || name === 'n' ? 2 : 'x']));
const agy = agentWords('agy');

test('a message that names the agent reads Antigravity CLI for an Antigravity conversation, in both languages', () => {
  const named = entries.filter(({ zh, en }) => /\{(?:cli|assistant)\}/.test(zh + en));
  assert.ok(named.length > 60, `messages name the agent (${named.length})`);
  for (const { key, zh, en } of named) for (const locale of locales) {
    const text = translate(locale, key, { ...sample(zh, en), ...agy });
    assert.doesNotMatch(text, /Claude/, `${key} (${locale}): ${text}`);
    if (/\{(?:cli|assistant)\}/.test(locale === 'en' ? en : zh)) assert.match(text, /Antigravity/, `${key} (${locale}) names it: ${text}`);
  }
});

test('a Claude Code conversation reads them as before: Claude Code and Claude by default', () => {
  for (const { key, zh, en } of entries.filter(entry => /\{(?:cli|assistant)\}/.test(entry.zh + entry.en))) for (const locale of locales) {
    const params = sample(zh, en);
    delete params.cli; delete params.assistant;
    const text = translate(locale, key, params);
    assert.equal(text, translate(locale, key, { ...params, cli: 'Claude Code', assistant: 'Claude' }), key);
    assert.doesNotMatch(text, /\{(?:cli|assistant)\}/, key);
  }
  assert.equal(translate('en', 'composer.goalNote'), 'Set a goal: Claude keeps working until the condition holds');
  assert.equal(translate('zh-CN', 'app.closeChatTitle'), '退出当前 Claude Code 并关闭此 pane，已落盘的历史可续接');
  assert.equal(translate('en', 'app.closeChatTitle', agentWords(undefined)), 'Quit this Claude Code and close its pane; the saved history can be resumed');
  assert.deepEqual([cliName(), assistantName(), cliName('agy'), assistantName('agy')], ['Claude Code', 'Claude', 'Antigravity CLI', 'Antigravity']);
});

test('Antigravity CLI\'s own messages never name Claude', () => {
  // Only as models: agy's quota group of Claude and GPT models, named as `agy usage` names it.
  const models = /Claude (?:和|and) GPT (?:模型|models)/g;
  for (const { key, zh, en } of entries.filter(entry => entry.key.startsWith('agy.'))) for (const locale of locales)
    assert.doesNotMatch(translate(locale, key, sample(zh, en)).replace(models, ''), /Claude/, key);
});

test('the helpers that word an Antigravity conversation\'s texts take its CLI; a Claude Code one reads as before', () => {
  for (const locale of locales) {
    setLocale(locale);
    const close = closeConfirmation(false, undefined, true, 'agy');
    assert.doesNotMatch(JSON.stringify(close), /Claude/);
    assert.match(JSON.stringify(closeConfirmation(false)), /Claude Code/);
    const session = { id: '00000000-0000-4000-8000-000000000001', title: 'x', mapping: 'exact' as const, status: 'working' as const, paneId: '%1' };
    assert.doesNotMatch(sessionSidebarState(session, { agent: 'agy' }).detail ?? '', /Claude/);
    assert.match(sessionSidebarState(session).detail ?? '', /Claude/);
    assert.deepEqual(quitWords([{ agent: 'agy' }]), agy);
    assert.deepEqual(quitWords([{}]), {});
    assert.match(String(quitWords([{ agent: 'agy' }, {}]).cli), /Claude Code.*Antigravity CLI/);
    const missing = missingToolsMessage('box', ['agy']);
    assert.doesNotMatch(missing, /Claude/);
    assert.ok(isMissingToolsError(missing) && isMissingToolsError(missingToolsMessage(undefined, ['claude'])));
  }
});
