import type { NotebookState } from './notebook-state';
import { For, Show, createEffect, createMemo, on, onCleanup, onMount } from 'solid-js';
import * as cmd from '../model/commands';
import { applyAutoReplaces, autoReplaceBeforeCaret } from '../model/autoreplace';
import { caretOutside, linkOver, type HighlightColor } from '../model/format';
import { closesLink, opensLink, resolveLink } from '../model/links';
import { closesMirror, opensMirror } from '../model/mirrors';
import { parseIndented } from '../model/outline-text';
import { nodeOf, type RowKey } from '../model/rows';
import { decorate, type Piece, type Query } from '../model/search';
import { TIME_COMMAND, timeCommandBefore, timeOfDay } from '../model/time';
import { lineHeight, offsetFromPoint, offsetNear, selectRange, selectionIn, setCaret } from './caret';
import { clearEditHighlights, syncEditHighlights } from './edit-highlights';
import { onEditorKeyDown, wrapBeforeInput } from './keymap';
import { RefBadge, type RefPopoverRequest } from './MinimalRefs';
import type { FocusRequest, Outliner } from './outliner';
import { LINE_TEXT, readBullets } from './outline-clipboard';
import { suggestKey } from './Suggest';
import { swipe } from './swipe';

export interface HighlightMenuRequest {
  id: RowKey;
  start: number;
  end: number;
  color: HighlightColor;
  x: number;
  y: number;
}

interface RowProps {
  o: Outliner;
  /** The row's key, fixed for the component's lifetime (model/rows.ts: under a mirror, not the bullet's id). */
  id: RowKey;
  depth: number;
  /** Starts measuring the row element; returns the stop function. */
  observe: (el: HTMLElement) => () => void;
  /** A press on the bullet: a click zooms in, a drag moves (drag.ts). */
  grab: (e: PointerEvent, id: RowKey, from?: 'bullet' | 'row') => void;
  /** Right-click on a `==…==` highlight opens the color palette. */
  onHighlightContextMenu?: (req: HighlightMenuRequest) => void;
  /** Clicking the quiet `↗ N` badge opens the node's references popover. */
  onOpenRefs?: (req: RefPopoverRequest) => void;
  notebook?: NotebookState;
  /** Pasting a file/screenshot uploads it to Google Drive and inserts `[name](url)`. */
  onAttachFiles?: (files: File[], rowId: RowKey, range: [number, number]) => void;
  /** Middle-click or Ctrl/Cmd+click on the bullet opens the node in a background tab. */
  onOpenInNewTab?: (id: RowKey) => void;
}

/**
 * Tags, search hits, bold and italic, links and web addresses within a text, as rendered spans.
 * Formatting markers stay in the DOM, hidden, so offsets in the element
 * are offsets in the text (a click puts the caret where it belongs).
 */
export function Pieces(props: { o: Outliner; pieces: Piece[]; query: Query | null }) {
  return (
    <For each={props.pieces}>
      {(p) => {
        if (p.marker) return <span class={p.linkSyntax ? 'md-marker-hidden' : 'md-marker'}>{p.text}</span>;
        const plain = p.hit ? <mark>{p.text}</mark> : p.text;
        const inner = p.link !== undefined
          ? (!resolveLink(props.o.doc, props.o.text, p.link)
            ? <span class="link-unresolved">[[<span>{plain}</span>]]</span>
            : <span class="link" data-link={p.link}>{plain}</span>)
          : p.url !== undefined
            ? <a class="url" href={p.url} target="_blank" rel="noopener noreferrer">{plain}</a>
          : p.tag
            ? <span
                class="tag"
                classList={{ 'tag-at': p.tag.startsWith('@'), active: !!props.query?.tags.some((t) => p.tag!.startsWith(t)), secret: p.tag === 'secret' }}
                data-tag={p.tag}
                title={p.tag === 'secret' ? 'Секретный: этот пункт со всем вложенным не ищется и не попадает в теги и ссылки' : undefined}
              >{plain}</span>
            : plain;
        const styled = p.bold || p.italic ? <span classList={{ 'md-bold': !!p.bold, 'md-italic': !!p.italic }}>{inner}</span> : inner;
        return p.highlight
          ? <span class={`md-hl md-hl-${p.highlight.color}`} data-hl-start={p.highlight.start} data-hl-end={p.highlight.end} data-hl-color={p.highlight.color}>{styled}</span>
          : styled;
      }}
    </For>
  );
}

/**
 * One bullet: renders static text until focused, when it becomes an editable element.
 */
