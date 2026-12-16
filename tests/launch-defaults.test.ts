import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defaultLaunchModes,
  defaultLaunchModesOf,
  defaultSettingsFileFor,
  settingsFilePathProblem,
  validDefaultSettingsFiles,
} from '../src/shared/launch-defaults';
import { ConversationSettingsStore } from '../src/main/conversation-settings-store';
import { defaultSessionOptions, desktopPreferencesKey, loadDesktopState } from '../src/renderer/desktop-state';

test('defaultLaunchModesOf reads per-CLI modes and falls back to normal on missing or invalid entries', () => {
  assert.deepEqual(defaultLaunchModesOf(undefined), { claude: 'normal', agy: 'normal', codex: 'normal' });
  assert.deepEqual(defaultLaunchModesOf('bypass'), defaultLaunchModes());
  assert.deepEqual(defaultLaunchModesOf({ claude: 'bypass', agy: 'normal', codex: 'invalid', unknown: 'bypass' }), {
    claude: 'bypass',
    agy: 'normal',
    codex: 'normal',
  });
  assert.deepEqual(defaultLaunchModesOf({ agy: 'bypass', codex: 'bypass' }), {
    claude: 'normal',
    agy: 'bypass',
    codex: 'bypass',
  });
});

test('settingsFilePathProblem and validDefaultSettingsFiles enforce absolute or ~/ paths per CLI', () => {
  assert.equal(settingsFilePathProblem(''), undefined);
  assert.equal(settingsFilePathProblem('   '), undefined);
  assert.equal(settingsFilePathProblem('/home/dev/.claude/work.json'), undefined);
  assert.equal(settingsFilePathProblem('~/.codex/work.config.toml'), undefined);
  assert.equal(settingsFilePathProblem('relative/file.json'), 'conversationSettings.path');
  assert.equal(settingsFilePathProblem('/bad\npath.json'), 'conversationSettings.path');
  assert.equal(settingsFilePathProblem('/' + 'a'.repeat(4097)), 'conversationSettings.path');

  assert.deepEqual(validDefaultSettingsFiles({
    claude: '  ~/.claude/work.json  ',
    agy: '',
    codex: '/home/dev/.codex/team.toml',
  }), {
    claude: '~/.claude/work.json',
    codex: '/home/dev/.codex/team.toml',
  });
  assert.throws(() => validDefaultSettingsFiles({ claude: 'relative.json' }), /Invalid claude settings file path/);
  assert.throws(() => validDefaultSettingsFiles({ other: '/home/dev/a.json' }), /Invalid CLI/);
});

test('defaultSettingsFileFor matches machine (including SSH port) and CLI independently', () => {
  const entries = [
    { kind: 'local' as const, files: { claude: '/home/dev/local-claude.json', codex: '~/.codex/local.toml' } },
    { kind: 'ssh' as const, host: 'dev.example.com', files: { claude: '~/remote-claude.json', agy: '~/remote-agy.json' } },
    { kind: 'ssh' as const, host: 'dev.example.com', port: 2222, files: { claude: '~/port-2222.json' } },
  ];
  assert.equal(defaultSettingsFileFor(entries, { kind: 'local' }, 'claude'), '/home/dev/local-claude.json');
  assert.equal(defaultSettingsFileFor(entries, { kind: 'local' }, 'agy'), null);
  assert.equal(defaultSettingsFileFor(entries, { kind: 'local' }, 'codex'), '~/.codex/local.toml');
  assert.equal(defaultSettingsFileFor(entries, { kind: 'ssh', host: 'dev.example.com' }, 'claude'), '~/remote-claude.json');
  assert.equal(defaultSettingsFileFor(entries, { kind: 'ssh', host: 'dev.example.com' }, 'agy'), '~/remote-agy.json');
  assert.equal(defaultSettingsFileFor(entries, { kind: 'ssh', host: 'dev.example.com', port: 2222 }, 'claude'), '~/port-2222.json');
  assert.equal(defaultSettingsFileFor(entries, { kind: 'ssh', host: 'dev.example.com', port: 2222 }, 'agy'), null);
});

