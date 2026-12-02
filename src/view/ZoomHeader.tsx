import { DocumentMenu, WriteIcon } from './Menu';
import { Star } from './SearchBar';
import { NavigationIcon } from './TopBar';
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import { prependChild } from '../model/commands';
import { calendarName } from '../model/calendar';
import { caretOutside, plainText } from '../model/format';
import { decorate } from '../model/search';
import type { NodeId } from '../model/types';
import { caretOnFirstLine, caretOnLastLine, offsetFromPoint, selectionIn, setCaret } from './caret';
import { clearEditHighlights, syncEditHighlights } from './edit-highlights';
import { formatKeys, onGlobalKeys } from './keymap';
import { RefBadge, type RefPopoverRequest } from './MinimalRefs';
import type { Outliner, TitleEdit } from './outliner';
import { Pieces, pasteLink } from './Row';
import { ALT, MOD, touchCapable } from './screen';
import { plural } from '../util/plural';

/**
 * The path from the root to where you are, the place itself included:
 * "Главная" alone on the home page. Crumbs navigate; a separate button
 * folds or unfolds the first level. The path stays above the list while the
 * zoomed-in title stays above it; only the description and rows scroll.
 * One line that never shortens a crumb: a long path scrolls sideways and
 * stays at its end, so the bullets next to where you are show whole.
 */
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

/** The narrowest the place's own crumb gets before the path scrolls instead, px (~8 characters). */
const CURRENT_MIN = 72;

