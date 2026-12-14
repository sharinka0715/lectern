import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseBypassConsent } from '../src/core/trust-screen';
import { parsePermissionScreen, samePermission } from '../src/core/permission-screen';
import { bypassRefusal, bypassStartMode } from '../src/backend/bypass-launch';
import { guardWindow } from '../src/backend/composer-frame-guard';
import { activeDirectoryTrust } from '../src/renderer/directory-trust-state';
import { t } from '../src/shared/i18n';
import type { SessionSnapshot } from '../src/shared/types';

// Screens of Claude Code resumed with --dangerously-skip-permissions in the matrix sandbox
// (scripts/cc-matrix/probe-bypass.mjs; 2.1.300–2.1.337 showed the same consent, refusal and notice).
const screen = (name: string, version = '2.1.337') => readFileSync(new URL(`./fixtures/bypass-${version}/${name}.txt`, import.meta.url), 'utf8');
const focusAccept = (view: string) => view.replace('  ❯ No, exit\n    Yes, I accept', '    No, exit\n  ❯ Yes, I accept');

test('the consent to full access reads with its focus, wrapped anywhere, and nothing like it does', () => {
  const consent = screen('consent');
  const first = parseBypassConsent(consent);
  assert.ok(first);
  assert.equal(first.kind, 'bypass');
  assert.equal(first.cwd, '');
  assert.deepEqual([first.focused, first.acceptIndex, first.cancelIndex, first.cancelDecision], ['exit', 1, 0, 'exit']);
  assert.equal(parseBypassConsent(focusAccept(consent))?.focused, 'trust');
  assert.notEqual(parseBypassConsent(focusAccept(consent))?.signature, first.signature);
  // A narrow pane wraps the text, the link too.
  const narrow = consent.replace(/^  (In Bypass|This mode|By proceeding)(.*)$/gmu, (_, head: string, rest: string) => `  ${head}${rest}`.match(/.{1,37}/gu)!.join('\n  '))
    .replace('https://code.claude.com/docs/en/security', 'https://code.claude.com/docs/\n  en/security');
  assert.notEqual(narrow, consent);
  assert.equal(parseBypassConsent(narrow)?.signature, first.signature);
  // Not without its footer, its rule, its exact text, or with both or neither choice focused.
  assert.equal(parseBypassConsent(consent.replace('Enter to confirm · Esc to cancel', '')), undefined);
  assert.equal(parseBypassConsent(consent.replace(/^─+$/mu, 'Some reply text')), undefined);
  assert.equal(parseBypassConsent(consent.replace('can easily be', 'can not be')), undefined);
  assert.equal(parseBypassConsent(consent.replace('    Yes, I accept', '  ❯ Yes, I accept')), undefined);
  assert.equal(parseBypassConsent(consent.replace('  ❯ No, exit', '    No, exit')), undefined);
  for (const other of ['root', 'disabled', 'bypass-mode']) assert.equal(parseBypassConsent(screen(other)), undefined, other);
});

test('what a start with full access left on the screen: the refusal as root, another mode, the mode on', () => {
  assert.equal(bypassRefusal(screen('root')), t('backend.bypassRoot'));
  assert.equal(bypassRefusal('Error: something else\nexiting'), t('backend.bypassExited', { detail: 'Error: something else exiting' }));
  // Its exit may clear the line first: tmux's own note is no reason, being root without IS_SANDBOX=1 is.
  const cleared = '\n\nPane is dead (status 1, Mon Dec  7 02:20:33 2026)\n';
  assert.equal(bypassRefusal(cleared), t('backend.bypassExited', { detail: '' }).trimEnd());
  assert.equal(bypassRefusal(cleared, true), t('backend.bypassRoot'));
  // A new chat's start: the same reasons, said of a chat that did not start.
  assert.equal(bypassRefusal(screen('root'), false, true), t('backend.bypassRootNew'));
  assert.equal(bypassRefusal(cleared, true, true), t('backend.bypassRootNew'));
  assert.equal(bypassRefusal('Error: something else\nexiting', false, true), t('backend.bypassExitedNew', { detail: 'Error: something else exiting' }));
  assert.deepEqual(bypassStartMode(screen('disabled')), { started: false, mode: 'auto', notice: 'Bypass permissions mode was disabled by settings' });
  assert.deepEqual(bypassStartMode(screen('bypass-mode')), { started: true });
  assert.deepEqual(bypassStartMode(screen('disabled').replace('Bypass permissions mode was disabled by settings', '')), { started: false, mode: 'auto' });
  assert.equal(bypassStartMode(screen('consent')), undefined, 'no mode before the consent is answered');
});

/** The same screen a second (or a minute) later: the auto-deny countdown moved on. */
const tick = (view: string) => view.replace(/(automatically (?:block|deny) this request in )\d+:\d\d/u, '$10:58');
const onTarget = (filter: string, text: string) => execFileSync('sh', ['-c', 'cat' + filter], { input: text, encoding: 'utf8' });

