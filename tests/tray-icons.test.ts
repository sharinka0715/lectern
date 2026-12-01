import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';

function paeth(left: number, above: number, upperLeft: number) {
  const estimate = left + above - upperLeft;
  const a = Math.abs(estimate - left), b = Math.abs(estimate - above), c = Math.abs(estimate - upperLeft);
  if (a <= b && a <= c) return left;
  return b <= c ? above : upperLeft;
}

function decodeRgba(png: Buffer, size: number) {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0], '8-bit RGBA, standard filters and no interlacing');

  const chunks: Buffer[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') chunks.push(png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const encoded = inflateSync(Buffer.concat(chunks));
  const stride = size * 4;
  assert.equal(encoded.length, size * (stride + 1));
  const pixels = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    const row = y * (stride + 1);
    const filter = encoded[row];
    assert.ok(filter <= 4, `invalid PNG filter ${filter}`);
    for (let x = 0; x < stride; x++) {
      const index = y * stride + x;
      const left = x >= 4 ? pixels[index - 4] : 0;
      const above = y > 0 ? pixels[index - stride] : 0;
      const upperLeft = x >= 4 && y > 0 ? pixels[index - stride - 4] : 0;
      const predictors = [0, left, above, Math.floor((left + above) / 2), paeth(left, above, upperLeft)];
      pixels[index] = (encoded[row + x + 1] + predictors[filter]) & 0xff;
    }
  }
  return pixels;
}

for (const [name, size] of [['trayTemplate.png', 16], ['trayTemplate@2x.png', 32]] as const) {
  test(`${name} is a ${size}px black RGBA template with a transparent border`, () => {
    const pixels = decodeRgba(readFileSync(new URL(`../build/tray/${name}`, import.meta.url)), size);
    let opaque = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const index = (y * size + x) * 4;
        assert.deepEqual([...pixels.subarray(index, index + 3)], [0, 0, 0], `RGB at (${x}, ${y})`);
        const alpha = pixels[index + 3];
        if (x === 0 || y === 0 || x === size - 1 || y === size - 1) assert.equal(alpha, 0, `border at (${x}, ${y})`);
        if (alpha === 255) opaque++;
      }
    }
    const filled = opaque / (size * size);
    assert.ok(filled >= 0.25 && filled <= 0.75, `opaque pixels occupy ${filled * 100}%`);
  });
}