export function Crumbs(props: {
  o: Outliner;
  scrolled: boolean;
  navigation?: boolean;
  minimal?: boolean;
  toggleView?: () => void;
  navOpen?: boolean;
  onToggleNav?: () => void;
  navId?: string;
  onOpenSearch?: () => void;
  onAttachFile?: () => void;
  onConfigureDrive?: () => void;
}) {
  const o = props.o;
  let nav!: HTMLElement;
  const level = createMemo(() => o.levelState());
  const collapse = () => level().open.length > 0;
  const levelLabel = () => collapse() ? 'Свернуть первый уровень' : 'Развернуть первый уровень';
  /** From the root's first child down to the zoomed-in bullet. */
  const path = createMemo(() => {
    o.rowsVersion();
    const id = o.zoom();
    const out: NodeId[] = [];
    if (!id || !o.doc.has(id)) return out;
    for (let p: NodeId | null = id; p !== null && p !== o.doc.root; p = o.doc.get(p).parent) out.unshift(p);
    return out;
  });

  /**
   * Shows the end of the path; a faded left edge says there is more of it.
   * A path only a little too long does not scroll a few letters of "Главная"
   * under the fade: the place's own crumb gives way (its whole text is the
   * title below), down to CURRENT_MIN.
   */
  const toEnd = () => {
    const current = nav.querySelector<HTMLElement>('.crumb.current');
    if (current) {
      current.style.maxWidth = '';
      const over = nav.scrollWidth - nav.clientWidth;
      const width = current.getBoundingClientRect().width;
      if (over > 0 && width - over >= CURRENT_MIN) current.style.maxWidth = `${width - over}px`;
    }
    nav.scrollLeft = nav.scrollWidth;
    clip();
  };
  const clip = () => nav.classList.toggle('clipped', nav.scrollLeft > 1);
  // Kept at the end when the path changes, a crumb is renamed or the bar is resized.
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
      {/* Calendar days keep their two horizontal navigation buttons together. */}
      <Show when={!props.minimal && o.zoomDay()}>
        <div class="day-steps">
          <For each={[-1, 1] as const}>
            {(step) => (
              <button data-action="ZoomHeader.2"
                type="button"
                class="day-step"
                title={step < 0 ? `Предыдущий день (${MOD}+${ALT}+←)` : `Следующий день (${MOD}+${ALT}+→)`}
                aria-label={step < 0 ? 'Предыдущий день' : 'Следующий день'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => o.stepDay(step)}
              >
                <svg width="8" height="12" viewBox="0 0 8 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d={step < 0 ? 'M6 1.5 1.5 6 6 10.5' : 'M2 1.5 6.5 6 2 10.5'} />
                </svg>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.minimal && props.onToggleNav}>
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
      <nav ref={nav} class="crumbs" aria-label="Путь" onScroll={clip}>
        {/* Home. A crumb only leads somewhere: folding the level is the button at the bar's end (UX audit, 29 October 2026). */}
        <button data-action="ZoomHeader.1"
          type="button"
          class="crumb"
          classList={{ current: !path().length }}
          aria-current={path().length ? undefined : 'page'}
          aria-label={props.minimal ? 'Главная' : undefined}
          title={path().length ? 'На главную' : 'Главная'}
          onClick={() => (path().length ? o.zoomTo(null, true) : o.goHome())}
        >
          <Show when={props.minimal} fallback="Главная">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
              <path d="M9 21v-8h6v8" />
            </svg>
          </Show>
        </button>
        <For each={path()}>
          {(p, i) => (
            <>
              <svg class="sep" width="8" height="10" viewBox="0 0 8 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M2.5 1.5 6 5l-3.5 3.5" />
              </svg>
              <Crumb o={o} id={p} current={i() === path().length - 1} minimal={props.minimal} />
            </>
          )}
        </For>
      </nav>
      {/* What a search found: beside the path, the field keeping its room for the query (Apple's search fields
          carry no count). Nothing found has its own words over the list ("Ничего не найдено"). */}
      <Show when={!props.minimal && o.filter()?.count}>
        {(n) => <span class="count">{n()} {plural(n(), 'пункт', 'пункта', 'пунктов')}</span>}
      </Show>
      {/* The first level here folded, an overview; again, open (`toggleLevel`): once the place's own crumb did it, unseen. */}
      <Show when={!props.minimal || level().kids.length > 0}>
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
      {/* Zoomed in: the bullet's sketch beside the list (Sketch.tsx), opened or put away: an icon, coral when the bullet has a sketch. */}
      <Show when={!props.minimal && path().length}>
        <button data-action="ZoomHeader.4"
          type="button"
          class="sketch-toggle"
          classList={{ has: o.hasSketch() }}
          aria-pressed={!!o.sketchShown()}
          aria-label={o.hasSketch() ? 'Скетч (есть)' : 'Скетч'}
          title={o.sketchShown() ? 'Убрать скетч' : o.hasSketch() ? 'В пункте есть скетч — показать' : 'Скетч: рисовать рядом с пунктом'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => o.toggleSketch()}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 17c3-6 5-9 7-9s0 8 3 8 4-7 8-9" />
            <path d="M3 21h18" />
          </svg>
        </button>
      </Show>
      <Show when={props.minimal && !o.readOnly && touchCapable()}>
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
      <Show when={props.minimal && props.onOpenSearch}>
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
      <Show when={props.navigation}><DocumentMenu o={o} minimal={props.minimal} toggleView={props.toggleView} onAttachFile={props.onAttachFile} onConfigureDrive={props.onConfigureDrive} /></Show>
    </div>
  );
}

function Crumb(props: { o: Outliner; id: NodeId; current: boolean; minimal?: boolean }) {
  const o = props.o;
  const id = props.id;
  o.nodes.acquire(id);
  onCleanup(() => o.nodes.release(id));
  // In legacy, calendar bullets show human-readable dates; in minimal, every node shows its raw text as-is.
  const text = () => {
    o.nodes.track(id);
    if (!o.doc.has(id)) return '…';
    return (props.minimal ? null : calendarName(o.doc, id, 'crumb')) ?? (plainText(o.doc.get(id).text, !!props.minimal) || '…');
  };
  return (
    <Show
      when={!props.current}
      fallback={
        // The place's own crumb: where you are, no action (the level's folding is the bar's button).
        <button data-action="ZoomHeader.5" type="button" class="crumb current" aria-current="page" title={text()}>
          {text()}
        </button>
      }
    >
      <button data-action="ZoomHeader.6" type="button" class="crumb" title={text()} onClick={() => o.zoomTo(id, true)}>
        {text()}
      </button>
    </Show>
  );
}

