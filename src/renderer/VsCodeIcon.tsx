/** Crisp monochrome VS Code ribbon mark matching 14px–16px toolbar and menu icons. */
export function VsCodeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M17 2 22 4.4v15.2L17 22l-8.6-7.9-4.2 3.4-2-1.9L6.1 12 2.2 8.4l2-1.9 4.2 3.4L17 2Zm0 5.2L11.1 12 17 16.8V7.2Z"
      />
    </svg>
  );
}
