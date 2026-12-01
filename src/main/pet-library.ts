import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openPromise, type Entry, type ZipFile } from 'yauzl';
import { diagnostic } from '../diagnostics';
import { getLocale, t, type MessageKey } from '../shared/i18n';
import { validatePetAtlas } from '../shared/pet-atlas';
import type { PetInfo, PetSource } from '../shared/pet';

const manifestLimit = 64 * 1024;
const sheetLimit = 20 * 1024 * 1024;
const manifestName = 'pet.json';
const reasonKeys = {
  json: 'pet.reasonJson', sheet: 'pet.reasonSheet', size: 'pet.reasonSize',
  format: 'pet.reasonFormat', tooLarge: 'pet.reasonTooLarge', zip: 'pet.reasonZip',
} satisfies Record<string, MessageKey>;
type InvalidReason = keyof typeof reasonKeys;
class InvalidPet extends Error {
  constructor(readonly reason: InvalidReason) {
    super(t('pet.importInvalid', { reason: t(reasonKeys[reason]) }));
  }
}
const reasonOf = (error: unknown, fallback: InvalidReason) => error instanceof InvalidPet ? error.reason : fallback;
const existsError = (error: unknown) => (error as NodeJS.ErrnoException).code === 'EEXIST';
const missingError = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const sheetExtension = (name: string) => path.extname(name).toLowerCase();
const safeSheetName = (name: string) => name !== '.' && name !== '..' && !/[/\\\0]/.test(name) &&
  (process.platform !== 'win32' || !name.includes(':')) &&
  ['.webp', '.png'].includes(sheetExtension(name));
const normalizedId = (id: string) => id.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'pet';
const reservedName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
function exportId(id: string) {
  if (id && id !== '.' && id !== '..' && id.length <= 200 && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(id) && !reservedName.test(id)) return id;
  const slug = normalizedId(id);
  return reservedName.test(slug) ? `pet-${slug}` : slug;
}

function parseManifest(bytes: Buffer): Record<string, unknown> {
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Use the localized invalid-manifest error. */ }
  throw new InvalidPet('json');
}

function sheetNames(manifest: Record<string, unknown>) {
  const value = manifest.spritesheetPath;
  return typeof value === 'string' && safeSheetName(value) ? [value] : ['spritesheet.webp', 'spritesheet.png'];
}

/** Resolve each candidate relative to its pet directory before opening it. */
async function petFile(dir: string, name: string, max: number, reason: InvalidReason) {
  const file = path.join(dir, name);
  try {
    const resolved = await realpath(file);
    const relative = path.relative(dir, resolved);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new InvalidPet(reason);
    const info = await stat(resolved);
    if (!info.isFile()) throw new InvalidPet(reason);
    if (info.size > max) throw new InvalidPet('tooLarge');
    return resolved;
  } catch (error) {
    throw new InvalidPet(reasonOf(error, reason));
  }
}