/**
 * The fixed zoom title and the separately mounted, scrolling note show like
 * a row: tags filter on a click, links lead to their bullet, bold and
 * italic are styled. A click elsewhere makes that part editable where the
 * click was (TitleEditable, TitleNoteEditable); so does Ctrl+↑ from the
 * first row (`titleRequests`), and Shift+Enter goes between the two.
 */
export function ZoomTitle(props: { o: Outliner; id: NodeId }) {
  return <ZoomContent {...props} part="title" />;
}

export function ZoomNote(props: { o: Outliner; id: NodeId }) {
  return <ZoomContent {...props} part="note" />;
}

/**
 * Minimal UI: explicit parent-node heading above the list, showing the node's
 * raw text as-is (with tags and inline formatting) and editable on click.
 */
export function MinimalBranchTitle(props: { o: Outliner; id: NodeId; onOpenRefs?: (req: RefPopoverRequest) => void }) {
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
                <Pieces o={o} pieces={pieces()} query={query()} minimal />
              </Show>
            </h1>
          }
        >
          <MinimalTitleEditable o={o} id={id} text={text} initialCaret={editing()!} onDone={() => setEditing(null)} />
        </Show>
      </div>
      <Show when={props.onOpenRefs}>
        <RefBadge o={o} id={id} inTitle onOpen={props.onOpenRefs!} />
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
  const onInput = () => {
    const raw = el.textContent ?? '';
    if (raw.includes('\n')) {
      const clean = raw.replace(/\r?\n/g, ' ');
      const caret = selectionIn(el)?.[0] ?? clean.length;
      el.textContent = clean;
      setCaret(el, Math.min(caret, clean.length));
    }
    syncHighlights();
    props.o.type(props.id, el.textContent ?? '');
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (formatKeys(e, props.o, props.id, el, false)) return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      el.blur();
      props.onDone();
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
      onPaste={(e) => pasteLink(e, el)}
      onKeyDown={onKeyDown}
      onBlur={props.onDone}
    />
  );
}

