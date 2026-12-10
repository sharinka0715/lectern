import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readTipCard, settingCard, TipCard, type TipCardData } from '../src/renderer/TipCard';
import { tip } from '../src/renderer/Tooltip';

const card: TipCardData = {
  title: 'Gemini', subtitle: 'As of 21:37',
  sections: [
    { items: [{ kind: 'meter', label: 'Gemini models', badge: 'current model', value: '82.37%', percent: 82.37, level: 'warn', name: 'Gemini 5h',
      foot: [{ icon: 'reset', text: 'Resets 00:20', muted: '2h 41m left', end: '17.63% left' }] }] },
    { items: [{ kind: 'meter', label: '', value: '71%', percent: 140, level: 'high', name: 'Five hours' }, { kind: 'fact', label: 'Prefix lifetime', value: '1h' }] },
    { items: [] },
    { items: [{ kind: 'text', text: 'Taken from the status line.', icon: 'info', tone: 'muted' }] },
  ],
  notes: ['Small print.'],
};

test('a card draws meters as labelled bars with their figures, and facts, sentences and notes apart', () => {
  const html = renderToStaticMarkup(createElement(TipCard, { card }));
  assert.match(html, /<div class="tip-head"><strong>Gemini<\/strong><\/div><p class="tip-subtitle">As of 21:37<\/p>/);
  // A meter: label with its badge, the figure, then the bar as an ARIA meter, then the line under it.
  assert.match(html, /<div class="tip-meter" data-level="warn"><div class="tip-meter-head"><span class="tip-meter-label"><span>Gemini models<\/span><span class="tip-badge">current model<\/span><\/span><span class="tip-meter-value">82.37%<\/span><\/div>/);
  assert.match(html, /<div class="tip-meter-track" role="meter" aria-label="Gemini 5h" aria-valuemin="0" aria-valuemax="100" aria-valuenow="82.37" aria-valuetext="82.37%"><span class="tip-meter-fill" style="--meter:82.37%"><\/span><\/div>/);
  assert.match(html, /<p class="tip-meter-foot"><svg[^>]*lucide-rotate-cw[^>]*>.*?<\/svg><span>Resets 00:20<\/span><span class="tip-muted">2h 41m left<\/span><span class="tip-meter-end">17.63% left<\/span><\/p>/);
  // Without a label the title row carries the figure; the bar is clamped to 100%.
  assert.match(html, /<div class="tip-meter" data-level="high"><div class="tip-meter-track" role="meter" aria-label="Five hours"[^>]*aria-valuenow="100"[^>]*><span class="tip-meter-fill" style="--meter:100%">/);
  assert.match(html, /<p class="tip-fact"><span>Prefix lifetime<\/span><span>1h<\/span><\/p>/);
  // An empty section is left out.
  assert.equal(html.match(/<section class="tip-section">/g)!.length, 3);
  assert.match(html, /<p class="tip-text" data-tone="muted"><svg[^>]*lucide-info[^>]*>.*?<\/svg><span>Taken from the status line.<\/span><\/p>/);
  assert.match(html, /<div class="tip-notes"><p>Small print.<\/p><\/div>/);
  // The notes end the card.
  assert.ok(html.endsWith('<div class="tip-notes"><p>Small print.</p></div>'));
  // A meter with nothing to show draws nothing.
  assert.equal(renderToStaticMarkup(createElement(TipCard, { card: { title: 'T', sections: [{ items: [{ kind: 'meter', label: '', value: '?', name: 'n' }] }] } })),
    '<div class="tip-head"><strong>T</strong></div><section class="tip-section"></section>');
});

test('an element carries its card as JSON beside the plain lines; malformed cards fall back to the lines', () => {
  const props = tip('Title', 'Line one\nLine two', card) as Record<string, string>;
  assert.equal(props['data-tip-detail'], 'Line one\nLine two');
  assert.deepEqual(readTipCard(props['data-tip-card']), card);
  assert.equal('data-tip-card' in tip('Title', 'Line'), false);
  for (const bad of [undefined, '', '{', '{"title":1,"sections":[]}', '{"title":"T"}', 'null']) assert.equal(readTipCard(bad), undefined);
  // A setting's card: empty lines are left out, the source muted, how to change it in small print.
  assert.deepEqual(settingCard('Model', 'Opus 5.5', ['What it does.', '', 'Ultracode is on.'], 'Reported by the status line.', 'Switch in Settings.'), {
    title: 'Model', value: 'Opus 5.5', notes: ['Switch in Settings.'], sections: [{ items: [
      { kind: 'text', text: 'What it does.' }, { kind: 'text', text: 'Ultracode is on.' },
      { kind: 'text', text: 'Reported by the status line.', icon: 'info', tone: 'muted' }] }] });
});
