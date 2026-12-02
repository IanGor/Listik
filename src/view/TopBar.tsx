/** Sidebar symbol shared by navigation entry points. */
export function NavigationIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="4" />
      <path d="M9 4v16M5.8 8h.4M5.8 12h.4" stroke-linecap="round" />
    </svg>
  );
}

const STAR = 'M12 3.6l2.55 5.2 5.75.84-4.16 4.05.98 5.72L12 16.7l-5.12 2.7.98-5.72L3.7 9.64l5.75-.84z';

/** A five-pointed star: outlined or filled for favorites. */
export function Star(props: { filled: boolean; size: number }) {
  return (
    <svg width={props.size} height={props.size} viewBox="0 0 24 24" fill={props.filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
      <path d={STAR} />
    </svg>
  );
}