/** Both locations share Outliner's editing state, with one editor per part. */
function ZoomContent(props: { o: Outliner; id: NodeId; part: 'title' | 'note' }) {
  const o = props.o;
  const id = props.id;
  o.nodes.acquire(id);
  onCleanup(() => o.nodes.release(id));
  const node = () => {
    o.nodes.track(id);
    return o.doc.nodes.get(id);
  };
  const text = () => node()?.text ?? '';
  const note = () => node()?.note ?? '';
  // Kept by the Outliner, so the editing bar on a touch screen sees it too.
  const edit = o.titleEdit;
  const setEdit = o.editTitle;
  if (props.part === 'title') {
    setEdit(null);
    onCleanup(() => setEdit(null));
  }
  /** An editor lost focus: editing ends, unless it has moved to the other part already. */
  const leave = (isNote: boolean) => edit()?.note === isNote && setEdit(null);
  const query = () => o.highlightFor(id);
  const terms = () => query()?.terms ?? [];
  const pieces = createMemo(() => decorate(text(), terms()));
  const notePieces = createMemo(() => decorate(note(), terms()));
  /** A day (month, week…) of the calendar: its date in words above its tags, which turn small. */
  const dated = createMemo(() => (text(), o.doc.has(id) ? calendarName(o.doc, id, 'title') : null));

  if (props.part === 'title') createEffect(on(o.titleRequests, () => !o.readOnly && setEdit({ note: false, caret: text().length }), { defer: true }));

  const onMouseDown = (isNote: boolean) => (e: MouseEvent) => {
    if (e.button !== 0) return;
    // A web address opens on its click; the title is not edited.
    if ((e.target as HTMLElement).closest('a.url')) return;
    e.preventDefault();
    const target = e.target as HTMLElement;
    const tag = target.dataset.tag;
    if (tag) return o.filterByTag(tag);
    const link = target.closest<HTMLElement>('[data-link]')?.dataset.link;
    if (link !== undefined) return o.followLink(link, id);
    if (o.readOnly) return;
    const value = isNote ? note() : text();
    const at = offsetFromPoint(e.currentTarget as HTMLElement, e.clientX, e.clientY);
    setEdit({ note: isNote, caret: at === null ? value.length : caretOutside(value, at) });
  };

  return (
    <>
      <Show when={props.part === 'title'}>
        <button class="node-favorite" type="button" disabled={o.readOnly}
          aria-label={node()?.favorite ? 'Убрать ноду из избранного' : 'Добавить ноду в избранное'}
          title={node()?.favorite ? 'Убрать ноду из избранного' : 'Добавить ноду в избранное'}
          aria-pressed={!!node()?.favorite}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => o.toggleFavorite(id)}>
          <Star filled={!!node()?.favorite} size={22} />
        </button>
        <Show
          when={edit() && !edit()!.note}
          fallback={
            <>
              <Show when={dated()}>
                <div class="zoom-date" aria-hidden="true">{dated()}</div>
              </Show>
              <div class="zoom-title" classList={{ dated: !!dated() }} onMouseDown={onMouseDown(false)}>
                <Pieces o={o} pieces={pieces()} query={query()} />
              </div>
            </>
          }
        >
          <TitleEditable o={o} id={id} text={text} caret={edit()!.caret} edit={setEdit} leave={() => leave(false)} />
        </Show>
      </Show>
      <Show when={props.part === 'note'}>
        <Show
          when={edit()?.note}
          fallback={
            <Show when={note()}>
              <div class="note zoom-note" onMouseDown={onMouseDown(true)}>
                <Pieces o={o} pieces={notePieces()} query={query()} />
              </div>
            </Show>
          }
        >
          <TitleNoteEditable o={o} id={id} note={note} caret={edit()!.caret} edit={setEdit} leave={() => leave(true)} textLength={() => text().length} />
        </Show>
        </Show>
    </>
  );
}

interface TitleEditorProps {
  o: Outliner;
  id: NodeId;
  caret: number;
  /** Moves editing to the other part, or ends it (null). */
  edit: (e: TitleEdit) => void;
  leave: () => void;
}

/**
 * The title being edited. Like a row's editor, the DOM is the source of
 * truth while typing; outside changes (undo) are written back. Enter starts
 * the first child, Shift+Enter goes to the note; leaving shows the title again.
 */
function TitleEditable(props: TitleEditorProps & { text: () => string }) {
  const o = props.o;
  const id = props.id;
  const text = props.text;
  let el!: HTMLDivElement;

  onMount(() => {
    el.textContent = text();
    el.focus({ preventScroll: true });
    setCaret(el, Math.min(props.caret, text().length));
  });

  createEffect(on(text, (t) => {
    if (el.textContent === t) return;
    const caret = selectionIn(el)?.[0];
    el.textContent = t;
    if (caret !== undefined) setCaret(el, Math.min(caret, t.length));
  }, { defer: true }));

  createEffect(on(o.titleRequests, () => {
    el.focus();
    setCaret(el, el.textContent?.length ?? 0);
  }, { defer: true }));

  const onInput = () => {
    const t = el.textContent ?? '';
    if (el.childNodes.length > 1 || el.firstElementChild || t.includes('\n')) {
      const caret = selectionIn(el)?.[0] ?? t.length;
      el.textContent = t.replace(/\n/g, ' ');
      setCaret(el, caret);
    }
    o.type(id, el.textContent ?? '');
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || formatKeys(e, o, id, el, false)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return;
      if (e.shiftKey) return props.edit({ note: true, caret: o.doc.get(id).note.length });
      o.run((ctx) => prependChild(ctx, id));
    } else if (e.key === 'ArrowDown' && !e.altKey && !e.shiftKey && caretOnLastLine(el)) {
      // Down into the note first, if there is one; then the first row.
      if (o.doc.get(id).note) {
        e.preventDefault();
        return props.edit({ note: true, caret: 0 });
      }
      const first = o.rows.ids[0];
      if (first) {
        e.preventDefault();
        o.setFocus({ id: first, caret: 0 });
      }
    } else if (e.key === 'ArrowLeft' && e.altKey && !e.shiftKey) {
      e.preventDefault();
      o.zoomOut();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      el.blur();
    } else {
      onGlobalKeys(e, o);
    }
  };

  return (
    <div
      ref={el}
      class="zoom-title"
      contentEditable="plaintext-only"
      onFocus={() => o.setFocus(null)}
      onBlur={() => props.leave()}
      onInput={onInput}
      onPaste={(e) => pasteLink(e, el)}
      onKeyDown={onKeyDown}
      onBeforeInput={(e) => historyInput(e, o)}
    />
  );
}

