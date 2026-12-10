/** "Add SSH machine": lucide's server with a plus in place of the lower unit's right end (lucide has no server-plus).
 * Drawn on lucide's 24-unit grid and stroke, so it sits among the other header icons. */
export function ServerPlusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="lucide" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
      <path d="M12 22H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h8" />
      <path d="M6 6h.01M6 18h.01M18 14v8M14 18h8" />
    </svg>
  );
}
