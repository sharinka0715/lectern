// Resuming with full access (claude --dangerously-skip-permissions) from Lectern's resume bar. Measured
// with probe-bypass.mjs, 2.1.300–2.1.337 the same: the first use asks for consent ("No, exit" or "Yes, I
// accept", recorded in the user's settings), settings can turn the mode off (another mode, with a notice),
// as root Claude Code refuses it (unless IS_SANDBOX=1), and in the mode a dangerous rm still asks, its
// dialog counting down to an automatic denial. Its own sandbox phase: the consent is asked once per config.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sel } from './app.mjs';

const bar = '.resume-bar:not([data-leaving])';
const consentCard = '.directory-trust-card[data-directory-trust-kind="bypass"]:not([data-leaving])';
const FLAG = '--dangerously-skip-permissions';

export function bypassScenario({ startChat, waitMode }) {
  return {
    id: 'bypass',
    sandboxPhase: 'bypass',
    features: ['bypass-decline', 'bypass-new-decline', 'bypass-accept', 'bypass-permission', 'bypass-again', 'bypass-new', 'bypass-disabled', 'bypass-new-disabled',
      'bypass-root', 'bypass-new-root'],
    timeoutMs: 480_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox, dir } = ctx;
      const shot = name => page.screenshot({ path: path.join(dir, `bypass-${name}.png`) }).catch(() => {});
      const root = process.getuid?.() === 0;
      // As root Claude Code refuses the mode unless IS_SANDBOX=1: panes the app starts get it from the
      // private tmux server's environment, without it only for the refusal itself. A session of the
      // harness's own keeps that server (and its environment) up while the app has no pane.
      const sandboxed = on => sandbox.tmux('set-environment', '-g', ...(on ? ['IS_SANDBOX', '1'] : ['-u', 'IS_SANDBOX']));
      sandbox.tmux('new-session', '-d', '-s', 'ccm-bypass-keep', 'sleep 3600');
      const settingsFile = path.join(sandbox.config, 'settings.json');
      const resume = async bypass => {
        await page.locator(`${bar} button${bypass ? '.resume-bypass' : ':not(.resume-bypass)'}`).first().click();
      };
      const close = async () => {
        await ui.closeChat();
        await page.locator(`${bar} button.resume-bypass`).waitFor({ timeout: 30_000 });
      };
      const banner = async (text, button) => {
        const shown = page.locator('.error-banner', { hasText: text });
        await shown.waitFor({ timeout: 30_000 });
        if (button) await shown.getByRole('button', { name: button, exact: true }).click();
      };
      api.script('bypass-seed', () => ({ text: 'Seeded (ccm-bypass-seed-done).' }));
      // A new chat's draft: its launch mode (DraftSettings.tsx), normal unless full access is chosen.
      const launchMode = () => page.locator('[data-setting-kind="launch"]').getAttribute('data-launch-mode');
      const newChatWithFullAccess = async prompt => {
        await ui.openDraft(folders.main.name);
        assert.equal(await launchMode(), 'normal', 'every new chat starts normally by default');
        await page.locator('[data-setting-kind="launch"]').click();
        await page.locator('[data-setting-menu="launch"] [data-option-value="bypass"]').click();
        assert.equal(await launchMode(), 'bypass');
        await ui.send(prompt);
      };
      // A plain command, then a dangerous rm (its target is a command's output: it still asks; it names
      // a file that does not exist).
      api.script('bypass-run', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo probe > bypass-probe.txt', description: 'Write a probe file' } }] }
        : step === 1 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'rm -rf "$(printf ccm-not-there)"', description: 'Remove a directory' } }] }
          : { text: 'Bypass run finished (ccm-bypass-run-done).' });
      await startChat(ctx, folders.main, 'Start a chat ccm:bypass-seed');
      await ui.waitReply('ccm-bypass-seed-done', { timeout: 60_000 });
      await ui.waitStatus('idle', 30_000);
      if (root) sandboxed(true);
      note('is-sandbox', sandbox.tmux('show-environment', '-g', 'IS_SANDBOX').trim());
      await close();
      try {
        await check('bypass-decline', async () => {
          await resume(true);
          const card = page.locator(consentCard);
          await card.waitFor({ timeout: 60_000 });
          note('consent-card', await card.innerText());
          await shot('consent');
          await card.locator('[data-trust-decision="exit"]').click();
          await card.waitFor({ state: 'detached', timeout: 30_000 });
          // Claude Code ended: the conversation is saved as before, a usual resume the way on.
          await banner('没有接受完全放行模式', '普通续接');
          await ui.ready(60_000);
          await waitMode(page, 'auto');
          assert.ok(!(await ui.claudeArgv()).includes(FLAG));
          await close();
        });
        await check('bypass-new-decline', async () => {
          // A new chat with full access, the consent declined: the message back in the draft, a usual start the way on.
          await newChatWithFullAccess('New chat declined ccm:bypass-seed');
          const card = page.locator(consentCard);
          await card.waitFor({ timeout: 60_000 });
          await card.locator('[data-trust-decision="exit"]').click();
          await card.waitFor({ state: 'detached', timeout: 30_000 });
          await page.locator('.error-banner', { hasText: '没有接受完全放行模式' }).waitFor({ timeout: 30_000 });
          assert.equal(await page.locator(sel.composer).inputValue(), 'New chat declined ccm:bypass-seed');
          await banner('没有接受完全放行模式', '普通启动');
          await ui.waitUser('New chat declined ccm:bypass-seed', 90_000);
          await waitMode(page, 'auto');
          assert.ok(!(await ui.claudeArgv()).includes(FLAG));
          await close();
        });
        await check('bypass-accept', async () => {
          await resume(true);
          const card = page.locator(consentCard);
          await card.waitFor({ timeout: 60_000 });
          await card.locator('[data-trust-decision="trust"]').click();
          await card.waitFor({ state: 'detached', timeout: 30_000 });
          await ui.ready(60_000);
          await waitMode(page, 'bypassPermissions');
          assert.ok((await ui.claudeArgv()).includes(FLAG));
          // Claude Code keeps the consent in the user's settings.
          assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).skipDangerousModePermissionPrompt, true);
          await shot('mode');
        });
        await check('bypass-permission', async () => {
          await ui.send('Run two commands ccm:bypass-run');
          // The plain command ran without asking; the rm asks, its dialog counting down.
          const card = page.locator(sel.permission);
          await card.waitFor({ timeout: 60_000 });
          const text = await card.innerText();
          note('rm-card', text);
          assert.match(text, /rm -rf "\$\(printf ccm-not-there\)"/);
          assert.match(text, /Dangerous rm operation/);
          assert.match(text, /自动拒绝/);
          assert.ok(existsSync(path.join(folders.main.cwd, 'bypass-probe.txt')), 'the plain command ran without a card');
          await shot('rm-card');
          // "No", the last choice: the arrows and Enter go through the key guard while the countdown ticks.
          const options = await card.locator('[data-permission-option]').count();
          await card.locator(`[data-permission-option="${options}"]`).click();
          await card.waitFor({ state: 'detached', timeout: 30_000 });
          await ui.waitStatus('idle', 30_000);
          assert.equal(api.requests.filter(request => request.script === 'bypass-run').length, 2, 'no request after the denial');
        });
        await check('bypass-again', async () => {
          // Accepted once: no consent again.
          await close();
          await resume(true);
          await ui.ready(60_000);
          await waitMode(page, 'bypassPermissions');
          assert.equal(await page.locator(consentCard).count(), 0);
          await close();
        });
        await check('bypass-new', async () => {
          // A new chat with full access, consented before: the mode from its first message on, then a usual draft again.
          await newChatWithFullAccess('New chat in full access ccm:bypass-seed');
          await ui.waitUser('New chat in full access ccm:bypass-seed', 90_000);
          await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant')].filter(el => el.textContent.includes('ccm-bypass-seed-done')).length > 0, null, { timeout: 60_000 });
          await waitMode(page, 'bypassPermissions');
          assert.ok((await ui.claudeArgv()).includes(FLAG));
          assert.equal(await page.locator(consentCard).count(), 0);
          await shot('new-mode');
          const started = await ui.activeSessionId();
          await close();
          await ui.openDraft(folders.main.name);
          assert.equal(await launchMode(), 'normal', 'not kept as a default');
          // Back to that chat, closed: the next checks resume it from its bar.
          await page.locator(sel.row(started)).click();
          await page.locator(`${bar} button.resume-bypass`).waitFor({ timeout: 30_000 });
        });
        await check('bypass-disabled', async () => {
          // Turned off in the user's settings: Claude Code takes auto mode instead, and the resume says so.
          const before = await readFile(settingsFile, 'utf8');
          await writeFile(settingsFile, JSON.stringify({ ...JSON.parse(before), permissions: { ...JSON.parse(before).permissions, disableBypassPermissionsMode: 'disable' } }));
          try {
            await resume(true);
            const notice = page.locator('.notice-banner.bypass-notice');
            await notice.waitFor({ timeout: 60_000 });
            note('disabled-notice', await notice.innerText());
            assert.match(await notice.innerText(), /完全放行已被 Claude Code 的设置关闭.*「自动」/u);
            await waitMode(page, 'auto');
            await shot('disabled');
            await notice.getByRole('button').click();
            await notice.waitFor({ state: 'detached', timeout: 10_000 });
          } finally { await writeFile(settingsFile, before); }
          await close();
        });
        await check('bypass-new-disabled', async () => {
          // The same for a new chat: it starts in auto mode, and says so.
          const before = await readFile(settingsFile, 'utf8');
          await writeFile(settingsFile, JSON.stringify({ ...JSON.parse(before), permissions: { ...JSON.parse(before).permissions, disableBypassPermissionsMode: 'disable' } }));
          try {
            await newChatWithFullAccess('New chat turned off ccm:bypass-seed');
            await ui.waitUser('New chat turned off ccm:bypass-seed', 90_000);
            const notice = page.locator('.notice-banner.bypass-notice');
            await notice.waitFor({ timeout: 60_000 });
            note('new-disabled-notice', await notice.innerText());
            assert.match(await notice.innerText(), /完全放行已被 Claude Code 的设置关闭.*这次以「自动」模式启动/u);
            await waitMode(page, 'auto');
            await notice.getByRole('button').click();
          } finally { await writeFile(settingsFile, before); }
          await close();
        });
        await check('bypass-root', async () => {
          if (!root) return { skip: 'not root: Claude Code refuses full access only as root' };
          // Refused as root: the error says why, and the way on is a usual resume.
          sandboxed(false);
          await resume(true);
          await banner('不允许以 root 身份使用完全放行', undefined);
          await shot('root');
          assert.equal(await ui.pane(), undefined, 'no pane is left behind');
          await banner('不允许以 root 身份使用完全放行', '普通续接');
          await ui.ready(60_000);
          await waitMode(page, 'auto');
        });
        await check('bypass-new-root', async () => {
          if (!root) return { skip: 'not root: Claude Code refuses full access only as root' };
          // A new chat refused as root: the message back in the draft, no pane, a usual start the way on.
          sandboxed(false);
          await newChatWithFullAccess('New chat as root ccm:bypass-seed');
          await banner('不允许以 root 身份使用完全放行', undefined);
          assert.match(await page.locator('.error-banner').innerText(), /新对话没有启动/);
          assert.equal(await page.locator(sel.composer).inputValue(), 'New chat as root ccm:bypass-seed');
          await shot('new-root');
          await banner('不允许以 root 身份使用完全放行', '普通启动');
          await ui.waitUser('New chat as root ccm:bypass-seed', 90_000);
          await waitMode(page, 'auto');
          assert.ok(!(await ui.claudeArgv()).includes(FLAG));
        });
      } finally { sandbox.tmux('kill-session', '-t', 'ccm-bypass-keep'); }
    },
  };
}
