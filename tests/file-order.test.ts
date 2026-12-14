import assert from 'node:assert/strict';
import test from 'node:test';
import { compareFileEntries, compareFileNames, compareFilePaths, LISTING_CHUNK, listingChunk, listingPage } from '../src/shared/file-order';
import { localeTag, setLocale } from '../src/shared/i18n';

const sorted = (names: string[], locale?: string) => [...names].sort((a, b) => compareFileNames(a, b, locale));

test('names of different case sort together, the same letters ignoring case first', () => {
  assert.deepEqual(sorted(['b', 'C', 'B.txt', 'a', 'Ab', 'c', 'A', 'aa']), ['a', 'A', 'aa', 'Ab', 'b', 'B.txt', 'c', 'C']);
  // Byte order would give B, Readme.md, a, b: upper case first.
  assert.deepEqual(sorted(['b', 'Readme.md', 'a', 'B']), ['a', 'b', 'B', 'Readme.md']);
});

test('names starting with "." come first, ahead of other punctuation', () => {
  assert.deepEqual(sorted(['src', '_build', '-x', '.git', 'Makefile', '.env', '..dots', '.Env', '1st', '~tmp']),
    ['..dots', '.env', '.Env', '.git', '_build', '-x', '~tmp', '1st', 'Makefile', 'src']);
});

test('numbers compare by value; names equal by value put the shorter first', () => {
  assert.deepEqual(sorted(['file10', 'file2', 'file1', 'file02', 'File3', 'v1.10', 'v1.9']), ['file1', 'file2', 'file02', 'File3', 'file10', 'v1.9', 'v1.10']);
});

test('Chinese names follow the locale: pinyin in zh-CN, code point order in English', () => {
  const names = ['张三', 'apple', '阿里', 'Zebra', '中文', '1.txt', '.隐藏'];
  assert.deepEqual(sorted(names, 'zh-CN'), ['.隐藏', '1.txt', '阿里', '张三', '中文', 'apple', 'Zebra']);
  assert.deepEqual(sorted(names, 'en-US'), ['.隐藏', '1.txt', 'apple', 'Zebra', '中文', '张三', '阿里']);
  const previous = localeTag() === 'zh-CN' ? 'zh-CN' : 'en';
  try {
    setLocale('en');
    assert.deepEqual(sorted(names), sorted(names, 'en-US'), 'the interface language by default');
    setLocale('zh-CN');
    assert.deepEqual(sorted(names), sorted(names, 'zh-CN'));
  } finally { setLocale(previous); }
});

test('names the collator finds equal still have one order', () => {
  const names = ['README', 'readme', 'ReadMe', 'é', 'é', 'E'];
  const once = sorted(names);
  assert.deepEqual(once, ['é', 'é', 'E', 'readme', 'ReadMe', 'README']);
  assert.deepEqual(sorted([...names].reverse()), once, 'the input order does not matter');
  for (const a of names) for (const b of names) {
    assert.equal(Math.sign(compareFileNames(a, b)) + Math.sign(compareFileNames(b, a)), 0, `${a} / ${b}`);
    assert.equal(compareFileNames(a, b) === 0, a === b);
  }
});

test('folders come before files; paths follow the explorer tree', () => {
  const entries = [{ name: 'b.txt', kind: 'file' }, { name: 'Zoo', kind: 'directory' }, { name: '.env', kind: 'file' }, { name: 'a', kind: 'directory' },
    { name: '.git', kind: 'directory' }, { name: 'A.md', kind: 'file' }];
  assert.deepEqual(entries.sort(compareFileEntries).map(entry => entry.name), ['.git', 'a', 'Zoo', '.env', 'A.md', 'b.txt']);
  const paths = ['src/b.ts', 'README.md', 'src/a/x.ts', 'src/', 'img.png', '.github/ci.yml', 'src/A.ts', 'notes/', 'src/a/'];
  assert.deepEqual(paths.sort((a, b) => compareFilePaths(a, b)),
    ['.github/ci.yml', 'notes/', 'src/', 'src/a/', 'src/a/x.ts', 'src/A.ts', 'src/b.ts', 'img.png', 'README.md']);
  assert.ok(compareFilePaths('src', 'src.ts', true, false) < 0, 'a folder named by its flag');
  assert.equal(compareFilePaths('a/b', 'a/b'), 0);
});

test('a page of a sorted read continues in it, then at the next read', () => {
  const read = Array.from({ length: 600 }, (_, i) => i);
  assert.deepEqual(listingPage(read, 0, 250, false), { items: read.slice(0, 250), nextOffset: 250 });
  assert.deepEqual(listingPage(read, 500, 250, false), { items: read.slice(500) });
  assert.deepEqual(listingPage(read, 500, 250, true), { items: read.slice(500), nextOffset: LISTING_CHUNK }, 'names left out do not move the next read');
  assert.deepEqual(listingPage(read, 1, 250, false), { items: read.slice(1, 251), nextOffset: 251 });
  assert.deepEqual(listingPage(read, LISTING_CHUNK + 250, 250, true), { items: read.slice(250, 500), nextOffset: LISTING_CHUNK + 500 });
  assert.deepEqual([listingChunk(0), listingChunk(LISTING_CHUNK - 1), listingChunk(LISTING_CHUNK), listingChunk(2 * LISTING_CHUNK + 7)], [0, 0, LISTING_CHUNK, 2 * LISTING_CHUNK]);
});
