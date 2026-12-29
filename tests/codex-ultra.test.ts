import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../src/shared/i18n';
import { parseCodexStatusLine } from '../src/codex/status-line';
import { codexLoading, parseCodexScreen, SUBAGENT_VIEW_PLACEHOLDER } from '../src/codex/screen';
import { codexObservation } from '../src/codex/observation';
import { codexBoxRefusal } from '../src/codex/send';
import { codexSwitchOutcome } from '../src/codex/settings';
import { closeCodexSide, codexSideView, otherThreadView } from '../src/codex/side';
import { codexPermissionScreen, codexSubagentReviewScreen, isSubagentApproval, isSubagentReviewScreen, SUBAGENT_REVIEW_FOOTER } from '../src/codex/dialogs';
import { answerCodexDialog, CodexKeyNotSent, openCodexSubagentApproval, sendGuidance } from '../src/codex/dialog-keys';
import { codexScreenAdapter } from '../src/codex/adapter';

setLocale('zh-CN');

const RULE = '─'.repeat(160);
const pad = (rows: string[]) => rows.join('\n') + '\n';

test('codex ultra: /side view and closeCodexSide recognise the » prompt glyph', async () => {
  const splitOpen = pad([
    '                                       │ Side ×                +  ›',
    '                                       │───────────────────────────',
    '›                                      │» Ask a follow-up question',
    '                                       │───────────────────────────',
    '  Fake Astra · ultra · Ready           │  Fake Astra · ultra · Ready',
  ]);
  const archivePopup = pad([
    '              Archive this session?',
    '              This will remove it from Side chats.',
    '',
    '            › 1. No, don\'t archive  Return to the current session',
    '              2. Yes, archive       Archive this session now',
    '              enter select · esc back',
    '                                       │» Ask a follow-up question',
  ]);
  const archiveYes = archivePopup
    .replace('› 1. No', '  1. No')
    .replace('  2. Yes', '› 2. Yes');
  const mainBack = pad([
    RULE,
    '» Ask Codex to do anything',
    RULE,
    '  Fake Astra · ultra · Ready · 01a2c1ff-00ca-7102-8618-674e4c90a903 · Context 0% used · Ask for approval · Workspace · Standard',
    '  ← for agents · ? for shortcuts',
  ]);

  const view = codexSideView(splitOpen);
  assert.equal(view.open, true);
  assert.equal(view.box, 2);
  assert.equal(otherThreadView(splitOpen, parseCodexScreen(splitOpen)), true);

  // Narrow (non-split) /side pane with » prompt
  const narrow = pad(['────────────────────', '» Ask a follow-up question', '────────────────────', '  Side from main · ^c to archive']);
  assert.equal(codexSideView(narrow).box, 1);
  assert.equal(otherThreadView(narrow, parseCodexScreen(narrow)), true);

  // Full closeCodexSide state machine: C-c -> Down -> Enter -> main box back
  let stage = 0, clock = 0;
  const frames = [splitOpen, archivePopup, archiveYes, mainBack];
  const pressed: string[] = [];
  const res = await closeCodexSide({
    capture: async () => frames[stage],
    key: async (_frame, _span, key) => { pressed.push(key); stage = Math.min(frames.length - 1, stage + 1); return true; },
    now: () => clock,
    sleep: async ms => { clock += ms; },
  });
  assert.deepEqual(res, { closed: true, keys: 3, refused: 0 });
  assert.deepEqual(pressed, ['C-c', 'Down', 'Enter']);
});

