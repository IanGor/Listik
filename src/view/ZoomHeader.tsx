import { NotebookIcon } from './WeeklyNotebook';
import type { NotebookState } from './notebook-state';
import { DocumentMenu, WriteIcon } from './Menu';
import { NavigationIcon, Star } from './TopBar';
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import { applyAutoReplaces, autoReplaceBeforeCaret } from '../model/autoreplace';
import { setText } from '../model/commands';
import { caretOutside, plainText } from '../model/format';
import { decorate } from '../model/search';
import type { NodeId } from '../model/types';
import { offsetFromPoint, selectionIn, setCaret } from './caret';
import { clearEditHighlights, syncEditHighlights } from './edit-highlights';
import { formatKeys, wrapBeforeInput } from './keymap';
import { RefBadge, type RefPopoverRequest } from './MinimalRefs';
import type { Outliner } from './outliner';
import { Pieces, pasteLink } from './Row';
import { MAC, MOD, touchCapable } from './screen';

/** A mouse moved this far with its button down drags the path instead of pressing a crumb, px. */
const DRAG_SLOP = 4;

/**
 * A long path scrolls with a mouse too, not only a touchpad or a finger:
 * the wheel turns it sideways, and it drags with the button held. The wheel
 * at an end of the path is the page's again; a drag presses no crumb.
 */
