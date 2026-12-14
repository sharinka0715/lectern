import assert from 'node:assert/strict';
import test from 'node:test';
import { fileKind } from '../src/renderer/file-kind';

test('a file takes its kind from its extension, case aside', () => {
  assert.equal(fileKind('useTheme.ts'), 'script');
  assert.equal(fileKind('src/settings/SettingsPage.TSX'), 'script');
  assert.equal(fileKind('main.py'), 'script');
  assert.equal(fileKind('package.json'), 'data');
  assert.equal(fileKind('config.yaml'), 'data');
  assert.equal(fileKind('Cargo.toml'), 'data');
  assert.equal(fileKind('README.md'), 'doc');
  assert.equal(fileKind('notes.txt'), 'doc');
  assert.equal(fileKind('theme.css'), 'style');
  assert.equal(fileKind('index.html'), 'style');
  assert.equal(fileKind('logo.png'), 'media');
});

test('names without an extension, dot files and unknown extensions', () => {
  assert.equal(fileKind('Dockerfile'), 'script');
  assert.equal(fileKind('LICENSE'), 'doc');
  assert.equal(fileKind('.gitignore'), 'other');
  assert.equal(fileKind('archive.tar.zst'), 'other');
  assert.equal(fileKind('C:\\work\\a.rs'), 'script');
  assert.equal(fileKind('folder/'), 'other');
});
