import * as cmd from '../model/commands';
import { applyAutoReplaces } from '../model/autoreplace';
import { isWrapMarker } from '../model/format';
import { nodeOf, type RowKey } from '../model/rows';
import { caretOnFirstLine, caretOnLastLine, caretX, focusIn, selectRange, selectionIn } from './caret';
import type { Outliner } from './outliner';
import { keyboard } from './screen';

/**
 * Ctrl+B / Ctrl+I in a bullet's text (by physical key, any layout):
 * bold or italic around the selection, which stays selected. Returns whether
 * the key was one of them.
 */
export function formatKeys(e: KeyboardEvent, o: Outliner, id: RowKey, el: HTMLElement): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.code !== 'KeyB' && e.code !== 'KeyI')) return false;
  e.preventDefault();
  formatSelection(o, id, el, e.code === 'KeyB' ? '**' : '*');
  return true;
}

/** Bold or italic around the selection in `el`; the selection stays on the words. */
export function formatSelection(o: Outliner, id: RowKey, el: HTMLElement, marker: '**' | '*'): void {
  const [start, end] = selectionIn(el) ?? [0, 0];
  const r = o.format({ id }, start, end, marker);
  if (r) selectRange(el, r.start, r.end);
}

/** Wrap/unwrap `==…==` highlight around selection in `el`. */
export function highlightSelection(o: Outliner, id: RowKey, el: HTMLElement): void {
  const [start, end] = selectionIn(el) ?? [0, 0];
  const r = o.toggleHighlight(id, start, end);
  if (r) selectRange(el, r.start, r.end);
}

/**
 * Wraps the current selection when the user types `*`, `_`, or `=` instead of
 * replacing it; leaves the inner text selected so repeated presses build `**`/`==`.
 */
export function wrapBeforeInput(e: InputEvent, o: Outliner, id: RowKey, el: HTMLElement): boolean {
  if (e.isComposing || !e.cancelable || e.inputType !== 'insertText' || !e.data || !isWrapMarker(e.data)) return false;
  const sel = selectionIn(el);
  if (!sel || sel[0] >= sel[1]) return false;
  const r = o.wrap(id, sel[0], sel[1], e.data);
  if (!r) return false;
  e.preventDefault();
  selectRange(el, r.start, r.end);
  return true;
}

