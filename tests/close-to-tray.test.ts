import assert from 'node:assert/strict';
import test from 'node:test';
import { closeAction } from '../src/main/close-to-tray';

const running = { shutdownState: 'running', systemEnding: false, hasQuitFlow: true, installerRecent: false } as const;

test('closing a running main window hides it, except when an update installer was opened', () => {
  assert.equal(closeAction(running), 'hide');
  assert.equal(closeAction({ ...running, installerRecent: true }), 'installer');
});

test('cleanup, system shutdown and a missing quit flow all allow closing, even with a recent installer', () => {
  const recent = { ...running, installerRecent: true };
  assert.equal(closeAction({ ...recent, shutdownState: 'cleaning' }), 'allow');
  assert.equal(closeAction({ ...recent, shutdownState: 'done' }), 'allow');
  assert.equal(closeAction({ ...recent, systemEnding: true }), 'allow');
  assert.equal(closeAction({ ...recent, hasQuitFlow: false }), 'allow');
});
