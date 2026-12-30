import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageRewindButton } from '../src/renderer/MessageRewindButton';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shouldTranscriptUpdate, type TranscriptUpdateProps } from '../src/renderer/transcript-update';
import { RewindEnabledContext, RewindHandlerRefContext } from '../src/renderer/rewind-scope';

test('shouldTranscriptUpdate skips pure composer typing renders while updating on dock, callback, or content changes', () => {
  const messages = [{ id: 'm1' }];
  const fn = () => {};
  const overlay = {};
  const base: TranscriptUpdateProps = {
    workspace: { id: 'w1' },
    sessionId: 's1',
    chat: { workspaceId: 'w1', sessionId: 's1' },
    resume: false,
    replyDetail: 'compact',
    showThinkingAsText: false,
    messages,
    tasks: undefined,
    turnTasks: undefined,
    historyPage: undefined,
    dock: null,
    dockQuiet: undefined,
    dockKey: '0|0|0|0||0|0|0|0|0|0|0|0|0',
    loadEarlier: fn,
    turnIndex: fn,
    loadThroughTurn: fn,
    onFollowLatest: fn,
    openArtifact: fn,
    onRewind: fn,
    onQuote: fn,
    overlay,
    children: { kind: 'welcome-1' },
  };

  // Fresh chat wrapper with equal ids + fresh children while messages exist: pure typing re-render is skipped.
  assert.equal(shouldTranscriptUpdate(base, {
    ...base,
    chat: { workspaceId: 'w1', sessionId: 's1' },
    children: { kind: 'welcome-2' },
  }), false);

  // Any dock item change triggers update so measureDock/dockFade keep running.
  assert.equal(shouldTranscriptUpdate(base, { ...base, dockKey: '0|1|0|0||0|0|0|0|0|0|0|0|0' }), true);
  assert.equal(shouldTranscriptUpdate(base, { ...base, working: true }), true);
  // New messages list triggers update.
  assert.equal(shouldTranscriptUpdate(base, { ...base, messages: [...messages] }), true);
  const page = { ...base, historyPage: { hasOlder: true, cursor: 'first' }, tasks: [{ state: 'working' }] };
  assert.equal(shouldTranscriptUpdate(page, { ...page, historyPage: { ...page.historyPage }, tasks: [{ state: 'working' }] }), false);
  assert.equal(shouldTranscriptUpdate(page, { ...page, historyPage: { hasOlder: true, cursor: 'second' } }), true);
  assert.equal(shouldTranscriptUpdate(page, { ...page, tasks: [{ state: 'done' }] }), true);
  // Rewind toggling triggers update so RewindEnabledContext propagates to user rewind buttons.
  assert.equal(shouldTranscriptUpdate(base, { ...base, onRewind: undefined }), true);
  // Empty transcript (welcome/loading screen) still updates when children change.
  const empty = { ...base, messages: [] };
  assert.equal(shouldTranscriptUpdate(empty, { ...empty, children: { kind: 'loading' } }), true);
});

test('rewind visibility follows the provider on a cached button, and steer stays disabled', () => {
  const ref = { current: () => {} };
  const display = (steer = false) => createElement(MessageRewindButton, { uuid: 'prompt', steer });
  const cached = display();
  const render = (enabled: boolean, child = cached) => renderToStaticMarkup(
    createElement(RewindHandlerRefContext.Provider, { value: ref },
      createElement(RewindEnabledContext.Provider, { value: enabled }, child)),
  );
  assert.doesNotMatch(render(false), /class="message-rewind"/);
  assert.match(render(true), /class="message-rewind"/);
  assert.match(render(true, display(true)), /class="message-rewind"[^>]* disabled/);
});