async function petBytes(file: string, limit: number, reason: InvalidReason, headerOnly = false) {
  try {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new InvalidPet(reason);
      if (info.size > limit) throw new InvalidPet('tooLarge');
      const bytes = Buffer.alloc(Math.min(headerOnly ? manifestLimit : limit, info.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if ((await handle.stat()).size > limit) throw new InvalidPet('tooLarge');
      return bytes.subarray(0, offset);
    } finally { await handle.close(); }
  } catch (error) {
    throw new InvalidPet(reasonOf(error, reason));
  }
}

interface PetRecord {
  info: PetInfo;
  dir: string;
  sheetName: string;
  sheetPath: string;
  format: 'png' | 'webp';
}
function petInfo(record: PetRecord): PetInfo {
  return record.info.source === 'builtin'
    ? { ...record.info, displayName: t('pet.folioName'), description: t('pet.folioDescription') }
    : record.info;
}

async function readPet(dir: string, source: PetSource, name = path.basename(dir)): Promise<PetRecord> {
  dir = await realpath(dir).catch(() => { throw new InvalidPet('json'); });
  const manifestPath = await petFile(dir, manifestName, manifestLimit, 'json');
  const manifest = parseManifest(await petBytes(manifestPath, manifestLimit, 'json'));
  const candidates = sheetNames(manifest);
  let sheetName: string | undefined;
  for (const candidate of candidates) {
    const present = await lstat(path.join(dir, candidate)).then(() => true, error => {
      if (missingError(error)) return false;
      throw new InvalidPet('sheet');
    });
    if (present) { sheetName = candidate; break; }
  }
  if (!sheetName) throw new InvalidPet('sheet');
  const sheetPath = await petFile(dir, sheetName, sheetLimit, 'sheet');
  const header = await petBytes(sheetPath, sheetLimit, 'sheet', true);
  if (!header.length) throw new InvalidPet('format');
  const atlas = validatePetAtlas(header, sheetExtension(sheetName));
  if ('reason' in atlas) throw new InvalidPet(atlas.reason);
  const displayName = [manifest.displayName, manifest.name].find(value => typeof value === 'string' && value.trim());
  const info: PetInfo = {
    key: `${source}:${name}`, id: typeof manifest.id === 'string' ? manifest.id : name,
    displayName: (typeof displayName === 'string' ? displayName.trim() : name).slice(0, 60),
    description: typeof manifest.description === 'string' ? manifest.description.slice(0, 200) : '',
    source, version: atlas.version, url: `lectern-pet://${source}/${encodeURIComponent(name)}/spritesheet`,
  };
  return { info, dir, sheetName, sheetPath, format: atlas.format };
}

async function zipBytes(zip: ZipFile, entry: Entry, limit: number): Promise<Buffer> {
  if (entry.uncompressedSize > limit) throw new InvalidPet('tooLarge');
  if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw new InvalidPet('zip');
  const stream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new InvalidPet('tooLarge');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function extractZip(file: string, dir: string) {
  const zip = await openPromise(file, { autoClose: false, strictFileNames: true });
  try {
    if (zip.entryCount > 64) throw new InvalidPet('zip');
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (name.startsWith('/') || /[\\\0]/.test(name) ||
          name.split('/').some(part => part === '..' || /^[a-z]:/i.test(part)) || entries.has(name)) throw new InvalidPet('zip');
      entries.set(name, entry);
    }
    let prefix = '';
    let manifest = entries.get(manifestName);
    if (!manifest) {
      const roots = new Set([...entries.keys()].map(name => name.split('/')[0]));
      if (roots.size !== 1) throw new InvalidPet('zip');
      prefix = `${[...roots][0]}/`;
      manifest = entries.get(prefix + manifestName);
    }
    if (!manifest) throw new InvalidPet('zip');
    const bytes = await zipBytes(zip, manifest, manifestLimit);
    const name = sheetNames(parseManifest(bytes)).find(name => entries.has(prefix + name));
    if (!name) throw new InvalidPet('sheet');
    const image = await zipBytes(zip, entries.get(prefix + name)!, sheetLimit);
    // Use only the validated basenames, never archive-provided directory paths.
    await writeFile(path.join(dir, manifestName), bytes);
    await writeFile(path.join(dir, name), image);
  } finally { zip.close(); }
}

export class PetLibrary {
  private records = new Map<string, PetRecord>();
  private pending = Promise.resolve();
  private readonly importedDir: string;

  constructor(private readonly options: { builtinDir: string; codexHome: string; userData: string; tempDir: string }) {
    this.importedDir = path.join(options.userData, 'pets');
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work);
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  private async scan(dir: string, source: PetSource, name: string, parent?: string) {
    try {
      if (parent && await realpath(dir) !== path.join(parent, name)) throw new InvalidPet('json');
      return await readPet(dir, source, name);
    } catch (error) {
      diagnostic.event('pet.invalid', { source, reason: reasonOf(error, 'json') }, 'warn');
    }
  }

  list(): Promise<PetInfo[]> {
    return this.serialize(async () => {
      const groups: PetRecord[][] = [[], [], []];
      const builtin = await this.scan(this.options.builtinDir, 'builtin', 'folio');
      if (builtin) groups[0].push(builtin);
      const roots = [path.join(this.options.codexHome, 'pets'), this.importedDir];
      for (const [index, root] of roots.entries()) {
        const source = index === 0 ? 'codex' : 'imported';
        // Do not follow a substituted pets root or a linked child folder.
        const children = await lstat(root).then(info => info.isDirectory() ? readdir(root, { withFileTypes: true }) : [], () => []).catch(() => []);
        if (!children.length) continue;
        const parent = await realpath(root).catch(() => undefined);
        if (!parent) continue;
        const names = children.filter(child => child.isDirectory()).map(child => child.name).sort();
        for (const name of source === 'codex' ? names.slice(0, 100) : names) {
          const record = await this.scan(path.join(parent, name), source, name, parent);
          if (record) groups[index + 1].push(record);
        }
      }
      this.records = new Map(groups.flat().map(record => [record.info.key, record]));
      return groups.flatMap(group => group.map(petInfo).sort((a, b) => a.displayName.localeCompare(b.displayName, getLocale())));
    });
  }

  get(key: string) {
    const record = this.records.get(key);
    return record && petInfo(record);
  }

  /** Recheck the selected pet using the same directory boundary as the scan. */
  refresh(key: string): Promise<void> {
    return this.serialize(async () => {
      const current = this.records.get(key);
      if (!current) return;
      const result = await this.scan(current.dir, current.info.source, path.basename(current.dir), path.dirname(current.dir));
      if (result) this.records.set(key, result);
      else this.records.delete(key);
    });
  }

  async response(url: string): Promise<Response> {
    const match = /^lectern-pet:\/\/(builtin|codex|imported)\/([^/?#]+)\/spritesheet$/.exec(url);
    if (match) {
      try {
        const record = this.records.get(`${match[1]}:${decodeURIComponent(match[2])}`);
        if (record && await realpath(record.dir) === record.dir) {
          const file = await petFile(record.dir, record.sheetName, sheetLimit, 'sheet');
          if (file === record.sheetPath) {
            const bytes = await petBytes(file, sheetLimit, 'sheet');
            if ('version' in validatePetAtlas(bytes, sheetExtension(record.sheetName)))
              return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': `image/${record.format}`, 'Cache-Control': 'no-store' } });
          }
        }
      } catch { /* Unavailable assets and unrecognized requests both return 404. */ }
    }
    return new Response(null, { status: 404 });
  }

  import(file: string): Promise<PetInfo> {
    return this.serialize(async () => {
      const zip = path.extname(file).toLowerCase() === '.zip';
      const source = zip ? 'zip' : 'folder';
      let temp: string | undefined, target: string | undefined;
      try {
        const name = path.basename(file, zip ? path.extname(file) : undefined);
        if (zip) {
          temp = await mkdtemp(path.join(this.options.tempDir, 'lectern-pet-'));
          await extractZip(file, temp);
        }
        const record = await readPet(temp ?? file, 'imported', name);
        const manifestPath = await petFile(record.dir, manifestName, manifestLimit, 'json');
        const manifest = await petBytes(manifestPath, manifestLimit, 'json');
        const image = await petBytes(record.sheetPath, sheetLimit, 'sheet');
        const slug = normalizedId(record.info.id);
        const base = process.platform === 'win32' && reservedName.test(slug) ? `pet-${slug}` : slug;
        await mkdir(this.importedDir, { recursive: true, mode: 0o700 });
        if (!(await lstat(this.importedDir)).isDirectory()) throw new InvalidPet('json');
        for (let number = 1; !target; number++) {
          const id = number === 1 ? base : `${base}-${number}`;
          const candidate = path.join(this.importedDir, id);
          try { await mkdir(candidate, { mode: 0o700 }); target = candidate; }
          catch (error) { if (!existsError(error)) throw error; }
        }
        await writeFile(path.join(target, manifestName), manifest, { flag: 'wx' });
        await writeFile(path.join(target, record.sheetName), image, { flag: 'wx' });
        const imported = await readPet(target, 'imported');
        this.records.set(imported.info.key, imported);
        diagnostic.event('pet.import', { source, success: true }, 'info');
        return imported.info;
      } catch (error) {
        if (target) await rm(target, { recursive: true, force: true }).catch(() => {});
        const reason = reasonOf(error, zip ? 'zip' : 'json');
        diagnostic.event('pet.import', { source, success: false, reason }, 'warn');
        throw new InvalidPet(reason);
      } finally {
        if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  export(key: string, directory: string): Promise<string> {
    return this.serialize(async () => {
      const record = this.records.get(key);
      let created: string | undefined;
      try {
        if (!record || await realpath(record.dir) !== record.dir) throw new InvalidPet('sheet');
        const { id, displayName, description } = petInfo(record);
        const name = exportId(id);
        const target = path.join(directory, name);
        const imagePath = await petFile(record.dir, record.sheetName, sheetLimit, 'sheet');
        const image = await petBytes(imagePath, sheetLimit, 'sheet');
        await mkdir(target);
        created = target;
        await writeFile(path.join(target, manifestName), JSON.stringify({ id, displayName, description, spritesheetPath: record.sheetName }, null, 2) + '\n', { flag: 'wx' });
        await writeFile(path.join(target, record.sheetName), image, { flag: 'wx' });
        diagnostic.event('pet.export', { source: record.info.source, success: true }, 'info');
        return target;
      } catch (error) {
        if (created) await rm(created, { recursive: true, force: true }).catch(() => {});
        const exists = !created && existsError(error);
        diagnostic.event('pet.export', { source: record?.info.source, success: false, reason: exists ? 'exists' : reasonOf(error, 'sheet') }, 'warn');
        throw new Error(exists && record ? t('pet.exportExists', { id: exportId(record.info.id) }) : t('pet.exportFailed'));
      }
    });
  }

  remove(key: string): Promise<void> {
    return this.serialize(async () => {
      const record = this.records.get(key);
      try {
        if (record?.info.source !== 'imported') throw new Error();
        const dir = path.join(this.importedDir, path.basename(record.dir));
        if (!(await lstat(this.importedDir)).isDirectory() || await realpath(dir) !== record.dir) throw new Error();
        await rm(dir, { recursive: true });
        this.records.delete(key);
        diagnostic.event('pet.remove', { source: 'imported', success: true }, 'info');
      } catch {
        diagnostic.event('pet.remove', { source: record?.info.source, success: false, reason: 'remove' }, 'warn');
        throw new Error(t('pet.removeFailed'));
      }
    });
  }
}
