import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readPetAtlas, validatePetAtlas } from '../src/shared/pet-atlas';

function png(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function webp(tag: 'VP8 ' | 'VP8L' | 'VP8X', width: number, height: number) {
  const size = tag === 'VP8L' ? 5 : 10;
  const bytes = Buffer.alloc(20 + size + (size % 2));
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WEBP' + tag, 8);
  bytes.writeUInt32LE(size, 16);
  if (tag === 'VP8 ') {
    bytes.set([0x9d, 1, 0x2a], 23);
    bytes.writeUInt16LE(width, 26);
    bytes.writeUInt16LE(height, 28);
  } else if (tag === 'VP8L') {
    bytes[20] = 0x2f;
    bytes.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
  } else {
    bytes.writeUIntLE(width - 1, 24, 3);
    bytes.writeUIntLE(height - 1, 27, 3);
  }
  return bytes;
}

test('Folio is a 1536×1872 WebP atlas', async () => {
  const bytes = await readFile('build/pets/folio/spritesheet.webp');
  assert.deepEqual(readPetAtlas(bytes.subarray(0, 65536)), { width: 1536, height: 1872, format: 'webp' });
  assert.deepEqual(validatePetAtlas(bytes, '.webp'), { version: 1, format: 'webp' });
});

test('PNG and all three WebP chunk formats support both atlas versions', () => {
  for (const [version, height] of [[1, 1872], [2, 2288]]) {
    assert.deepEqual(validatePetAtlas(png(1536, height), '.PNG'), { version, format: 'png' });
    for (const tag of ['VP8 ', 'VP8L', 'VP8X'] as const) {
      assert.deepEqual(validatePetAtlas(webp(tag, 1536, height), '.WEBP'), { version, format: 'webp' });
    }
  }
});

test('invalid sizes, truncated headers and mismatched extensions are rejected', () => {
  assert.deepEqual(validatePetAtlas(png(1536, 208), '.png'), { reason: 'size' });
  assert.deepEqual(validatePetAtlas(webp('VP8X', 100, 1872), '.webp'), { reason: 'size' });
  assert.deepEqual(validatePetAtlas(png(1536, 1872), '.webp'), { reason: 'format' });
  assert.deepEqual(validatePetAtlas(webp('VP8L', 1536, 1872), '.png'), { reason: 'format' });
  for (const header of [png(1536, 1872).subarray(0, 32), ...(['VP8 ', 'VP8L', 'VP8X'] as const)
    .map(tag => webp(tag, 1536, 1872).subarray(0, 24))]) assert.equal(readPetAtlas(header), undefined);
});
