import { posix } from 'node:path';
import { findMentions } from '../shared/attachments';

/**
 * Images in an Antigravity CLI message. agy does not read an @-mention (its own @ list inserts the path as text, which
 * the model may open with a tool), but it attaches an image whose path is pasted alone, as a terminal pastes a file
 * dragged onto it: "▸ 📎 1 media attached" shows above the box and the image goes out with the next message (agy
 * 1.5.27; other files pasted that way stay text). So Lectern pastes each mentioned image's path first, then the text.
 */
export const AGY_IMAGE = /\.(?:png|jpe?g|gif|webp|bmp)$/iu;

/** The images the message's @-mentions name, as agy takes them: absolute, `~/`, or relative to the folder (`cwd`). */
export function agyImageMentions(text: string, cwd?: string): string[] {
  return findMentions(text).flatMap(mention => !AGY_IMAGE.test(mention.path) ? []
    : [mention.path.startsWith('/') || mention.path.startsWith('~/') || !cwd ? mention.path : posix.join(cwd, mention.path)]);
}

/** A path as a terminal pastes a dropped file: a backslash before anything but letters, digits and `_ . / ~ + -`. */
export function agyPastedPath(path: string): string {
  return path.replace(/[^\p{L}\p{M}\p{N}_./~+-]/gu, char => `\\${char}`);
}