export function Row(props: RowProps) {
  const o = props.o;
  const id = props.id;
  const nid = nodeOf(id);
  let el!: HTMLDivElement;
  onMount(() => onCleanup(props.observe(el)));
  onMount(() => {
    const hold = (e: TouchEvent) => {
      if ((o.dragged().size || el.classList.contains('swiping')) && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchmove', hold, { passive: false });
    onCleanup(() => el.removeEventListener('touchmove', hold));
  });
  /** A finger on the row's text, not the row being edited, nor what has a press of its own: held, it picks the row up (drag.ts). */
  const onRowPointerDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || o.readOnly || focused()) return;
    if ((e.target as Element).closest('.bullet, .check, .toggle, button, a, [contenteditable]')) return;
    props.grab(e, id, 'row');
  };
  /** In touch selection mode, tapping anywhere on another row (including whitespace right of text) extends the range. */
  const onRowMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const selection = o.selection();
    if (!selection?.touch) return;
    if ((e.target as Element).closest('.bullet, .check, .toggle, button, a')) return;
    e.preventDefault();
    o.select({ ...selection, head: id });
  };
  const onContextMenu = (e: MouseEvent) => {
    if (el.classList.contains('holding') || o.dragged().size) return e.preventDefault();
    if (o.readOnly) return;
    const hl = (e.target as Element).closest<HTMLElement>('[data-hl-start]');
    if (!hl) return;
    e.preventDefault();
    props.onHighlightContextMenu?.({
      id,
      start: Number(hl.dataset.hlStart),
      end: Number(hl.dataset.hlEnd),
      color: (hl.dataset.hlColor as HighlightColor) ?? 'y',
      x: e.clientX,
      y: e.clientY,
    });
  };
  onMount(() => onCleanup(swipe(o, el, id)));
  o.nodes.acquire(nid);
  onCleanup(() => o.nodes.release(nid));

  const node = () => {
    o.nodes.track(nid);
    return o.doc.nodes.get(nid);
  };
  const content = () => {
    const n = node();
    if (!n?.mirrorOf) return n;
    o.nodes.track(n.mirrorOf);
    return o.doc.nodes.get(n.mirrorOf) ?? n;
  };
  createEffect(on(() => node()?.mirrorOf ?? null, (target) => {
    if (!target) return;
    o.nodes.acquire(target);
    onCleanup(() => o.nodes.release(target));
  }));
  const mirror = () => {
    o.rowsVersion();
    return !!node() && o.doc.isCopy(nid);
  };
  const orphan = () => !!node()?.mirrorOf && !o.doc.nodes.has(node()!.mirrorOf!);
  const focused = () => !o.readOnly && o.focus()?.id === id;
  const folded = () => {
    o.rowsVersion();
    return !!content() && o.rows.hasHiddenChildren(id);
  };
  const hasChildren = () => {
    o.rowsVersion();
    return !!content() && (o.rows.host(id)?.children.length ?? 0) > 0;
  };
  const open = () => {
    o.rowsVersion();
    return !!content() && o.rows.unfolded(id);
  };

  const query = () => o.highlightFor(nid);
  const terms = () => query()?.terms ?? [];
  const pieces = createMemo(() => decorate(content()?.text ?? '', terms(), true));

  const selectThrough = (e: MouseEvent) => {
    if (e.button !== 0 || !e.shiftKey || o.readOnly) return false;
    const anchor = o.focus()?.id ?? o.selection()?.anchor;
    if (anchor === undefined || o.rows.indexOf(anchor) < 0) return false;
    e.preventDefault();
    o.select({ anchor, head: id });
    return true;
  };

  /** A click in static text: a tag filters, a link leads to its bullet, anything else puts the caret there. */
  const onStaticMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('a.url')) return;
    e.preventDefault();
    if (selectThrough(e)) return;
    const selection = o.selection();
    if (selection?.touch) {
      return o.select({ ...selection, head: id });
    }
    const target = e.target as HTMLElement;
    const tag = target.closest<HTMLElement>('[data-tag]')?.dataset.tag;
    if (tag) return o.toggleTagFilter(tag);
    const link = target.closest<HTMLElement>('[data-link]')?.dataset.link;
    if (link !== undefined && o.followLink(link, id, false)) return;
    if (o.readOnly) return;
    const text = content()?.text ?? '';
    const at = offsetFromPoint(e.currentTarget as HTMLElement, e.clientX, e.clientY);
    const caret = at === null ? text.length : caretOutside(text, at, true);
    o.setFocus({ id, caret });
    followDrag(caret);
  };

  /**
   * Dragging the pointer after clicking static text selects within the row,
   * and crossing row boundaries promotes the gesture to whole-bullet selection.
   */
  const followDrag = (anchor: number) => {
    let crossRow = false;
    const move = (e: MouseEvent) => {
      if (!(e.buttons & 1)) return stop();
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.row');
      const overId = over?.dataset.id;
      if (overId && (crossRow || overId !== id)) {
        if (!crossRow) {
          crossRow = true;
          getSelection()?.removeAllRanges();
          (document.activeElement as HTMLElement | null)?.blur();
        }
        o.select({ anchor: id, head: overId });
        return;
      }
      if (crossRow) return;
      const target = el.querySelector<HTMLElement>('.text[contenteditable]');
      if (target) selectRange(target, anchor, offsetNear(target, e.clientX, e.clientY));
    };
    const stop = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
  };

  const onEditableMouseDown = (e: MouseEvent) => {
    if (selectThrough(e)) return;
    if (e.button !== 0 || e.shiftKey || o.readOnly) return;
    let crossRow = false;
    const move = (ev: MouseEvent) => {
      if (!(ev.buttons & 1)) return stop();
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('.row');
      const overId = over?.dataset.id;
      if (overId && (crossRow || overId !== id)) {
        if (!crossRow) {
          crossRow = true;
          getSelection()?.removeAllRanges();
          (document.activeElement as HTMLElement | null)?.blur();
        }
        o.select({ anchor: id, head: overId });
      }
    };
    const stop = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
  };

  const onToggleMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (node()) o.fold(id);
  };

  const selected = () => o.selectedSet().has(id);
  const bounds = () => o.selectionBounds();

  return (
    <div
      ref={el}
      class="row"
      classList={{
        done: !!content()?.done,
        mirror: mirror(),
        orphan: orphan(),
        selected: selected(),
        focused: focused(),
        'selected-first': selected() && bounds().first === id,
        'selected-last': selected() && bounds().last === id,
        dragged: o.dragged().has(id),
      }}
      data-id={id}
      data-depth={props.depth}
      onPointerDown={onRowPointerDown}
      onMouseDown={onRowMouseDown}
      onContextMenu={onContextMenu}
      style={{
        'padding-left': 'var(--shift)',
        '--depth': String(props.depth),
        '--selected-depth': selected() ? String(bounds().minDepth) : undefined,
      }}
    >
      <Show when={hasChildren()}>
        <button type="button" class="toggle" classList={{ open: open() }} onMouseDown={onToggleMouseDown} onClick={(e) => { if (e.detail === 0) o.fold(id); }} aria-label={open() ? 'Свернуть пункт' : 'Развернуть пункт'} aria-expanded={open()}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg>
        </button>
      </Show>
      <button
        type="button"
        class="bullet"
        classList={{ collapsed: folded(), mirror: mirror() }}
        aria-label="Открыть пункт"
        onMouseDown={(e) => { if (e.shiftKey || e.button === 1) e.preventDefault(); }}
        onContextMenu={(e) => e.preventDefault()}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            e.stopPropagation();
            props.onOpenInNewTab?.(id);
          }
        }}
        onPointerDown={(e) => {
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !o.readOnly) props.grab(e, id);
        }}
        onClick={(e) => {
          if (e.detail === 0) return o.zoomTo(id);
          if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
            e.preventDefault();
            e.stopPropagation();
            props.onOpenInNewTab?.(id);
            return;
          }
          if (selectThrough(e)) return;
          if (o.readOnly) o.zoomTo(id);
        }}
      />
      <Show when={content()?.todo}>
        <span
          class="check"
          classList={{ checked: !!content()?.done }}
          role="checkbox"
          tabIndex={!o.readOnly ? 0 : undefined}
          aria-checked={!!content()?.done}
          aria-label={content()?.done ? 'Снять отметку' : 'Отметить выполненной'}
          aria-disabled={o.readOnly || undefined}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => !o.readOnly && o.pressCheck(id, false)}
          onKeyDown={(e) => {
            if (o.readOnly || (e.key !== ' ' && e.key !== 'Enter')) return;
            e.preventDefault();
            if (!e.repeat) o.pressCheck(id, false);
          }}
        >
          <span class="check-face" aria-hidden="true">
            <Show when={content()?.done}>
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor">
                <path d="M2.5 6.3 5 8.7l4.5-5.2" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </Show>
          </span>
        </span>
      </Show>
      <div class="body">
        <Show
          when={focused()}
          fallback={
            <div class="text" classList={{ 'trailing-line': !!content()?.text.endsWith('\n') }} onMouseDown={onStaticMouseDown}>
              <Pieces o={o} pieces={pieces()} query={query()} />
            </div>
          }
        >
          <Editable o={o} id={id} onMouseDown={onEditableMouseDown} onAttachFiles={props.onAttachFiles} />
        </Show>
      </div>
      <Show when={props.onOpenRefs}>
        <RefBadge o={o} id={nid} notebook={props.notebook} onOpen={props.onOpenRefs!} />
      </Show>
    </div>
  );
}

