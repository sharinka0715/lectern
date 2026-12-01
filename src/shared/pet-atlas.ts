type Format = 'png' | 'webp';
type AtlasSize = { width: number; height: number; format: Format };
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function readPetAtlas(bytes: Buffer): AtlasSize | undefined {
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), format: 'png' };
  }
  if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return;
  const size = bytes.readUInt32LE(16);
  if (bytes.readUInt32LE(4) < 12 + size + (size % 2)) return;
  switch (bytes.toString('ascii', 12, 16)) {
    case 'VP8 ':
      if (size >= 10 && bytes.length >= 30 && !(bytes[20] & 1) && bytes.readUIntBE(23, 3) === 0x9d012a) {
        return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff, format: 'webp' };
      }
      break;
    case 'VP8L':
      if (size >= 5 && bytes.length >= 25 && bytes[20] === 0x2f) {
        const bits = bytes.readUInt32LE(21);
        if (bits >>> 29 === 0) return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, format: 'webp' };
      }
      break;
    case 'VP8X':
      if (size === 10 && bytes.length >= 30) {
        return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1, format: 'webp' };
      }
      break;
  }
}

type AtlasValidation = { version: 1 | 2; format: Format } | { reason: 'format' | 'size' };
export function validatePetAtlas(bytes: Buffer, extension: string): AtlasValidation {
  const size = readPetAtlas(bytes);
  if (!size || extension.toLowerCase() !== `.${size.format}`) return { reason: 'format' } as const;
  if (size.width === 1536 && size.height === 1872) return { version: 1, format: size.format } as const;
  if (size.width === 1536 && size.height === 2288) return { version: 2, format: size.format } as const;
  return { reason: 'size' } as const;
}