function mouseScroll(nav: HTMLElement): void {
  nav.addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return; // sideways already scrolls; Ctrl zooms
    const max = nav.scrollWidth - nav.clientWidth;
    if (max <= 0 || (e.deltaY < 0 && nav.scrollLeft <= 0) || (e.deltaY > 0 && nav.scrollLeft >= max - 1)) return;
    e.preventDefault();
    nav.scrollLeft += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? nav.clientWidth : 1);
  }, { passive: false });

  let drag: { x: number; left: number; moved: boolean } | null = null;
  let dragged = false;
  nav.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || nav.scrollWidth <= nav.clientWidth) return;
    drag = { x: e.clientX, left: nav.scrollLeft, moved: false };
  });
  nav.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_SLOP) return;
      drag.moved = true;
      nav.setPointerCapture(e.pointerId);
      nav.classList.add('dragging');
    }
    nav.scrollLeft = drag.left - dx;
  });
  const end = () => {
    dragged = !!drag?.moved;
    drag = null;
    nav.classList.remove('dragging');
    // The click that ends a drag comes right after; a later one is a press again.
    if (dragged) setTimeout(() => (dragged = false));
  };
  nav.addEventListener('pointerup', end);
  nav.addEventListener('pointercancel', end);
  nav.addEventListener('click', (e) => {
    if (!dragged) return;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

export function Crumbs(props: {
  o: Outliner;
  scrolled: boolean;
  navOpen?: boolean;
  onToggleNav?: () => void;
  navId?: string;
  onOpenSearch?: () => void;
  notebook?: NotebookState;
  onAttachFile?: () => void;
  onConfigureDrive?: () => void;
  onOpenBackups?: () => void;
  onOpenAutoReplace?: () => void;
}) {
  const o = props.o;
  let nav!: HTMLElement;
  const level = createMemo(() => o.levelState());
  const collapse = () => level().open.length > 0;
  const levelLabel = () => collapse() ? 'Свернуть до 1 уровня' : 'Развернуть до 2 уровней';
  /** From the root's first child down to the zoomed-in bullet. */
  const path = createMemo(() => {
    o.rowsVersion();
    const id = props.notebook?.session()?.week ?? o.zoom();
    const out: NodeId[] = [];
    if (!id || !o.doc.has(id)) return out;
    for (let p: NodeId | null = id; p !== null && p !== o.doc.root; p = o.doc.get(p).parent) out.unshift(p);
    return out;
  });

  const toEnd = () => {
    nav.scrollLeft = nav.scrollWidth;
    clip();
  };
  const clip = () => nav.classList.toggle('clipped', nav.scrollLeft > 1);
  createEffect(on(() => path().map((id) => {
    o.nodes.track(id);
    return o.doc.nodes.get(id)?.text;
  }).join('\n'), toEnd));
  onMount(() => {
    const observer = new ResizeObserver(toEnd);
    observer.observe(nav);
    onCleanup(() => observer.disconnect());
    mouseScroll(nav);
  });

  return (
    <div class="crumbbar" classList={{ scrolled: props.scrolled }}>
      <Show when={props.onToggleNav}>
        <button
          data-action="minimal.nav.toggle"
          type="button"
          class="minimal-nav-toggle"
          title={props.navOpen ? 'Скрыть боковую панель' : 'Открыть боковую панель'}
          aria-label={props.navOpen ? 'Скрыть боковую панель' : 'Открыть боковую панель'}
          aria-expanded={!!props.navOpen}
          aria-controls={props.navId}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onToggleNav?.()}
        >
          <NavigationIcon />
        </button>
      </Show>
      <button
        data-action="minimal.nav.back"
        type="button"
        class="minimal-nav-history"
        aria-label="Назад"
        title={`Назад (${MAC ? '⌘[' : 'Alt+['})`}
        disabled={!o.canNavBack()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => o.navGoBack()}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <button
        data-action="minimal.nav.forward"
        type="button"
        class="minimal-nav-history"
        aria-label="Вперёд"
        title={`Вперёд (${MAC ? '⌘]' : 'Alt+]'})`}
        disabled={!o.canNavForward()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => o.navGoForward()}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </button>
      <nav ref={nav} class="crumbs" aria-label="Путь" onScroll={clip}>
        <button data-action="ZoomHeader.1"
          type="button"
          class="crumb"
          classList={{ current: !path().length }}
          aria-current={path().length ? undefined : 'page'}
          aria-label="Главная"
          title={path().length ? 'На главную' : 'Главная'}
          onClick={() => (path().length ? o.zoomTo(null, true) : o.goHome())}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
            <path d="M9 21v-8h6v8" />
          </svg>
        </button>
        <For each={path().slice(0, -1)}>
          {(p) => (
            <>
              <svg class="sep" width="8" height="10" viewBox="0 0 8 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M2.5 1.5 6 5l-3.5 3.5" />
              </svg>
              <Crumb o={o} id={p} />
            </>
          )}
        </For>
      </nav>
      <Show when={!props.notebook?.session() && level().kids.length > 0}>
        <button data-action="ZoomHeader.3"
          type="button"
          class="level-toggle"
          aria-label={levelLabel()}
          title={levelLabel()}
          aria-expanded={collapse()}
          disabled={!level().kids.length}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => o.toggleLevel()}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d={collapse() ? 'm7 20 5-5 5 5' : 'm7 16 5 5 5-5'} />
            <path d={collapse() ? 'm7 4 5 5 5-5' : 'm7 8 5-5 5 5'} />
          </svg>
        </button>
      </Show>
      <span class="notebook-topbar-slot" />
      <Show when={!o.readOnly && touchCapable()}>
        <button
          data-action="minimal.capture"
          type="button"
          class="minimal-capture-toggle"
          aria-label="Записать в Inbox"
          title={`Записать в Inbox (${MOD}+Shift+Space)`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => o.openCapture()}
        >
          <WriteIcon />
        </button>
      </Show>
      <Show when={props.notebook}>
        {(notebook) => (
          <button type="button" class="notebook-header-toggle" data-action="minimal.notebook.current"
            aria-label="Лист текущей недели" title="Лист текущей недели" aria-pressed={notebook().currentIsOpen()}
            disabled={!notebook().ready() || (o.readOnly && !notebook().currentHasSheet())}
            onMouseDown={(e) => e.preventDefault()} onClick={notebook().toggleCurrent}>
            <NotebookIcon filled={notebook().currentHasSheet()} />
          </button>
        )}
      </Show>
      <Show when={props.onOpenSearch}>
        <button
          data-action="minimal.search"
          type="button"
          class="minimal-search-toggle"
          classList={{ active: !!o.filter() }}
          aria-label="Поиск и переход"
          title={`Поиск и переход (${MOD}+K)`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onOpenSearch?.()}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </button>
      </Show>
      <DocumentMenu o={o} onAttachFile={props.onAttachFile} onConfigureDrive={props.onConfigureDrive} onOpenBackups={props.onOpenBackups} onOpenAutoReplace={props.onOpenAutoReplace} />
    </div>
  );
}

