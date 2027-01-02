/** Hollow broadcast death mark, with no sword blades or handles. */
export function DeathIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      className="death-stat-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m5 2.5 7 7 7-7 2.5 2.5-7 7 7 7-2.5 2.5-7-7-7 7-2.5-2.5 7-7-7-7Z" />
    </svg>
  );
}
