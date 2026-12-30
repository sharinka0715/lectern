// Prints the GitHub Release body for one version from src/shared/release-notes.ts.
//   npx tsx scripts/release-notes-md.ts            → the version in package.json
//   npx tsx scripts/release-notes-md.ts v0.2.0     → that version (a tag works too)
// Exits non-zero when the version has no entry, so a tag cannot ship without notes.
import { readFileSync } from 'node:fs';
import { releaseItemText, releaseNotes, type ReleaseItem } from '../src/shared/release-notes';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const version = (process.argv[2] ?? manifest.version).replace(/^v/, '');
const note = releaseNotes.find(entry => entry.version === version);
if (!note) {
  console.error(`No entry for ${version} in src/shared/release-notes.ts`);
  process.exit(1);
}
// Both languages: the Release page and the in-app update prompt show the same body.
// Items without English yet (allowed only before release) repeat the Chinese.
const lines: string[] = [];
const list = (title: string, items: ReleaseItem[], locale: 'zh-CN' | 'en') => {
  if (!items.length) return;
  lines.push(`## ${title}`, '', ...items.map((item, i) => `${i + 1}. ${releaseItemText(item, locale)}`), '');
};
list('新功能', note.features, 'zh-CN');
list('变化', note.changes ?? [], 'zh-CN');
list('问题修复', note.fixes, 'zh-CN');
list('New features', note.features, 'en');
list('Changes', note.changes ?? [], 'en');
list('Fixes', note.fixes, 'en');
lines.push('---', '',
  '请从本次发布下载 `SHA256SUMS`，将 `FILE` 换成安装包文件名。在 macOS 上运行 `shasum -a 256 FILE`，在 Linux 上运行 `sha256sum FILE`，将结果与清单中同名文件的摘要逐字核对。', '',
  'Download `SHA256SUMS` from this release. Replace `FILE` with the installer filename and run `shasum -a 256 FILE` on macOS or `sha256sum FILE` on Linux. Compare the result with the digest for that filename in the list.', '',
  '如果安装包未经 Developer ID 签名和公证，macOS 可能会提示无法打开。请先确认来源可信。', '',
  'If the build lacks Developer ID signing and notarization, macOS may warn when you open it. Check the source before proceeding.', '');
process.stdout.write(lines.join('\n'));
