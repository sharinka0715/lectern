import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_LIMIT, joinPieces, matchSpans, pieceAt, searchPattern } from '../src/renderer/conversation-search';

/** The matched text of `query` in `text`. */
const found = (text: string, query: string) => matchSpans(text, searchPattern(query)!).spans.map(([start, end]) => text.slice(start, end));

test('the query is literal text in any case; spaces match any whitespace', () => {
  assert.equal(searchPattern(''), undefined);
  assert.equal(searchPattern(' \n\t '), undefined, 'whitespace alone searches nothing');
  assert.deepEqual(found('Lighthouse, lighthouse and LIGHTHOUSE', 'lightHouse'), ['Lighthouse', 'lighthouse', 'LIGHTHOUSE']);
  assert.deepEqual(found('a.b axb a+b (x) [y] $1 ^z', 'a.b'), ['a.b'], 'a dot is a dot');
  for (const literal of ['a+b', '(x)', '[y]', '$1', '^z', '\\']) assert.equal(searchPattern(literal)!.test(`<${literal}>`), true, literal);
  assert.deepEqual(found('foo bar, foo\n  bar, foo bar, foobar', ' foo bar '), ['foo bar', 'foo\n  bar', 'foo bar'],
    'trimmed; a space matches a run of whitespace, a line break or a no-break space, but not nothing');
  assert.deepEqual(found('灯塔在海边，灯塔', '灯塔'), ['灯塔', '灯塔']);
  assert.deepEqual(found('Straße STRASSE', 'straße'), ['Straße'], 'simple case folding: no change in length');
});

test('matches do not overlap, and past the limit only "more" is told', () => {
  assert.deepEqual(found('aaaa', 'aa'), ['aa', 'aa']);
  const text = 'x '.repeat(SEARCH_LIMIT + 5);
  const { spans, more } = matchSpans(text, searchPattern('x')!);
  assert.equal(spans.length, SEARCH_LIMIT);
  assert.equal(more, true);
  assert.deepEqual(matchSpans('x x', searchPattern('x')!, 2), { spans: [[0, 1], [2, 3]], more: false }, 'exactly the limit is not more');
  const pattern = searchPattern('x')!;
  matchSpans('xxx', pattern);
  assert.equal(matchSpans('x', pattern).spans.length, 1, 'the pattern is reused from the start');
});

test('pieces of one block join, other blocks and the end of a scope stay apart, a line break is a newline', () => {
  const block = {}, other = {};
  // "**灯**塔": bold splits the word into two text nodes of one paragraph.
  const bold = joinPieces([{ text: '灯', block, item: 1 }, { text: '塔在这里', block, item: 2 }, 'end']);
  assert.deepEqual(found(bold.text, '灯塔'), ['灯塔']);
  assert.deepEqual(bold.items, [1, 2]);
  assert.deepEqual(bold.starts, [0, 1]);
  // Two list items: "foo" ends one, "bar" starts the next.
  const apart = joinPieces([{ text: 'foo', block, item: 1 }, { text: '\n', block: undefined, item: 2 }, { text: 'bar', block: other, item: 3 }]);
  assert.deepEqual(found(apart.text, 'foobar'), []);
  assert.deepEqual(found(apart.text, 'foo bar'), [], 'nor a space between blocks');
  const scopes = joinPieces([{ text: 'end of one message', block, item: 1 }, 'end', { text: 'start of the next', block, item: 2 }]);
  assert.deepEqual(found(scopes.text, 'message start'), [], 'one message and the next, even in the same kind of block');
  const lines = joinPieces([{ text: 'first line', block, item: 1 }, 'break', { text: 'second', block, item: 2 }]);
  assert.deepEqual(found(lines.text, 'line second'), ['line\nsecond'], '<br> reads as whitespace');
  assert.deepEqual(joinPieces([{ text: '', block, item: 1 }, { text: 'x', block, item: 2 }]).items, [2], 'empty text nodes are left out');
});

test('each match maps back to the pieces it starts and ends in', () => {
  const block = {};
  const joined = joinPieces([{ text: 'say ', block, item: 'a' }, { text: 'light', block, item: 'b' }, { text: 'house', block, item: 'c' }, 'end',
    { text: 'lighthouse', block, item: 'd' }]);
  const spans = matchSpans(joined.text, searchPattern('lighthouse')!).spans;
  const places = spans.map(([start, end]) => {
    const first = pieceAt(joined.starts, start), last = pieceAt(joined.starts, end - 1);
    return [joined.items[first], start - joined.starts[first], joined.items[last], end - joined.starts[last]];
  });
  assert.deepEqual(places, [['b', 0, 'c', 5], ['d', 0, 'd', 10]]);
  assert.equal(pieceAt([0], 7), 0);
  assert.equal(pieceAt([0, 4, 9, 9, 15], 9), 3, 'the last piece starting there (an empty one is never kept)');
  assert.equal(pieceAt([0, 4, 9], 3), 0);
  assert.equal(pieceAt([0, 4, 9], 100), 2);
});