/**
 * `[[` typed: closed with `]]` at once, the caret between, ready for the
 * title (and the suggestions, Suggest.tsx). `((` closes with `))` the same way.
 */
const closeLink = (e: InputEvent, el: HTMLElement, text: string, write: (t: string) => void): string => {
  if (e.isComposing || e.inputType !== 'insertText') return text;
  const caret = selectionIn(el)?.[0];
  if (caret === undefined) return text;
  let closer: string;
  if (e.data === '[' && opensLink(text, caret)) closer = ']]';
  else if (e.data === '(' && opensMirror(text, caret)) closer = '))';
  else return text;
  const next = `${text.slice(0, caret)}${closer}${text.slice(caret)}`;
  write(next);
  setCaret(el, caret);
  return next;
};

/**
 * Before the browser edits the text: undo/redo from its menu (which bypasses
 * keydown), `]` / `)` stepping over a closing bracket, Backspace taking out
 * an empty `[]` or `()` pair whole.
 */
function beforeInput(
  e: InputEvent, o: Outliner, el: HTMLElement, read: () => string, write: (t: string) => void, save: (t: string) => void,
): void {
  if (e.inputType === 'historyUndo') {
    e.preventDefault();
    return o.undo();
  }
  if (e.inputType === 'historyRedo') {
    e.preventDefault();
    return o.redo();
  }
  if (e.isComposing || !e.cancelable) return;
  const sel = selectionIn(el);
  if (!sel || sel[0] !== sel[1]) return;
  const caret = sel[0];
  const text = read();
  if (e.inputType === 'insertText' && ((e.data === ']' && closesLink(text, caret)) || (e.data === ')' && closesMirror(text, caret)))) {
    e.preventDefault();
    setCaret(el, caret + 1);
  } else if (e.inputType === 'deleteContentBackward' && ((text[caret - 1] === '[' && text[caret] === ']') || (text[caret - 1] === '(' && text[caret] === ')'))) {
    e.preventDefault();
    const next = text.slice(0, caret - 1) + text.slice(caret + 1);
    write(next);
    setCaret(el, caret - 1);
    save(next);
  }
}

