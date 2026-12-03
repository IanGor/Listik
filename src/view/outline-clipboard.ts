import type { Tree } from '../model/outline-text';
import { nodeOf } from '../model/rows';
import type { Outliner } from './outliner';

export const LINE_TEXT = 'application/x-listik-line-text';
const BULLETS = 'application/x-listik-bullets';

interface SerializedBullet {
  text: string;
  note: string;
  todo: boolean;
  done: boolean;
  depth: number;
}

export function serializeSubtrees(o: Outliner, roots: readonly string[]): { plain: string; bullets: SerializedBullet[] } {
  const bullets: SerializedBullet[] = [];
  const plain: string[] = [];
  const visit = (id: string, depth: number, seen: Set<string>): void => {
    const content = o.doc.content(id);
    const { text, note, todo, done } = content;
    bullets.push({ text, note, todo, done, depth });
    const task = todo || done ? (done ? '[x] ' : '[ ] ') : '';
    plain.push(`${'  '.repeat(depth)}- ${task}${text}`);
    const host = o.doc.host(id);
    if (!host || seen.has(host.id)) return;
    seen.add(host.id);
    for (const child of host.children) visit(child, depth + 1, seen);
    seen.delete(host.id);
  };
  for (const key of roots) visit(nodeOf(key), 0, new Set());
  return { plain: plain.join('\n'), bullets };
}

export function serializeSelectedSubtrees(o: Outliner): { plain: string; bullets: SerializedBullet[] } {
  return serializeSubtrees(o, o.selectionRoots());
}

/** Copy a row selection even when the browser has no native text selection (iPad). */
export function copySelectedBullets(o: Outliner): void {
  const { plain, bullets } = serializeSelectedSubtrees(o);
  if (!bullets.length) return;
  const active = document.activeElement;
  const field = document.createElement('textarea');
  field.value = plain;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px';
  field.addEventListener('copy', (event) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', plain);
    // Some browsers reject custom clipboard types; plain text must still copy.
    try { event.clipboardData.setData(BULLETS, JSON.stringify(bullets)); } catch {}
  });
  document.body.append(field);
  let copied = false;
  try {
    field.focus({ preventScroll: true });
    field.select();
    copied = document.execCommand('copy');
  } catch {
    // Fall back to the async API if the browser disables execCommand.
  } finally {
    field.remove();
    if (active instanceof HTMLElement && active.isConnected && !active.isContentEditable) active.focus({ preventScroll: true });
  }
  if (!copied) {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(plain).catch(() => o.notify('Не удалось скопировать пункты'));
    } else o.notify('Не удалось скопировать пункты');
  }
}

export function copyBullets(e: ClipboardEvent, o: Outliner): boolean {
  const clipboard = e.clipboardData;
  if (!clipboard || e.defaultPrevented || !o.selection()) return false;
  if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable], .menu')) return false;

  const { plain, bullets } = serializeSelectedSubtrees(o);
  if (!bullets.length) return false;
  e.preventDefault();
  clipboard.setData('text/plain', plain);
  clipboard.setData(BULLETS, JSON.stringify(bullets));
  return true;
}

export function cutBullets(e: ClipboardEvent, o: Outliner): boolean {
  if (o.readOnly) return false;
  if (!copyBullets(e, o)) return false;
  const roots = o.selectionRoots();
  if (roots.length) o.deleteRows(roots);
  return true;
}

export function readBullets(clipboard: DataTransfer): Tree[] | null {
  const raw = clipboard.getData(BULLETS);
  if (!raw) return null;
  try {
    const bullets: unknown = JSON.parse(raw);
    if (!Array.isArray(bullets) || !bullets.length) return null;
    const roots: Tree[] = [];
    const parents: Tree[] = [];
    for (const bullet of bullets) {
      if (!bullet || typeof bullet !== 'object') return null;
      const { text, note, todo, done, depth } = bullet;
      if (typeof text !== 'string' || typeof note !== 'string' ||
          typeof todo !== 'boolean' || typeof done !== 'boolean' ||
          !Number.isInteger(depth) || depth < 0 || depth > parents.length) return null;
      const tree: Tree = { text, note, todo, done, children: [] };
      (depth === 0 ? roots : parents[depth - 1].children).push(tree);
      parents.length = depth;
      parents.push(tree);
    }
    return roots;
  } catch {
    return null;
  }
}