test('codex ultra: v2 subagent view is detected by otherThreadView and disables direct input', () => {
  const subagentView = pad([
    RULE,
    `» ${SUBAGENT_VIEW_PLACEHOLDER}`,
    RULE,
    '  Fake Astra · ultra · Ready · 01a2c204-c065-7ec2-ad9f-daa1002b31f8 · Context 0% used · Ask for approval · Workspace · Standard · `/root/worker_alpha`',
    '  ← for agents · ? for shortcuts',
  ]);
  const screen = parseCodexScreen(subagentView);
  assert.equal(screen.composer?.empty, true);
  assert.equal(screen.composer?.disabled, true);
  assert.equal(screen.composer?.placeholder, SUBAGENT_VIEW_PLACEHOLDER);
  assert.equal(otherThreadView(subagentView, screen), true);
  assert.equal(codexBoxRefusal(screen), 'no-box');
  assert.equal(codexScreenAdapter.settingsReady({ screen }), false);

  // Main view with `Main [default]` suffix is NOT another thread
  const mainView = pad([
    RULE,
    '» Ask Codex to do anything',
    RULE,
    '  Fake Astra · ultra · Ready · 01a2c204-bc9a-7060-b7a3-cceff58faf89 · Context 0% used · Ask for approval · Workspace · Standard · Main [default]',
    '  ← for agents · ? for shortcuts',
  ]);
  const mainScreen = parseCodexScreen(mainView);
  assert.equal(otherThreadView(mainView, mainScreen), false);
  assert.equal(mainScreen.composer?.disabled, undefined);
  assert.equal(codexBoxRefusal(mainScreen), undefined);
  assert.equal(codexScreenAdapter.settingsReady({ screen: mainScreen }), true);
});

test('codex ultra/max: effort-switch splash frames are marked animating and do not pollute model/loading/switch', () => {
  for (const row of ['  U     L   T   R     A', '  U L T R A', '  ULTRA', '  M      A      X', '  M A X', '  MAX']) {
    const sl = parseCodexStatusLine([row]);
    assert.equal(sl.animating, true, row);
    assert.equal(sl.model, undefined, row);
    assert.equal(codexObservation({ sessionId: 's1', line: sl }), undefined, row);
  }
  const before = pad([
    RULE,
    '› Ask Codex to do anything',
    RULE,
    '  Fake Astra · medium · Ready · 01a2c201-8be2-7370-a71b-244e8038a88b · Context 0% used · Ask for approval · Workspace · Standard',
    '  ← for agents · ? for shortcuts',
  ]);
  const splash = pad([
    RULE,
    '» Ask Codex to do anything',
    RULE,
    '                                                  U     L   T   R     A',
    '  ← for agents · ? for shortcuts',
  ]);
  const parsed = parseCodexScreen(splash);
  assert.equal(parsed.statusLine?.animating, true);
  assert.equal(codexLoading(parsed, false), false);
  assert.deepEqual(codexSwitchOutcome(before, splash, { effort: 'ultra' }), { state: 'pending' });
});

