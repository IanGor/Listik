const SEP = ' › ';

/**
 * Ancestor path for a narrow row. The whole path stays when it fits.
 * Otherwise leading ancestors are dropped and the visible text starts
 * with an ellipsis, so the nearest ancestors remain.
 */
export function tailPath(parts: readonly string[], fits: (text: string) => boolean): string {
  if (parts.length === 0) return '';
  const full = parts.join(SEP);
  if (fits(full)) return full;
  for (let i = 1; i < parts.length; i++) {
    const tail = `…${SEP}${parts.slice(i).join(SEP)}`;
    if (fits(tail)) return tail;
  }
  const last = parts[parts.length - 1];
  let lo = 0;
  let hi = last.length;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = `…${last.slice(last.length - mid)}`;
    if (fits(candidate)) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return `…${last.slice(last.length - best)}`;
}
