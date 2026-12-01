import * as cmd from '../model/commands';
import { markdownOf } from '../model/outline-text';
import { nodeOf, type RowKey } from '../model/rows';
import { caretOnFirstLine, caretOnLastLine, caretX, focusIn, selectRange, selectionIn } from './caret';
import type { Outliner } from './outliner';
import { keyboard } from './screen';

/**
 * Ctrl+B / Ctrl+I in a bullet's text or note (by physical key, any layout):
 * bold or italic around the selection, which stays selected. Returns whether
 * the key was one of them.
 */
export function formatKeys(e: KeyboardEvent, o: Outliner, id: RowKey, el: HTMLElement, note: boolean): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.code !== 'KeyB' && e.code !== 'KeyI')) return false;
  e.preventDefault();
  formatSelection(o, id, el, note, e.code === 'KeyB' ? '**' : '*');
  return true;
}

/** Bold or italic around the selection in `el`, the bullet's text or note editor; the selection stays on the words. */
export function formatSelection(o: Outliner, id: RowKey, el: HTMLElement, note: boolean, marker: '**' | '*'): void {
  const [start, end] = selectionIn(el) ?? [0, 0];
  const r = o.format(note ? { id, note: true } : { id }, start, end, marker);
  if (r) selectRange(el, r.start, r.end);
}

/** Minimal UI: wrap/unwrap `==…==` highlight around selection in `el`. */
export function highlightSelection(o: Outliner, id: RowKey, el: HTMLElement): void {
  const [start, end] = selectionIn(el) ?? [0, 0];
  const r = o.toggleHighlight(id, start, end);
  if (r) selectRange(el, r.start, r.end);
}

