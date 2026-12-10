/** "Collapse all", VS Code's glyph (its codicon collapse-all): a box with a minus, another box stacked behind it.
 * Drawn on lucide's 24-unit grid and stroke, so it sits among the other header icons. */
export function CollapseAllIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="lucide" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 3h12a2 2 0 0 1 2 2v12" />
      <rect width="14" height="14" x="3" y="7" rx="2" />
      <path d="M7 14h6" />
    </svg>
  );
}