function Crumb(props: { o: Outliner; id: NodeId }) {
  const o = props.o;
  const id = props.id;
  o.nodes.acquire(id);
  onCleanup(() => o.nodes.release(id));
  const text = () => {
    o.nodes.track(id);
    if (!o.doc.has(id)) return '…';
    return plainText(o.doc.get(id).text, true) || '…';
  };
  return (
    <button data-action="ZoomHeader.6" type="button" class="crumb" title={text()} onClick={() => o.zoomTo(id, true)}>
      {text()}
    </button>
  );
}

/**
 * Explicit parent-node heading above the list, showing the node's raw text
 * as-is (with tags and inline formatting) and editable on click.
 */
export function MinimalBranchTitle(props: { o: Outliner; id: NodeId; onOpenRefs?: (req: RefPopoverRequest) => void; notebook?: NotebookState }) {
  const o = props.o;
  const id = props.id;
  o.nodes.acquire(id);
  onCleanup(() => o.nodes.release(id));
  const text = () => {
    o.nodes.track(id);
    return o.doc.nodes.get(id)?.text ?? '';
  };
  const [editing, setEditing] = createSignal<number | null>(null);
  const favorite = createMemo(() => o.doc.has(id) && o.favoriteNodes().includes(o.doc.origin(id)));
  const query = () => o.highlightFor(id);
  const terms = () => query()?.terms ?? [];
  const pieces = createMemo(() => decorate(text(), terms(), true));

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('a.url')) return;
    const tag = target.closest<HTMLElement>('[data-tag]')?.dataset.tag;
    if (tag) {
      e.preventDefault();
      return o.toggleTagFilter(tag);
    }
    const link = target.closest<HTMLElement>('[data-link]')?.dataset.link;
    if (link !== undefined && o.followLink(link, id, false)) {
      e.preventDefault();
      return;
    }
    if (o.readOnly) return;
    e.preventDefault();
    o.setFocus(null);
    const val = text();
    const at = offsetFromPoint(e.currentTarget as HTMLElement, e.clientX, e.clientY);
    setEditing(at === null ? val.length : caretOutside(val, at, true));
  };

  return (
    <div class="minimal-branch-head">
      <div class="minimal-branch-title-wrap">
        <Show
          when={editing() !== null && !o.readOnly}
          fallback={
            <h1 class="minimal-branch-title" classList={{ empty: !text().trim() }} onMouseDown={onMouseDown}>
              <Show when={text().trim()} fallback="Без названия">
                <Pieces o={o} pieces={pieces()} query={query()} />
              </Show>
            </h1>
          }
        >
          <MinimalTitleEditable o={o} id={id} text={text} initialCaret={editing()!} onDone={() => setEditing(null)} />
        </Show>
      </div>
      <Show when={props.onOpenRefs}>
        <RefBadge o={o} id={id} inTitle notebook={props.notebook} onOpen={props.onOpenRefs!} />
      </Show>
      <Show when={props.notebook?.period(id)}>
        {(week) => (
          <button type="button" class="notebook-branch-toggle" data-action="minimal.notebook.week"
            aria-label={props.notebook!.hasSheet(id) ? 'Лист этой недели' : 'Создать лист недели'}
            title={props.notebook!.hasSheet(id) ? 'Лист этой недели' : 'Создать лист недели'}
            aria-pressed={props.notebook!.session()?.week === id}
            disabled={!props.notebook!.ready() || (o.readOnly && !props.notebook!.hasSheet(id))}
            onMouseDown={(e) => e.preventDefault()} onClick={() => props.notebook!.toggle(id, week())}>
            <NotebookIcon filled={props.notebook!.hasSheet(id)} />
          </button>
        )}
      </Show>
      <button
        type="button"
        class="minimal-branch-star"
        classList={{ active: favorite() }}
        data-action="minimal.branch.favorite"
        disabled={o.readOnly}
        aria-pressed={favorite()}
        aria-label={favorite() ? 'Убрать из избранного' : 'Добавить в избранное'}
        title={favorite() ? 'Убрать из избранного' : 'Добавить в избранное'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => o.toggleFavorite(id)}
      >
        <Star filled={favorite()} size={20} />
      </button>
    </div>
  );
}