/** Keyboard handling for the row being edited (`el` is its contenteditable). */
export function onEditorKeyDown(e: KeyboardEvent, o: Outliner, id: RowKey, el: HTMLElement, minimal = false): void {
  if (e.isComposing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (minimal && e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
  if (formatKeys(e, o, id, el, false)) return;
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
  if (minimal) {
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyL') return handle(() => o.toggleTask([id], here, false));
    if (mod && !e.altKey && e.shiftKey && e.code === 'KeyH') return handle(() => highlightSelection(o, id, el));
  } else {
    // Ctrl/Cmd+L (by physical key): a checkbox on, or off (Shift too, as before). Checking is Ctrl+Enter.
    if (mod && !e.altKey && e.code === 'KeyL') return handle(() => (e.shiftKey ? o.untask([id], here) : o.toggleTask([id], here)));
    // Ctrl/Cmd+Shift+M: "Переместить в…", the bullet into a place found by name.
    if (mod && e.shiftKey && !e.altKey && e.code === 'KeyM') return handle(() => o.openMove([id]));
  }

  switch (e.key) {
    // Enter splits; Shift+Enter adds a line in minimal or goes to the note in legacy mode.
    case 'Enter':
      if (minimal && (e.altKey || (mod && e.shiftKey))) return;
      return handle(() => {
        if (mod) return o.contentOf(id).todo && o.toggleDone([id], here, !minimal);
        if (e.shiftKey) {
          if (minimal) return o.run((ctx) => cmd.insertText(ctx, id, start, end, ['\n']), here);
          return o.setFocus({ id, caret: o.contentOf(id).note.length, note: true });
        }
        if (minimal && length === 0 && (o.rows.depths[o.rows.indexOf(id)] ?? 0) > 0 && !(o.rows.host(id)?.children.length ?? 0)) {
          return o.run((ctx) => cmd.outdent(ctx, id), here);
        }
        o.run((ctx) => {
          const text = ctx.doc.content(nodeOf(id)).text;
          if (!collapsed) cmd.setText(ctx, id, text.slice(0, start) + text.slice(end));
          return cmd.split(ctx, id, start);
        }, minimal ? here : undefined);
      });

    case 'Tab':
      if (minimal && (mod || e.altKey)) return;
      return handle(() => o.run((ctx) => (e.shiftKey ? cmd.outdent : cmd.indent)(ctx, id), here));

    case 'Backspace':
      if (minimal && (mod || e.altKey)) return;
      if (mod && e.shiftKey) return handle(() => o.deleteRows([id]));
      if (!collapsed || start !== 0) return;
      // With the on-screen keyboard up a held Backspace runs on into the bullet
      // above: there it only removes an empty bullet, never joins two texts.
      // (At a copy's start it takes out that copy, as with a hardware one.)
      // By the keyboard, not the screen: an iPad with a Magic Keyboard has a
      // finger for its pointer but keys like a computer's (PRODUCT.md).
      if (keyboard() && o.contentOf(id).text && !o.isCopy(id)) return;
      // An empty bullet with a note or bullets inside is selected first, to show
      // what would go; the next Backspace takes it all out. (Not with the
      // on-screen keyboard: it would close with nothing to delete it by.)
      if (!minimal && !keyboard() && !o.contentOf(id).text && !o.isCopy(id) && (o.contentOf(id).note || o.contentOf(id).children.length)) {
        return handle(selectBullet);
      }
      return handle(() => o.mergeUp(id, here));

    case 'Delete': {
      if (minimal && (mod || e.altKey)) return;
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
      // Shift+↑/↓ widens step by step: line by line to the text's edge (the
      // browser's own), then the whole text, then the bullet itself; from there
      // onSelectionKeys takes in the rows around.
      if (e.shiftKey && !e.altKey) {
        if (minimal) {
          if (focusIn(el) === (up ? 0 : length)) return handle(selectBullet);
          return;
        }
        if (whole) return handle(selectBullet);
        if (focusIn(el) === (up ? 0 : length)) return handle(() => (up ? selectRange(el, length, 0) : selectRange(el, 0, length)));
        return;
      }
      if (e.altKey) return;
      if (up ? !caretOnFirstLine(el) : !caretOnLastLine(el)) return;
      // Down from the text goes into its note first, if there is one.
      if (!minimal && !up && o.contentOf(id).note) return handle(() => o.setFocus({ id, x: caretX(el), line: 'first', note: true }));
      const i = o.rows.indexOf(id) + (up ? -1 : 1);
      if (i < 0 || i >= o.rows.length) return;
      const target = o.rows.ids[i];
      // Up into a row with a note lands on the note's last line.
      const note = !minimal && up && o.contentOf(target).note ? ({ note: true } as const) : {};
      return handle(() => o.setFocus({ id: target, x: caretX(el), line: up ? 'last' : 'first', ...note }));
    }

    // First Esc clears the search (editing goes on, now in context); the next one leaves editing.
    case 'Escape':
      return handle(() => {
        if (o.query() || o.filter()) return o.setQuery('', true);
        o.setFocus(null);
        el.blur();
      });
  }

  if (!minimal) onGlobalKeys(e, o);
}

/**
 * Keys while bullets are selected (no row is being edited). Returns whether
 * the key was handled. Commands act on the selection's roots, each as one
 * undo step.
 */
export function onSelectionKeys(e: KeyboardEvent, o: Outliner, minimal = false): boolean {
  const selection = o.selection();
  if (!selection) return false;
  const mod = e.ctrlKey || e.metaKey;
  const roots = () => o.selectionRoots();
  const handle = (fn: () => void) => {
    e.preventDefault();
    fn();
    return true;
  };
  if (minimal) {
    if (e.key === 'Escape') return handle(() => o.select(null));
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const up = e.key === 'ArrowUp';
      if ((mod || e.altKey) && e.shiftKey) return handle(() => o.run((ctx) => (up ? cmd.moveUpMany : cmd.moveDownMany)(ctx, roots())));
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
  const copy = () => navigator.clipboard?.writeText(markdownOf(o.doc, roots().map(nodeOf))).catch(() => o.notify('Не удалось скопировать'));

  switch (e.key) {
    case 'Escape':
      return handle(() => o.select(null));
    case 'ArrowUp':
    case 'ArrowDown': {
      const up = e.key === 'ArrowUp';
      if ((mod || e.altKey) && e.shiftKey) return handle(() => o.run((ctx) => (up ? cmd.moveUpMany : cmd.moveDownMany)(ctx, roots())));
      if (e.shiftKey) return handle(() => o.extendSelection(up ? -1 : 1));
      return handle(() => o.setFocus({ id: selection.head, caret: 0 }));
    }
    case 'Tab':
      return handle(() => o.run((ctx) => (e.shiftKey ? cmd.outdentMany : cmd.indentMany)(ctx, roots())));
    case 'Backspace':
    case 'Delete':
      return handle(() => o.deleteRows(roots()));
    case 'Enter':
      if (mod) return handle(() => {
        const tasks = roots().filter((k) => o.contentOf(k).todo);
        if (tasks.length) o.toggleDone(tasks);
      });
      return handle(() => o.setFocus({ id: selection.head, caret: o.contentOf(selection.head).text.length }));
  }
  if (mod && !e.altKey && e.code === 'KeyL') return handle(() => (e.shiftKey ? o.untask(roots()) : o.toggleTask(roots())));
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyM') return handle(() => o.openMove(roots()));
  if (mod && e.code === 'KeyC') return handle(() => void copy());
  if (mod && e.code === 'KeyX') {
    return handle(() => {
      void copy();
      o.run((ctx) => cmd.deleteMany(ctx, roots()));
    });
  }
  if (mod && e.code === 'KeyA') {
    return handle(() => o.select({ anchor: o.rows.ids[0], head: o.rows.ids[o.rows.length - 1] }));
  }
  return false;
}

/** Keyboard handling in a bullet's note: Enter makes a new line; the rest leads back out. */
export function onNoteKeyDown(e: KeyboardEvent, o: Outliner, id: RowKey, el: HTMLElement): void {
  if (e.isComposing || formatKeys(e, o, id, el, true)) return;
  const mod = e.ctrlKey || e.metaKey;
  const [start, end] = selectionIn(el) ?? [0, 0];
  const toText = () => o.setFocus({ id, caret: o.contentOf(id).text.length });
  const handle = (fn: () => void) => {
    e.preventDefault();
    fn();
  };
  if (mod && !e.altKey && e.code === 'KeyL') {
    const here = { id, caret: start, note: true } as const;
    return handle(() => (e.shiftKey ? o.untask([id], here) : o.toggleTask([id], here)));
  }
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyM') return handle(() => o.openMove([id]));
  if (e.key === 'Enter' && mod) return handle(() => o.contentOf(id).todo && o.toggleDone([id], { id, caret: start, note: true }));
  if ((e.key === 'Enter' && e.shiftKey) || e.key === 'Escape') return handle(toText);
  if (e.key === 'Backspace' && start === 0 && end === 0 && !el.textContent) return handle(toText);
  if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !mod && caretOnFirstLine(el)) {
    return handle(() => o.setFocus({ id, x: caretX(el), line: 'last' }));
  }
  if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !mod && caretOnLastLine(el)) {
    const next = o.rows.ids[o.rows.indexOf(id) + 1];
    if (next) return handle(() => o.setFocus({ id: next, x: caretX(el), line: 'first' }));
    return;
  }
  onGlobalKeys(e, o);
}

/**
 * Keys that work wherever the caret is in the outline: Ctrl/Cmd+Z,
 * Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y, and Ctrl/Cmd+F for the search box (the
 * browser's own find cannot see virtualized rows). Matched by physical key,
 * so they work in any keyboard layout. The browser's own undo never runs:
 * it would desync the DOM from the model. Ctrl/Cmd+K, the places line, is
 * the window's (Outline.tsx): it works from the search box too.
 */
export function onGlobalKeys(e: KeyboardEvent, o: Outliner): void {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.code === 'KeyF') {
    e.preventDefault();
    o.requestSearch();
  } else if (e.code === 'Slash') {
    e.preventDefault();
    o.showHelp();
  } else {
    onHistoryKeys(e, o);
  }
}

/** Undo and redo by physical key, including Ctrl+Y for keyboards without Cmd. */
export function onHistoryKeys(e: KeyboardEvent, o: Outliner, minimal = false): void {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.code === 'KeyZ') {
    e.preventDefault();
    if (e.shiftKey) o.redo();
    else o.undo();
  } else if (e.code === 'KeyY' && (!minimal || (e.ctrlKey && !e.metaKey && !e.shiftKey))) {
    e.preventDefault();
    o.redo();
  }
}