/** Keyboard handling for the row being edited (`el` is its contenteditable). */
export function onEditorKeyDown(e: KeyboardEvent, o: Outliner, id: RowKey, el: HTMLElement): void {
  if (e.isComposing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
  if (formatKeys(e, o, id, el)) return;
  const [start, end] = selectionIn(el) ?? [0, 0];
  const collapsed = start === end;
  const length = o.contentOf(id).text.length;
  const whole = start === 0 && end === length;
  const here = { id, caret: start };
  const handle = (fn: () => void) => {
    e.preventDefault();
    fn();
  };
  // Select the bullet itself (and its subtree) after the text selection reaches its edge.
  const selectBullet = () => {
    el.blur();
    o.select({ anchor: id, head: id });
  };

  // Ctrl/Cmd+A over the whole text (or in an empty one) selects the bullet; the first one selects the text.
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyA' && whole) return handle(selectBullet);
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyL') return handle(() => o.toggleTask([id], here, false));
  if (mod && !e.altKey && e.shiftKey && e.code === 'KeyH') return handle(() => highlightSelection(o, id, el));

  switch (e.key) {
    // Enter splits; Shift+Enter inserts a newline inside the bullet.
    case 'Enter':
      if (e.altKey || (mod && e.shiftKey)) return;
      return handle(() => {
        if (mod) return o.contentOf(id).todo && o.toggleDone([id], here, false);
        if (e.shiftKey) return o.run((ctx) => cmd.insertText(ctx, id, start, end, ['\n']), here);
        if (length === 0 && (o.rows.depths[o.rows.indexOf(id)] ?? 0) > 0 && !(o.rows.host(id)?.children.length ?? 0)) {
          return o.run((ctx) => cmd.outdent(ctx, id), here);
        }
        o.run((ctx) => {
          const text = ctx.doc.content(nodeOf(id)).text;
          const base = collapsed ? text : text.slice(0, start) + text.slice(end);
          const before = applyAutoReplaces(base.slice(0, start), o.autoReplaces());
          const nextText = before.text + base.slice(start);
          const splitAt = before.text.length;
          if (!collapsed || before.changed) cmd.setText(ctx, id, nextText);
          return cmd.split(ctx, id, splitAt);
        }, here);
      });

    case 'Tab':
      if (mod || e.altKey) return;
      return handle(() => o.run((ctx) => (e.shiftKey ? cmd.outdent : cmd.indent)(ctx, id), here));

    case 'Backspace':
      if (mod || e.altKey) return;
      if (!collapsed || start !== 0) return;
      // With the on-screen keyboard up a held Backspace runs on into the bullet
      // above: there it only removes an empty bullet, never joins two texts.
      if (keyboard() && o.contentOf(id).text && !o.isCopy(id)) return;
      return handle(() => o.mergeUp(id, here));

    case 'Delete': {
      if (mod || e.altKey) return;
      if (!collapsed || start !== o.contentOf(id).text.length) return;
      const next = o.rows.ids[o.rows.indexOf(id) + 1];
      // A copy below is taken out only from its own start, not pulled in by Delete.
      if (next && !o.isCopy(next)) handle(() => o.run((ctx) => cmd.mergeUp(ctx, next), here));
      return;
    }

    // Alt+→ / Alt+←: zoom into this bullet / out of the current one.
    case 'ArrowRight':
    case 'ArrowLeft':
      if (!e.altKey || e.shiftKey || mod) return;
      return handle(() => (e.key === 'ArrowRight' ? o.zoomIn(id) : o.zoomOut()));

    case 'ArrowUp':
    case 'ArrowDown': {
      const up = e.key === 'ArrowUp';
      if ((mod || e.altKey) && e.shiftKey) {
        return handle(() => o.run((ctx) => (up ? cmd.moveUp : cmd.moveDown)(ctx, id), here));
      }
      if (mod && !e.altKey) return handle(() => o.fold(id, up, here));
      if (e.shiftKey && !e.altKey) {
        if (focusIn(el) === (up ? 0 : length)) return handle(selectBullet);
        return;
      }
      if (e.altKey) return;
      if (up ? !caretOnFirstLine(el) : !caretOnLastLine(el)) return;
      const i = o.rows.indexOf(id) + (up ? -1 : 1);
      if (i < 0 || i >= o.rows.length) return;
      const target = o.rows.ids[i];
      return handle(() => o.setFocus({ id: target, x: caretX(el), line: up ? 'last' : 'first' }));
    }

    // First Esc clears the search (editing goes on, now in context); the next one leaves editing.
    case 'Escape':
      return handle(() => {
        if (o.query() || o.filter()) return o.setQuery('', true);
        o.setFocus(null);
        el.blur();
      });
  }
}

/**
 * Keys while bullets are selected (no row is being edited). Returns whether
 * the key was handled. Commands act on the selection's roots, each as one
 * undo step.
 */
export function onSelectionKeys(e: KeyboardEvent, o: Outliner): boolean {
  const selection = o.selection();
  if (!selection) return false;
  const mod = e.ctrlKey || e.metaKey;
  const roots = () => o.selectionRoots();
  const handle = (fn: () => void) => {
    e.preventDefault();
    fn();
    return true;
  };
  if (e.key === 'Escape') return handle(() => o.select(null));
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const up = e.key === 'ArrowUp';
    if ((mod || e.altKey) && e.shiftKey) return handle(() => {
      o.run((ctx) => (up ? cmd.moveUpMany : cmd.moveDownMany)(ctx, roots()));
      const next = o.selection();
      if (next) o.select({ ...next });
    });
    if (mod || e.altKey) return false;
    if (e.shiftKey) return handle(() => o.extendSelection(up ? -1 : 1));
    return handle(() => o.setFocus({ id: selection.head, caret: 0 }));
  }
  if (e.key === 'Tab' && !mod && !e.altKey) {
    return handle(() => o.run((ctx) => (e.shiftKey ? cmd.outdentMany : cmd.indentMany)(ctx, roots())));
  }
  if (!mod && !e.altKey && !e.shiftKey && (e.key === 'Backspace' || e.key === 'Delete')) {
    return handle(() => o.deleteRows(roots()));
  }
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyL') {
    return handle(() => o.toggleTask(roots(), undefined, false));
  }
  if (mod && !e.altKey && !e.shiftKey && e.key === 'Enter') {
    return handle(() => {
      const tasks = roots().filter((k) => o.contentOf(k).todo);
      if (tasks.length) o.toggleDone(tasks, undefined, false);
    });
  }
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyA' && o.rows.length) {
    return handle(() => o.select({ anchor: o.rows.ids[0], head: o.rows.ids[o.rows.length - 1] }));
  }
  return false;
}

/** Undo and redo by physical key, including Ctrl+Y for keyboards without Cmd. */
export function onHistoryKeys(e: KeyboardEvent, o: Outliner): void {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.code === 'KeyZ') {
    e.preventDefault();
    if (e.shiftKey) o.redo();
    else o.undo();
  } else if (e.code === 'KeyY' && e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    o.redo();
  }
}
