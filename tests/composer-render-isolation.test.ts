import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement, useContext } from 'react';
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
  // New messages list triggers update.
  assert.equal(shouldTranscriptUpdate(base, { ...base, messages: [...messages] }), true);
  // Rewind toggling triggers update so RewindEnabledContext propagates to user rewind buttons.
  assert.equal(shouldTranscriptUpdate(base, { ...base, onRewind: undefined }), true);
  // Empty transcript (welcome/loading screen) still updates when children change.
  const empty = { ...base, messages: [] };
  assert.equal(shouldTranscriptUpdate(empty, { ...empty, children: { kind: 'loading' } }), true);
});

test('RewindEnabledContext and RewindHandlerRefContext decouple rewind toggle from MessageDisplay props', () => {
  function Leaf() {
    const enabled = useContext(RewindEnabledContext);
    const handlerRef = useContext(RewindHandlerRefContext);
    return createElement('span', null, enabled && handlerRef.current ? 'rewind-on' : 'rewind-off');
  }
  const ref = { current: () => {} };
  const render = (enabled: boolean) => renderToStaticMarkup(
    createElement(RewindHandlerRefContext.Provider, { value: ref },
      createElement(RewindEnabledContext.Provider, { value: enabled }, createElement(Leaf))),
  );
  assert.equal(render(false), '<span>rewind-off</span>');
  assert.equal(render(true), '<span>rewind-on</span>');
  // ConversationTranscript must not pass a toggling `onRewind` prop directly to MessageDisplay.
  const transcriptSrc = readFileSync(new URL('../src/renderer/ConversationTranscript.tsx', import.meta.url), 'utf8');
  const displayCall = transcriptSrc.match(/<MessageDisplay[\s\S]*?\/>/)?.[0] ?? '';
  assert.ok(displayCall.length > 0);
  assert.doesNotMatch(displayCall, /\bonRewind=/, 'MessageDisplay must read rewind enablement via RewindEnabledContext');
});

test('heavy workbench shell components are wrapped in React.memo to isolate composer typing', () => {
  for (const [file, name] of [
    ['SidebarTree.tsx', 'SidebarTree'],
    ['SidePanelView.tsx', 'RightPanel'],
    ['ChatTabs.tsx', 'ChatTabs'],
    ['ActivityBar.tsx', 'ActivityBar'],
    ['ActivityFloat.tsx', 'ActivityFloat'],
    ['WindowTitlebar.tsx', 'WindowTitlebar'],
  ] as const) {
    const src = readFileSync(new URL(`../src/renderer/${file}`, import.meta.url), 'utf8');
    assert.match(src, new RegExp(`export const ${name} = memo\\(`), `${file} should export memoized ${name}`);
  }
});
