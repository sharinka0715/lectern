/**
 * The text Claude Code records for a prompt pasted into its input box. Its paste
 * handler (2.1.300–2.1.330) turns CR and CRLF into LF and every tab into four spaces, so
 * "a\tb" sent from the chat is saved as "a    b". Outer whitespace is not part of
 * the prompt. Other whitespace counts: different prompts are never conflated.
 */
export function nativePromptText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').trim();
}

/** A chat send and the user record Claude Code saved for it. */
export function samePrompt(sent: string, recorded: string): boolean {
  return nativePromptText(sent) === nativePromptText(recorded);
}

/** A paste Claude Code collapsed in the input box ("[Pasted text #1 +29 lines]") is saved expanded,
 * as `\n\n<pasted_content id="…">\n…\n</pasted_content id="…">\n\n` in place of the placeholder (2.1.332
 * and 2.1.333; 2.1.300 saved it bare). The prompt is the text with the pasted lines in its place, which
 * is also what its /rewind row shows ("pasted line 1…"). */
export function expandPastes(text: string): string {
  return text.includes('<pasted_content ')
    ? text.replace(/\n{0,2}<pasted_content id="([^"\n]*)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n{0,2}/gu, (_whole, _id, body: string) => body)
    : text;
}