function MinimalTitleEditable(props: { o: Outliner; id: NodeId; text: () => string; initialCaret: number; onDone: () => void }) {
  let el!: HTMLDivElement;
  const syncHighlights = () => {
    if (!el) return;
    syncEditHighlights(el, el.textContent ?? '', { query: props.o.highlightFor(props.id) });
  };
  onMount(() => {
    el.textContent = props.text();
    el.focus({ preventScroll: true });
    setCaret(el, Math.min(props.initialCaret, el.textContent.length));
    syncHighlights();
  });
  onCleanup(() => clearEditHighlights(el));
  createEffect(on(props.text, (t) => {
    if (!el || el.textContent === t) return;
    const caret = selectionIn(el)?.[0] ?? t.length;
    el.textContent = t;
    setCaret(el, Math.min(caret, t.length));
    syncHighlights();
  }, { defer: true }));
  createEffect(() => {
    props.o.highlightFor(props.id);
    syncHighlights();
  });
  const finish = () => {
    const res = applyAutoReplaces(props.o.contentOf(props.id).text, props.o.autoReplaces());
    if (res.changed && !props.o.readOnly) {
      props.o.run((ctx) => {
        setText(ctx, props.id, res.text);
      }, undefined);
    }
    props.onDone();
  };
  const onInput = (e: InputEvent) => {
    const raw = el.textContent ?? '';
    if (raw.includes('\n')) {
      const clean = raw.replace(/\r?\n/g, ' ');
      const caret = selectionIn(el)?.[0] ?? clean.length;
      el.textContent = clean;
      setCaret(el, Math.min(caret, clean.length));
    }
    const text = el.textContent ?? '';
    syncHighlights();
    props.o.type(props.id, text);
    if (!e.isComposing) {
      const caret = selectionIn(el)?.[0];
      if (caret !== undefined) {
        const m = autoReplaceBeforeCaret(text, caret, props.o.autoReplaces());
        if (m) {
          const nextCaret = m.start + m.replacement.length + (caret - m.end);
          props.o.replaceRange(props.id, m.start, m.end, m.replacement, nextCaret);
          setCaret(el, nextCaret);
          syncHighlights();
        }
      }
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    pasteLink(e, el);
    if (e.defaultPrevented) return;
    const pasted = e.clipboardData?.getData('text/plain');
    if (pasted == null) return;
    const replaced = applyAutoReplaces(pasted, props.o.autoReplaces());
    if (!replaced.changed) return;
    e.preventDefault();
    document.execCommand('insertText', false, replaced.text);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (formatKeys(e, props.o, props.id, el)) return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      el.blur();
      finish();
    }
  };
  return (
    <div
      ref={el}
      class="minimal-branch-title minimal-branch-title-edit"
      contentEditable="plaintext-only"
      role="textbox"
      aria-label="Заголовок ветки"
      onInput={onInput}
      onBeforeInput={(e) => { wrapBeforeInput(e, props.o, props.id, el); }}
      onPaste={onPaste}
      onKeyDown={onKeyDown}
      onBlur={finish}
    />
  );
}