/**
 * The zoomed-in bullet's note being edited, as a row's (NoteEditable in
 * Row.tsx): Enter starts a new line; Shift+Enter, Esc or Backspace in an
 * empty note go back to the title.
 */
function TitleNoteEditable(props: TitleEditorProps & { note: () => string; textLength: () => number }) {
  const o = props.o;
  const id = props.id;
  const note = props.note;
  let el!: HTMLDivElement;
  // An empty last line only shows with a placeholder "\n" after it (Row.tsx).
  const read = () => (el.textContent ?? '').replace(/\n$/, '');
  const write = (t: string) => {
    el.textContent = t.endsWith('\n') ? `${t}\n` : t;
  };
  const toTitle = () => props.edit({ note: false, caret: props.textLength() });

  onMount(() => {
    write(note());
    el.focus({ preventScroll: true });
    setCaret(el, Math.min(props.caret, note().length));
  });

  createEffect(on(note, (t) => {
    if (read() === t) return;
    const caret = selectionIn(el)?.[0];
    write(t);
    if (caret !== undefined) setCaret(el, Math.min(caret, t.length));
  }, { defer: true }));

  const onInput = () => {
    // Pasting/filling multiline content can insert <br> or block elements.
    // Preserve those line boundaries before normalizing to plain text.
    if (el.querySelector('br, div, p')) {
      const caret = selectionIn(el)?.[0];
      write(el.innerText.replace(/\n$/, ''));
      if (caret !== undefined) setCaret(el, caret);
    }
    o.typeNote(id, read());
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || formatKeys(e, o, id, el, true)) return;
    const mod = e.ctrlKey || e.metaKey;
    const [start, end] = selectionIn(el) ?? [0, 0];
    const handle = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (e.key === 'Enter' && mod) return handle(() => {});
    if ((e.key === 'Enter' && e.shiftKey) || e.key === 'Escape') return handle(toTitle);
    if (e.key === 'Backspace' && start === 0 && end === 0 && !read()) return handle(toTitle);
    if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !mod && caretOnFirstLine(el)) return handle(toTitle);
    if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !mod && caretOnLastLine(el)) {
      const first = o.rows.ids[0];
      if (first) return handle(() => o.setFocus({ id: first, caret: 0 }));
      return;
    }
    onGlobalKeys(e, o);
  };

  return (
    <div
      ref={el}
      class="note zoom-note"
      contentEditable="plaintext-only"
      onFocus={() => o.setFocus(null)}
      onBlur={() => props.leave()}
      onInput={onInput}
      onPaste={(e) => pasteLink(e, el)}
      onKeyDown={onKeyDown}
      onBeforeInput={(e) => historyInput(e, o)}
    />
  );
}

/** Undo and redo from the browser's own menu, which bypass keydown. */
function historyInput(e: InputEvent, o: Outliner): void {
  if (e.inputType === 'historyUndo') {
    e.preventDefault();
    o.undo();
  } else if (e.inputType === 'historyRedo') {
    e.preventDefault();
    o.redo();
  }
}