test('a permission request that ends by itself reads as the tool dialog, its countdown apart, the same every second', () => {
  for (const version of ['2.1.300', '2.1.337']) {
    const read = screen('dangerous-rm-prompt', version), later = tick(read);
    assert.notEqual(later, read, `${version}: the countdown moved`);
    const dialog = parsePermissionScreen(read);
    assert.ok(dialog, `${version}: a Bash dialog, not only a generic one`);
    assert.equal(dialog.title, 'Bash command');
    assert.deepEqual(dialog.content, ['rm -rf "$(printf ccm-not-there)"']);
    assert.deepEqual(dialog.notice, ['Dangerous rm operation on statically-unresolvable target: command substitution output']);
    assert.equal(dialog.autoDeny, true);
    assert.deepEqual(dialog.options.map(option => option.label), ['Yes', 'No']);
    assert.deepEqual(parsePermissionScreen(later), dialog, `${version}: a second later, the same dialog`);
    assert.ok(samePermission(parsePermissionScreen(later)!, dialog));
    // A key on it is not refused for the second that passed; a moved focus still refuses it.
    const guard = guardWindow(read, { viewport: read, filter: '' });
    assert.equal(onTarget(guard.filter, read), guard.expected, `${version}: the same frame`);
    assert.equal(onTarget(guard.filter, later), guard.expected, `${version}: a second later`);
    const moved = later.replace(' ❯ 1. Yes', '   1. Yes').replace('   2. No', ' ❯ 2. No');
    assert.notEqual(moved, later);
    assert.notEqual(onTarget(guard.filter, moved), guard.expected, `${version}: another focus refuses`);
    // Without the countdown nothing changes for any other dialog.
    const plain = read.replace(/^ ⚠ Claude Code will automatically.*\n/mu, '');
    assert.equal(parsePermissionScreen(plain)?.autoDeny, undefined);
    assert.equal(guardWindow(plain, { viewport: plain, filter: '' }).filter.includes('LECTERN_AUTO_DENY'), false);
  }
});

test('the consent to full access shows its card only with its own exact choices', () => {
  const prompt = { kind: 'bypass' as const, token: 'token', sessionId: 's', paneId: '%1', cwd: '', observedAt: '', acceptLabel: 'Yes, I accept', cancelLabel: 'No, exit',
    cancelDecision: 'exit' as const, scope: 'unspecified' as const };
  const snapshot = (directoryTrust: SessionSnapshot['directoryTrust']) => ({ sessionId: 's', paneId: '%1', status: 'waiting', directoryTrust }) as SessionSnapshot;
  assert.equal(activeDirectoryTrust(snapshot(prompt)), prompt);
  assert.equal(activeDirectoryTrust(snapshot({ ...prompt, acceptLabel: 'Yes, I trust this folder' })), undefined);
  assert.equal(activeDirectoryTrust(snapshot({ ...prompt, cancelDecision: 'continue' })), undefined);
  assert.equal(activeDirectoryTrust({ ...snapshot(prompt), status: 'idle' }), undefined);
  // A folder prompt still needs its folder.
  assert.equal(activeDirectoryTrust(snapshot({ ...prompt, kind: undefined, acceptLabel: 'Yes, I trust this folder' })), undefined);
});

test('after the first key takes the countdown away, the next key waits a second for the redrawn dialog', async () => {
  const { performPermissionAction } = await import('../src/backend/native-permission-actions');
  const asked = screen('dangerous-rm-prompt');
  // The arrow moves the focus and takes the countdown away (Claude Code then ignores keys for a moment).
  const redrawn = asked.replace(/^ ⚠ Claude Code will automatically.*\n/mu, '').replace(' ❯ 1. Yes', '   1. Yes').replace('   2. No', ' ❯ 2. No');
  assert.equal(parsePermissionScreen(redrawn)?.autoDeny, undefined);
  const keys: { key: string; at: number }[] = [];
  let seenRedrawn: number | undefined;
  const driver = {
    frame: async () => {
      const viewport = !keys.length ? asked : keys.at(-1)!.key === 'Down' ? redrawn : screen('bypass-mode');
      if (viewport === redrawn) seenRedrawn ??= Date.now();
      return { paneId: '%3', panePid: 77, viewport, nativeStatus: 'waiting' as const, nativeWaitingFor: 'permission prompt' };
    },
    questionKey: async (key: string) => { keys.push({ key, at: Date.now() }); },
  };
  await performPermissionAction(driver, '%3', 77, parsePermissionScreen(asked)!, { kind: 'choose', number: 2 }, () => {});
  assert.deepEqual(keys.map(entry => entry.key), ['Down', 'Enter']);
  assert.ok(keys[1].at - seenRedrawn! >= 990, `Enter waited for the redrawn dialog (${keys[1].at - seenRedrawn!} ms)`);
  // Yes, already focused: the one key, at once.
  keys.length = 0;
  const started = Date.now();
  await performPermissionAction({ ...driver, frame: async () => ({ ...(await driver.frame()), viewport: keys.length ? screen('bypass-mode') : asked }) }, '%3', 77,
    parsePermissionScreen(asked)!, { kind: 'choose', number: 1 }, () => {});
  assert.deepEqual(keys.map(entry => entry.key), ['Enter']);
  assert.ok(Date.now() - started < 900);
});