test('ConversationSettingsStore persists defaultSettingsFiles per machine and CLI alongside conversation records and recent files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lectern-launch-defaults-'));
  const local = { kind: 'local' as const };
  const ssh = { kind: 'ssh' as const, host: 'dev.example.com', port: 2222 };
  try {
    const store = new ConversationSettingsStore(dir);
    await store.load();
    assert.deepEqual(store.defaultFilesList(), []);

    await store.save(local, '11111111-1111-4111-8111-111111111111', '/home/dev/session.json');
    await store.rememberFile(local, 'claude', '/home/dev/a.json');
    await store.rememberFile(local, 'codex', '/home/dev/b.toml');
    await store.setDefaultFiles(local, { claude: '  /home/dev/a.json ', agy: '~/agy.json' });
    await store.setDefaultFiles(ssh, { codex: '~/codex-remote.toml' });

    assert.deepEqual(store.recentFilesForMachine(local), {
      claude: ['/home/dev/a.json'],
      codex: ['/home/dev/b.toml'],
    });
    assert.deepEqual(store.recentFilesForMachine(ssh), {});

    const reloaded = new ConversationSettingsStore(dir);
    await reloaded.load();
    assert.deepEqual(reloaded.get(local, '11111111-1111-4111-8111-111111111111'), { settingsFile: '/home/dev/session.json' });
    assert.equal(defaultSettingsFileFor(reloaded.defaultFilesList(), local, 'claude'), '/home/dev/a.json');
    assert.equal(defaultSettingsFileFor(reloaded.defaultFilesList(), local, 'agy'), '~/agy.json');
    assert.equal(defaultSettingsFileFor(reloaded.defaultFilesList(), local, 'codex'), null);
    assert.equal(defaultSettingsFileFor(reloaded.defaultFilesList(), ssh, 'codex'), '~/codex-remote.toml');

    // Clearing all CLIs on a machine removes that machine's entry from disk.
    await reloaded.setDefaultFiles(local, {});
    assert.equal(defaultSettingsFileFor(reloaded.defaultFilesList(), local, 'claude'), null);
    const onDisk = JSON.parse(await readFile(join(dir, 'conversation-settings.json'), 'utf8'));
    assert.equal(onDisk.defaultSettingsFiles.length, 1);
    assert.equal(onDisk.defaultSettingsFiles[0].host, 'dev.example.com');

    // Malformed entries in defaultSettingsFiles are skipped on load without failing.
    onDisk.defaultSettingsFiles.push({ kind: 'ssh', host: 'bad host with space', files: { claude: '/a.json' } });
    onDisk.defaultSettingsFiles.push({ kind: 'local', files: { claude: 'relative.json' } });
    await writeFile(join(dir, 'conversation-settings.json'), JSON.stringify(onDisk));
    const resilient = new ConversationSettingsStore(dir);
    await resilient.load();
    assert.equal(resilient.defaultFilesList().length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadDesktopState persists and defaults per-CLI defaultLaunchMode', () => {
  const fresh = loadDesktopState({ getItem: () => null });
  assert.deepEqual(fresh.defaultLaunchMode, defaultSessionOptions.defaultLaunchMode);
  assert.deepEqual(fresh.defaultLaunchMode, { claude: 'normal', agy: 'normal', codex: 'normal' });

  const saved = loadDesktopState({
    getItem: key => key === desktopPreferencesKey ? JSON.stringify({
      defaultLaunchMode: { claude: 'bypass', codex: 'bypass', agy: 'bad' },
    }) : null,
  });
  assert.deepEqual(saved.defaultLaunchMode, { claude: 'bypass', agy: 'normal', codex: 'bypass' });
});