/**
 * A web address pasted over selected words in a title: they become its link,
 * `[words](address)`.
 */
export function pasteLink(e: ClipboardEvent, el: HTMLElement): void {
  const pasted = e.clipboardData?.getData('text/plain');
  const sel = selectionIn(el);
  if (pasted == null || !sel || sel[0] === sel[1]) return;
  const link = linkOver(el.textContent ?? '', sel[0], sel[1], pasted);
  if (!link) return;
  e.preventDefault();
  document.execCommand('insertText', false, link);
}

/** Places the caret for a focus request: at an offset, or at a horizontal position on the first/last line. */
function placeCaret(el: HTMLElement, f: FocusRequest): void {
  el.focus({ preventScroll: true });
  const len = el.textContent?.length ?? 0;
  if ('caret' in f) return setCaret(el, Math.min(f.caret, len));
  const r = el.getBoundingClientRect();
  const half = lineHeight(el) / 2;
  const y = f.line === 'first' ? r.top + half : r.bottom - half;
  setCaret(el, offsetFromPoint(el, f.x, y) ?? (f.line === 'first' ? 0 : len));
}

function Editable(props: { o: Outliner; id: RowKey; onMouseDown?: (e: MouseEvent) => void; onAttachFiles?: (files: File[], rowId: RowKey, range: [number, number]) => void }) {
  const o = props.o;
  const id = props.id;
  const nid = nodeOf(id);
  let el!: HTMLDivElement;
  const hasTrailingLine = (t: string) => t.endsWith('\n');
  const write = (t: string) => {
    el.textContent = t;
    if (hasTrailingLine(t)) el.append(document.createElement('br'));
  };
  const text = () => {
    o.nodes.track(nid);
    const n = o.doc.nodes.get(nid);
    if (n?.mirrorOf) o.nodes.track(n.mirrorOf);
    return n ? o.doc.content(nid).text : '';
  };
  const done = () => {
    o.nodes.track(nid);
    const n = o.doc.nodes.get(nid);
    if (n?.mirrorOf) o.nodes.track(n.mirrorOf);
    return !!n && o.doc.content(nid).done;
  };
  const syncHighlights = () => {
    if (!el) return;
    syncEditHighlights(el, el.textContent ?? '', { query: o.highlightFor(nid), done: done() });
  };

  onMount(() => {
    write(text());
    syncHighlights();
  });
  onCleanup(() => clearEditHighlights(el));

  createEffect(on(text, (t) => {
    if (el.textContent === t) return;
    const caret = selectionIn(el)?.[0];
    write(t);
    if (caret !== undefined) setCaret(el, Math.min(caret, t.length));
    syncHighlights();
  }, { defer: true }));

  createEffect(() => {
    o.highlightFor(nid);
    done();
    syncHighlights();
  });

  createEffect(() => {
    const f = o.focus();
    if (f?.id === id) placeCaret(el, f);
  });

  const onInput = (e: InputEvent) => {
    const t = el.textContent ?? '';
    const normalized = hasTrailingLine(t)
      ? el.childNodes.length === 2 && el.firstChild?.nodeType === Node.TEXT_NODE && el.lastElementChild?.tagName === 'BR'
      : el.childNodes.length <= 1 && !el.firstElementChild;
    if (!normalized) {
      const caret = selectionIn(el)?.[0] ?? t.length;
      write(t);
      setCaret(el, caret);
    }
    const val = closeLink(e, el, el.textContent ?? '', write);
    syncHighlights();
    o.type(id, val);
    if (!e.isComposing) {
      const caret = selectionIn(el)?.[0];
      if (caret !== undefined && timeCommandBefore(val, caret)) {
        o.insert({ id, caret }, timeOfDay(), TIME_COMMAND.length);
      } else if (caret !== undefined) {
        const m = autoReplaceBeforeCaret(val, caret, o.autoReplaces());
        if (m) o.replaceRange(id, m.start, m.end, m.replacement, m.start + m.replacement.length + (caret - m.end));
      }
    }
  };

  const onBlur = () => {
    if (o.readOnly) return;
    const text = o.contentOf(id).text;
    const res = applyAutoReplaces(text, o.autoReplaces());
    if (!res.changed) return;
    o.run((ctx) => {
      cmd.setText(ctx, id, res.text);
    }, undefined);
  };

  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    const range = selectionIn(el);
    if (!range) return;
    const selected = (el.textContent ?? '').slice(...range);
    if (!selected.includes('\n')) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', selected);
    e.clipboardData.setData(LINE_TEXT, selected);
  };

  const onPaste = (e: ClipboardEvent) => {
    const clipboard = e.clipboardData;
    if (!clipboard) return;
    e.preventDefault();
    const [start, end] = selectionIn(el) ?? [0, 0];
    if (props.onAttachFiles && clipboard.files.length > 0 && !clipboard.getData('text/plain')) {
      props.onAttachFiles(Array.from(clipboard.files), id, [start, end]);
      return;
    }
    const bullets = readBullets(clipboard);
    if (bullets) {
      const parent = o.doc.get(nid).parent!;
      return o.run((ctx) => cmd.placeTrees(ctx, parent, o.doc.index(nid) + 1, bullets));
    }
    const lines = clipboard.getData(LINE_TEXT);
    if (lines) return o.run((ctx) => cmd.insertText(ctx, id, start, end, [lines]));
    const pasted = clipboard.getData('text/plain');
    const link = start < end ? linkOver(el.textContent ?? '', start, end, pasted) : null;
    if (link) o.run((ctx) => cmd.insertText(ctx, id, start, end, [link]));
    else {
      const text = applyAutoReplaces(pasted, o.autoReplaces()).text;
      if (/[\r\n]/.test(text)) o.run((ctx) => cmd.insertTrees(ctx, id, start, end, parseIndented(text)));
      else o.run((ctx) => cmd.insertText(ctx, id, start, end, [text]));
    }
  };

  return (
    <div
      ref={el}
      class="text"
      contentEditable="plaintext-only"
      onMouseDown={props.onMouseDown}
      onKeyDown={(e) => { if (!suggestKey(e)) onEditorKeyDown(e, o, id, el); }}
      onInput={onInput}
      onBlur={onBlur}
      onCopy={onCopy}
      onPaste={onPaste}
      onBeforeInput={(e) => {
        if (!wrapBeforeInput(e, o, id, el)) beforeInput(e, o, el, () => el.textContent ?? '', write, (t) => o.type(id, t));
      }}
    />
  );
}
