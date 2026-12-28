import { ChevronsDownUp, Copy, CornerDownLeft, Download, FileText, Link, Quote, TextSelect } from "lucide-react";
import type { ChatMessage, ToolBlock } from "../shared/types";
import { copyWithToast, type MenuEntry } from "./ContextMenu";
import { t } from '../shared/i18n';
import { selectionWithFormulas, textWithFormulas } from "./markdown-math";
import { answerText } from "../shared/reply-process";

import type { OpenPath } from './artifact-paths';
const icon = (Icon: typeof Copy) => <Icon size={14} />;

/** Selected text inside this element only; a selection elsewhere is ignored. */
export function selectionWithin(element: Element): string {
  const selection = globalThis.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.anchorNode || !element.contains(selection.anchorNode)) return "";
  return selectionWithFormulas(selection);
}

/** What sits under the pointer: a verified file reference, a link or a code block. */
export function pointedContent(target: EventTarget | null) {
  const element = typeof Element !== "undefined" && target instanceof Element ? target : null;
  const file = element?.closest("[data-file-path]")?.getAttribute("data-file-path") ?? undefined;
  const href = element?.closest("a[href]")?.getAttribute("href") ?? undefined;
  const codeBlock = element?.closest(".code-block");
  const code = codeBlock?.getAttribute("data-code-source") ?? codeBlock?.querySelector("pre")?.textContent ?? element?.closest("pre")?.textContent ?? undefined;
  return { file, href: href && /^(?:https?|mailto):/i.test(href) ? href : undefined, code };
}

export function fileEntries(file: string | undefined, onOpenPath: OpenPath, workspaceId?: string): MenuEntry[] {
  if (!file) return [];
  return [
    { label: t('composer.previewFile'), icon: icon(FileText), onSelect: () => onOpenPath(file) },
    { label: t('composer.copyFilePath'), icon: icon(Copy), onSelect: () => copyWithToast(file) },
    ...(workspaceId ? [
      { label: t('files.downloadAndOpen'), icon: icon(Download), onSelect: () => window.desktop.downloadArtifact(workspaceId, file, { mode: 'open' }) },
      { label: t('files.saveAs'), icon: icon(Download), onSelect: () => window.desktop.downloadArtifact(workspaceId, file, { mode: 'saveAs' }) },
    ] : []),
    "separator",
  ];
}

export function messageMenu(event: { currentTarget: Element; target: EventTarget | null }, message: ChatMessage, options: {
  markdown: string; workspaceId?: string; onOpenPath: OpenPath; onRewind?: (uuid: string) => void; onQuote?: (text: string) => void;
}): MenuEntry[] {
  const selected = selectionWithin(event.currentTarget).trim();
  const { file, href, code } = pointedContent(event.target);
  const user = message.role === "user";
  const content = event.currentTarget.querySelector(".message-content") as HTMLElement | null;
  const plain = content ? textWithFormulas(content).trim() : message.text;
  return [
    !!selected && { label: t('composer.copySelection'), icon: icon(TextSelect), onSelect: () => copyWithToast(selected) },
    ...fileEntries(file, options.onOpenPath, options.workspaceId),
    !!href && { label: t('composer.copyLink'), icon: icon(Link), onSelect: () => copyWithToast(href) },
    !!code && { label: t('composer.copyCodeBlock'), icon: icon(Copy), onSelect: () => copyWithToast(code.replace(/\n$/, "")) },
    "separator",
    !!options.markdown && { label: t(user ? 'composer.copyMessage' : 'composer.copyMarkdown'), icon: icon(Copy), onSelect: () => copyWithToast(options.markdown) },
    !user && !!plain && { label: t('composer.copyPlain'), icon: icon(FileText), onSelect: () => copyWithToast(plain) },
    // A `!` command's reply may be only what it printed (in `markdown`); a reply with its work folded (Antigravity CLI) quotes its answers.
    !!options.onQuote && !!(selected || answerText(message) || options.markdown) && { label: t('composer.quote'), icon: icon(Quote), onSelect: () => options.onQuote!(selected || answerText(message) || options.markdown) },
    "separator",
    user && !!options.onRewind && !!message.rewindUuid && { label: t('composer.rewindHere'), icon: icon(CornerDownLeft), onSelect: () => options.onRewind!(message.rewindUuid!),
      ...(message.steer && { disabled: true, hint: t('codexCommands.rewindSteerReason') }) },
  ].filter(Boolean) as MenuEntry[];
}

/** Bash shows its command; other tools their input as recorded. */
export function toolCommand(tool: ToolBlock): string | undefined {
  try {
    const input = JSON.parse(tool.input);
    return typeof input?.command === "string" ? input.command : undefined;
  } catch { return undefined; }
}

export function toolMenu(event: { currentTarget: Element; target: EventTarget | null }, tool: ToolBlock, options: {
  file?: string; open: boolean; toggle(): void; onOpenPath: OpenPath; workspaceId?: string;
}): MenuEntry[] {
  const selected = selectionWithin(event.currentTarget).trim();
  const command = toolCommand(tool);
  return [
    !!selected && { label: t('composer.copySelection'), icon: icon(TextSelect), onSelect: () => copyWithToast(selected) },
    ...fileEntries(pointedContent(event.target).file ?? options.file, options.onOpenPath, options.workspaceId),
    { label: t(options.open ? 'composer.collapseDetails' : 'composer.expandDetails'), icon: icon(ChevronsDownUp), onSelect: options.toggle },
    "separator",
    command !== undefined && { label: t('composer.copyCommand'), icon: icon(Copy), onSelect: () => copyWithToast(command) },
    { label: t(command !== undefined ? 'composer.copyFullInput' : 'composer.copyInput'), icon: icon(Copy), onSelect: () => copyWithToast(tool.input) },
    tool.result !== undefined && { label: t('composer.copyOutput'), icon: icon(Copy), onSelect: () => copyWithToast(tool.result!) },
  ].filter(Boolean) as MenuEntry[];
}