test('codex ultra: subagent approval card, subagent decline guidance steer, and persistent approvalsElsewhere review flow', async () => {
  const approvalFrame = pad([
    '  Would you like to run the following command?',
    '',
    '  Thread: /root/builder',
    '  Environment: local',
    '  Reason: Need host build',
    '  $ touch "$HOME/esc-1"',
    '',
    '› 1. Yes, proceed (y)',
    '  2. Yes, and don\'t ask again (p)',
    '  3. No, and tell Codex what to do differently (esc)',
    '',
    '  Press enter to confirm or esc to cancel or o to open thread',
  ]);
  const approvalScreen = parseCodexScreen(approvalFrame);
  assert.ok(approvalScreen.dialog);
  assert.equal(isSubagentApproval(approvalScreen.dialog), true);
  const permCard = codexPermissionScreen(approvalScreen.dialog);
  assert.match(permCard.notice?.[0] ?? '', /子代理/);

  // Answering option 3 on a subagent approval reports subagent: true
  const busyMain = pad([
    '• Working (2s • esc to interrupt)',
    '',
    RULE,
    '» Ask Codex to do anything',
    RULE,
    '  Fake Astra · ultra · Working · 01a2c203-0e98-7da3-bbda-f54f3b6c9e14 · Context 0% used · Ask for approval · Workspace · Standard · Main [default]',
    '  ← for agents · ? for shortcuts',
  ]);
  let cur = approvalFrame;
  const ans = await answerCodexDialog({
    observe: async () => cur,
    capture: async () => cur,
    key: async (_f, _s, keys) => {
      if (keys[0] === 'Down') {
        if (cur.includes('› 1.')) cur = cur.replace('› 1.', '  1.').replace('  2.', '› 2.');
        else cur = cur.replace('› 2.', '  2.').replace('  3.', '› 3.');
      } else if (keys[0] === 'Enter') cur = busyMain;
      return cur;
    },
  }, permCard, { kind: 'write', number: 3, text: 'use workspace path instead' }, 500);
  assert.equal(ans.closed, true);
  assert.equal(ans.subagent, true);
  assert.equal(ans.guidance, 'use workspace path instead');

  // sendGuidance for a subagent approval steers into busy Main instead of timing out!
  let sentMode: string | undefined;
  await sendGuidance(async mode => { sentMode = mode; }, async () => busyMain, 'use workspace path instead', 300, true);
  assert.equal(sentMode, 'steer');

  // Synthetic review card for persistent `! Approval needed in /root/builder`
  const reviewCard = codexSubagentReviewScreen(['/root/builder']);
  assert.equal(isSubagentReviewScreen(reviewCard), true);
  assert.equal(reviewCard.footer, SUBAGENT_REVIEW_FOOTER);
  const elsewhereFrame = pad([
    '• Working (5s • esc to interrupt)',
    '',
    '  ! Approval needed in /root/builder',
    '    /subagents to review requests',
    '',
    RULE,
    '» Ask Codex to do anything',
    RULE,
    '  Fake Astra · ultra · Working · 01a2c203-0e98-7da3-bbda-f54f3b6c9e14 · Context 0% used · Ask for approval · Workspace · Standard · Main [default]',
    '  ← for agents · ? for shortcuts',
  ]);
  const elsewhereScreen = parseCodexScreen(elsewhereFrame);
  assert.deepEqual(elsewhereScreen.approvalsElsewhere, ['/root/builder']);
  assert.equal(codexScreenAdapter.status({ screen: elsewhereScreen, subagentApprovalReview: ['/root/builder'] }), 'waiting');
  assert.equal(codexScreenAdapter.dialog({ screen: elsewhereScreen, subagentApprovalReview: ['/root/builder'] })?.footer, SUBAGENT_REVIEW_FOOTER);

  // openCodexSubagentApproval: pastes /subagents -> Enter -> navigates picker to (needs approval) -> Enter -> real dialog!
  const typedFrame = elsewhereFrame.replace('» Ask Codex to do anything', '» /subagents');
  const pickerFrame = pad([
    '  Subagents',
    '  Select an agent to watch. alt+← previous, alt+→ next.',
    '',
    '› 1. • Main [default] (current)        01a2c203-0e98-7da3-bbda-f54f3b6c9e14',
    '  2. • /root/builder (needs approval)  01a2c203-17dd-7293-aa25-bd4ecc5901de',
    '',
    '  enter select · esc back',
  ]);
  const pickerFocused = pickerFrame.replace('› 1.', '  1.').replace('  2.', '› 2.');
  let state = elsewhereFrame;
  const closed = await openCodexSubagentApproval({
    observe: async () => state,
    capture: async () => state,
    paste: async (_f, _s, text) => { assert.equal(text, '/subagents'); state = typedFrame; return state; },
    key: async (_f, _s, keys) => {
      if (state === typedFrame && keys[0] === 'Enter') state = pickerFrame;
      else if (state === pickerFrame && keys[0] === 'Down') state = pickerFocused;
      else if (state === pickerFocused && keys[0] === 'Enter') state = approvalFrame;
      return state;
    },
  }, { kind: 'choose', number: 1 }, 500);
  assert.equal(closed, false, 'returns false so immediate poll displays the real approval card');

  // If Codex auto-promoted the real approval right before paste (CodexKeyNotSent), openCodexSubagentApproval succeeds cleanly
  const raceClosed = await openCodexSubagentApproval({
    observe: async () => elsewhereFrame,
    capture: async () => approvalFrame,
    paste: async () => { throw new CodexKeyNotSent(); },
    key: async () => { throw new Error('should not press keys'); },
  }, { kind: 'choose', number: 1 }, 500);
  assert.equal(raceClosed, false);

  // Refuses cleanly if Codex's box holds an unsent draft (never overwrites user draft)
  const withDraft = elsewhereFrame.replace('» Ask Codex to do anything', '» my unsent note');
  await assert.rejects(() => openCodexSubagentApproval({
    observe: async () => withDraft,
    capture: async () => withDraft,
    paste: async () => { throw new Error('must not paste over draft'); },
    key: async () => { throw new Error('must not send keys'); },
  }, { kind: 'choose', number: 1 }, 500), /已有未发送内容/);
});
