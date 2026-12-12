import { agyImageMentions, agyPastedPath } from '../agy/attachments';
import { findMentions } from '../shared/attachments';
import { parseCodexScreen, type CodexComposer } from './screen';

/**
 * Images in a Codex CLI message (probed 2026-12-12 with 0.177.3, scratch polish-probe/probe-image2.mjs). Codex does not
 * read an @-mention (its own @ list inserts the path as text; the model may open the file with a tool), but it attaches
 * an image whose path is pasted alone, as a terminal pastes a file dragged onto it (tui chat_composer/paste_input.rs:
 * a paste of 2–1000 characters that is one shell word naming an image file; spaces backslash-escaped): the box then
 * shows "[Image #N] " where the path went, Codex copies the file into its temp directory and the message carries the
 * picture (an input_image, kept in the rollout). Only once the session is live: the provisional box drawn while Codex
 * starts keeps a paste as text, and so does a model without image input. So Lectern pastes each mentioned image's path
 * first, into the empty box, then the text; the mentions stay in the text, as for Antigravity CLI.
 */
export const codexImageMentions = agyImageMentions;
/** A path as a terminal pastes a dropped file (Codex splits the paste as shell words and unescapes it). */
export const codexPastedPath = agyPastedPath;

/** "[Image #1] [Image #2] " at the start of a box (or a prompt's text): the images Lectern attached before the text. */
const LEADING_IMAGES = /^(?:\[Image #\d+\] ?)+/u;
/** The box's (or a prompt's) text after the placeholders of the images attached before it. */
export const withoutImages = (text: string) => text.replace(LEADING_IMAGES, '');

/** The box holds the first `count` images Lectern attached and nothing else. */
export function imagesAttached(composer: CodexComposer | undefined, count: number): boolean {
  return !!composer && (composer.images ?? 0) >= count && !withoutImages(composer.text).trim();
}
/** Where an image attach ends: attached, kept as text by Codex (refused), or not drawn yet. */
export function imageOutcome(frame: string, count: number): 'attached' | 'refused' | 'pending' {
  const composer = parseCodexScreen(frame).composer;
  if (imagesAttached(composer, count)) return 'attached';
  return composer && withoutImages(composer.text).trim() ? 'refused' : 'pending';
}

/**
 * A prompt's text as Lectern sent it: Codex writes the images' placeholders into the UserMessage's text (its
 * text_elements give their byte ranges) and the images as local_image parts. Each placeholder and the space after it
 * go, so the prompt reads as typed and claims the bubble Lectern showed for it.
 */
export function promptText(text: string, elements: unknown): string {
  const ranges = (Array.isArray(elements) ? elements : []).flatMap(element => {
    const range = (element as { byte_range?: { start?: unknown; end?: unknown }; placeholder?: unknown })?.byte_range;
    const placeholder = (element as { placeholder?: unknown })?.placeholder;
    return range && typeof range.start === 'number' && typeof range.end === 'number' && typeof placeholder === 'string' && /^\[Image #\d+\]$/u.test(placeholder)
      ? [{ start: range.start, end: range.end }] : [];
  }).sort((a, b) => b.start - a.start);
  if (!ranges.length) return text;
  let bytes = Buffer.from(text, 'utf8');
  for (const { start, end } of ranges) {
    if (start < 0 || end > bytes.length || start >= end) return text;
    const after = bytes[end] === 0x20 ? end + 1 : end;
    bytes = Buffer.concat([bytes.subarray(0, start), bytes.subarray(after)]);
  }
  return bytes.toString('utf8');
}
/** Whether a prompt's images are the ones its @-mentions name (Lectern attached them for those mentions, which show
 * them already), so only the text is shown. */
export const mentionsShowImages = (text: string, images: number) =>
  images > 0 && images === codexImageMentions(text).length && findMentions(text).length >= images;
