import { useContext } from 'solid-js';
import { SplitContext } from './split-context';
import { watchWindowControls } from './window-controls';
import { Sidebar } from './Sidebar';
import { MinimalSidebar } from './MinimalSidebar';
import { MinimalOmnibox, type OmniboxRequest } from './MinimalOmnibox';
import { RefPopover, type RefPopoverRequest } from './MinimalRefs';
import { formatDriveLink, pickAnyFiles, readDriveClientId, uploadToGoogleDrive, writeDriveClientId } from './gdrive';
import { plural } from '../util/plural';
import { SelectionBar } from './SelectionBar';
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import { appendChild, appendTrees, insertText } from '../model/commands';
import { nodeOf, type RowKey } from '../model/rows';
import { Backlinks } from './Backlinks';
import { phone, touch, touchCapable } from './screen';
import { createDrag } from './drag';
import { indentation } from './indent';
import { EditBar } from './EditBar';
import { GoTo } from './GoTo';
import { keepSpot, reloaded, takeSpot } from './reload';
import { onGlobalKeys, onHistoryKeys, onSelectionKeys } from './keymap';
import type { Outliner } from './outliner';
import { copyBullets, cutBullets } from './outline-clipboard';
import { caretBoxAt, focusIn, lineHeight, offsetFromPoint } from './caret';
import { Row, type HighlightMenuRequest } from './Row';
import type { HighlightColor } from '../model/format';
import { RowMenu } from './RowMenu';
import { Shortcuts } from './Shortcuts';
import { Sketch } from './Sketch';
import { QuickCapture } from './QuickCapture';
import { Suggest } from './Suggest';
import { Trash } from './Trash';
import { SyncDialog } from './SyncDialog';
import { CaptureButton, NavigationIcon } from './TopBar';
import { Crumbs, MinimalBranchTitle, ZoomNote, ZoomTitle } from './ZoomHeader';
import { syncZoomWithHash } from './zoom-hash';
import { fontStack } from './fonts';
import { textScale } from './textsize';
import { Virtualizer } from './virtualizer';

/** Space above the first and below the last row, px; zoomed in, above the title. */
const PAD = 14;
/** Rows rendered beyond the viewport on each side, px. */
const OVERSCAN = 600;
/** Vertical padding of `.row`, px. */
const ROW_PAD = 4;
/** Line height of a note relative to the text's: 14 px × 1.5 against 17 px × 1.53. */
const NOTE_SCALE = 0.81;
/** Lines of a note shown under a row not being edited (`.note.clamped` in index.css). */
const NOTE_LINES = 3;
/** Width of the bullet and the gap after it, px: `--bullet` plus the `.row` gap. */
const BULLET_GAP = 26;
/** The column kept free at the end of every row for the fold arrow on a touch screen, px (`--fold` in index.css). */
const FOLD_COLUMN = 32;
/** Air kept between the caret's line and the edge it nears, in lines: room for descenders (р, у, д). */
const CARET_ROOM = 0.6;
/** Height of the "+" line under a zoomed-in list, px; matches `.add` in index.css. */
const ADD_HEIGHT = 32;

/**
 * The scrollable outline. Only rows near the viewport are in the DOM; they
 * flow normally inside a "window" shifted to the first rendered row's offset,
 * so estimate errors never make rows overlap.
 */
const MINIMAL_NAV_KEY = 'listik-minimal-nav-open';
function readMinimalNavPref(): boolean {
  try { return localStorage.getItem(MINIMAL_NAV_KEY) !== 'false'; }
  catch { return true; }
}
function writeMinimalNavPref(value: boolean): void {
  try { localStorage.setItem(MINIMAL_NAV_KEY, String(value)); }
  catch { /* Optional local view preference. */ }
}

export function Outline(props: { o: Outliner; secondary?: boolean; minimal: boolean; toggleView: () => void }) {
  const o = props.o;
  o.minimal = props.minimal;
  createEffect(() => { o.minimal = props.minimal; });
  const split = useContext(SplitContext);
  const active = () => split?.active(o) ?? true;
  const navigationId = props.secondary ? 'document-navigation-secondary' : 'document-navigation';
  if (!props.secondary) onCleanup(watchWindowControls());
  const [navigationRequests, setNavigationRequests] = createSignal(0);
  const [navigationOpen, setNavigationOpen] = createSignal(false);
  const navMedia = matchMedia('(max-width: 1023px)');
  const [minimalOverlay, setMinimalOverlay] = createSignal(navMedia.matches);
  const [minimalNavOpen, setMinimalNavOpen] = createSignal(!navMedia.matches && readMinimalNavPref());
  const onNavMedia = (e: MediaQueryListEvent) => {
    setMinimalOverlay(e.matches);
    setMinimalNavOpen(e.matches ? false : readMinimalNavPref());
  };
  navMedia.addEventListener('change', onNavMedia);
  onCleanup(() => navMedia.removeEventListener('change', onNavMedia));
  const setMinimalNav = (value: boolean) => {
    setMinimalNavOpen(value);
    if (!minimalOverlay()) writeMinimalNavPref(value);
  };
  const toggleMinimalNav = () => setMinimalNav(!minimalNavOpen());
  createEffect(() => {
    o.applyHideCompleted(!!props.minimal);
    onCleanup(() => { if (props.minimal) o.applyHideCompleted(false); });
  });
  const [omnibox, setOmnibox] = createSignal<OmniboxRequest | null>(null);
  const openOmnibox = (query = '') => setOmnibox({ scope: o.zoom(), query });
  const [refPop, setRefPop] = createSignal<RefPopoverRequest | null>(null);
  const [fileDrop, setFileDrop] = createSignal(false);
  const [driveConfigOpen, setDriveConfigOpen] = createSignal(false);
  const [driveClientDraft, setDriveClientDraft] = createSignal('');
  const openDriveConfig = () => {
    setDriveClientDraft(readDriveClientId());
    setDriveConfigOpen(true);
  };
  const attachFiles = async (files: File[], targetRow?: RowKey, range?: [number, number]) => {
    if (!props.minimal || o.readOnly || !files.length) return;
    let row = targetRow;
    let at = range;
    for (const file of files) {
      o.notify(`Загрузка «${file.name || 'файл'}» на Google Диск…`);
      try {
        const uploaded = await uploadToGoogleDrive(file);
        const link = formatDriveLink(uploaded.name, uploaded.url);
        if (row && o.rows.indexOf(row) >= 0) {
          const currentText = o.contentOf(row).text;
          if (at) {
            const [s, e] = at;
            o.run((ctx) => insertText(ctx, row!, s, e, [link]));
            at = [s + link.length, s + link.length];
          } else {
            const sep = currentText && !/\s$/.test(currentText) ? ' ' : '';
            const end = currentText.length;
            o.run((ctx) => {
              insertText(ctx, row!, end, end, [sep + link]);
            });
          }
        } else {
          o.run((ctx) => {
            appendTrees(ctx, o.rows.top, [{ text: link, children: [] }]);
          });
        }
        o.notify(`Файл «${uploaded.name}» загружен на Google Диск`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'NO_CLIENT_ID') {
          o.notify('Укажите Google Client ID для загрузки файлов', { label: 'Настроить', run: () => { o.hideToast(); openDriveConfig(); } });
          return;
        }
        o.notify(msg);
        return;
      }
    }
  };
  const attachFromPicker = async () => {
    const f = o.focus();
    const row = f ? f.id : undefined;
    const range: [number, number] | undefined = f && 'caret' in f ? [f.caret, f.caret] : undefined;
    const files = await pickAnyFiles();
    if (files.length) void attachFiles(files, row, range);
  };
  const [hlMenu, setHlMenu] = createSignal<HighlightMenuRequest | null>(null);
  createEffect(() => {
    if (!hlMenu()) return;
    const closeOnOutside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.minimal-hl-menu')) setHlMenu(null);
    };
    const closeOnKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setHlMenu(null);
      }
    };
    window.addEventListener('pointerdown', closeOnOutside, true);
    window.addEventListener('keydown', closeOnKey, true);
    onCleanup(() => {
      window.removeEventListener('pointerdown', closeOnOutside, true);
      window.removeEventListener('keydown', closeOnKey, true);
    });
  });
  let scroller!: HTMLDivElement;
  let windowEl!: HTMLDivElement;
  let probe!: HTMLSpanElement;
  let indentProbe!: HTMLSpanElement;
  let spacer!: HTMLDivElement;
  let lastCaret: { id: RowKey; caret: number } | undefined;
  let viewportCaret: typeof lastCaret;

  const observeHeader = (el: HTMLElement) => {
    const observer = new ResizeObserver(() => el.closest<HTMLElement>('.desk')?.style.setProperty('--document-header-height', `${el.getBoundingClientRect().height}px`));
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  };

  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewport, setViewport] = createSignal(0);
  const [layout, bumpLayout] = createSignal(undefined, { equals: false });

  const v = new Virtualizer(o.rows, () => 24);
  onCleanup(() => v.dispose());

  /** Only the description scrolls above the first row; the title stays in the header. */
  const [head, setHead] = createSignal(0);
  let headEl: HTMLElement | null = null;
  const headObserver = new ResizeObserver(([entry]) => setHead(entry.borderBoxSize[0].blockSize));
  onCleanup(() => headObserver.disconnect());
  const observeHead = (el: HTMLElement) => {
    headEl = el;
    headObserver.observe(el);
    setHead(el.getBoundingClientRect().height);
    onCleanup(() => {
      headObserver.unobserve(el);
      if (headEl === el) headEl = null;
      setHead(0);
    });
  };
  /** The keyboard is up for the trash's own filter: the trash stays, it is what is typed into. */
  const [trashTyping, setTrashTyping] = createSignal(false);
  /** Height of the backlinks under a zoomed-in list (Backlinks.tsx), measured the same way. */
  const [foot, setFoot] = createSignal(0);
  const footObserver = new ResizeObserver(([entry]) => setFoot(entry.borderBoxSize[0].blockSize));
  onCleanup(() => footObserver.disconnect());
  const observeFoot = (el: HTMLElement) => {
    footObserver.observe(el);
    onCleanup(() => {
      footObserver.unobserve(el);
      setFoot(0);
    });
  };
  /** Where the first row starts in the scrolled area. */
  const hasMinimalHead = () => !!props.minimal && !!(o.zoom() || o.filter());
  const top = () => PAD + (o.zoom() || hasMinimalHead() ? head() : 0);

  const range = createMemo(() => {
    o.rowsVersion();
    layout();
    return v.range(scrollTop() - top(), viewport(), OVERSCAN);
  });
  const ids = createMemo(() => {
    const [start, end] = range();
    return o.rows.ids.slice(start, end);
  });
  const total = createMemo(() => {
    o.rowsVersion();
    layout();
    return v.total;
  });
  /** A "+" under the list, home or zoomed in, adds a bullet without the keyboard. */
  const showAdd = () => !props.minimal && !o.filter() && !o.readOnly;
  const emptyEditable = () => {
    o.rowsVersion();
    return props.minimal && !o.readOnly && !o.filter() && o.rows.length === 0;
  };
  const addBullet = () => o.run((ctx) => appendChild(ctx, o.rows.top));
  const rememberCaret = () => {
    const el = document.activeElement;
    if (!props.minimal || !(el instanceof HTMLElement) || !el.matches('.text[contenteditable]') || !windowEl.contains(el)) return;
    const id = el.closest<HTMLElement>('.row')?.dataset.id;
    const caret = focusIn(el);
    if (id && caret !== null) lastCaret = { id, caret };
  };

  const enterVisibleRow = (down: boolean) => {
    const viewport = scroller.getBoundingClientRect();
    const visible = Array.from(windowEl.querySelectorAll<HTMLElement>(':scope > .row')).flatMap((row) => {
      const box = row.getBoundingClientRect();
      return box.bottom > viewport.top && box.top < viewport.bottom ? [{ row, box }] : [];
    });
    const inside = (box: DOMRect) => box.top >= viewport.top && box.bottom <= viewport.bottom;
    const remembered = lastCaret && visible.find(({ row }) => row.dataset.id === lastCaret?.id);
    const text = remembered?.row.querySelector<HTMLElement>('.text');
    if (lastCaret && text) {
      const caret = Math.min(lastCaret.caret, text.textContent?.length ?? 0);
      const box = caretBoxAt(text, caret);
      if (inside(box.height ? box : text.getBoundingClientRect())) {
        viewportCaret = { id: lastCaret.id, caret };
        o.setFocus(viewportCaret);
        return true;
      }
    }
    if (!down) visible.reverse();
    const full = visible.find(({ box }) => inside(box));
    for (const { row } of full ? [full] : visible) {
      const id = row.dataset.id;
      const body = row.querySelector<HTMLElement>('.text');
      if (!id || !body) continue;
      if (full) {
        viewportCaret = { id, caret: down ? 0 : body.textContent?.length ?? 0 };
        o.setFocus(viewportCaret);
        return true;
      }
      const box = body.getBoundingClientRect();
      const top = Math.max(box.top, viewport.top);
      const bottom = Math.min(box.bottom, viewport.bottom);
      const step = lineHeight(body);
      const half = Math.min(step / 2, (bottom - top) / 2);
      for (let y = down ? top + half : bottom - half; y > top && y < bottom; y += down ? step : -step) {
        const caret = offsetFromPoint(body, box.left + 1, y);
        if (caret === null || !inside(caretBoxAt(body, caret))) continue;
        viewportCaret = { id, caret };
        o.setFocus(viewportCaret);
        return true;
      }
    }
    return false;
  };
  const drag = createDrag(o, () => ({ scroller, spacer, windowEl, indentProbe }), () => props.minimal);

  const rowObserver = new ResizeObserver((entries) => {
    const [start] = range();
    const current = ids();
    let changed = false;
    let anchor = 0;
    for (const entry of entries) {
      const k = current.indexOf((entry.target as HTMLElement).dataset.id!);
      if (k < 0) continue;
      const i = start + k;
      const y = v.offsetOf(i) + top();
      const d = v.measure(i, entry.borderBoxSize[0].blockSize);
      if (!d) continue;
      changed = true;
      // A row above the viewport changed height: shift so the visible content stays put.
      if (y < scroller.scrollTop) anchor += d;
    }
    if (anchor) scroller.scrollTop += anchor;
    if (changed) bumpLayout();
  });
  onCleanup(() => rowObserver.disconnect());

  const observe = (el: HTMLElement) => {
    rowObserver.observe(el);
    return () => rowObserver.unobserve(el);
  };

  /** Monospace makes the estimate nearly exact: characters per line are known. */
  const updateMetrics = () => {
    const ch = probe.getBoundingClientRect().width / 10;
    const lh = parseFloat(getComputedStyle(windowEl).lineHeight) || 20;
    const cols = Math.max(20, Math.floor(windowEl.clientWidth / ch));
    // The indent changes with the viewport (index.css), so it is measured, not assumed.
    const indent = indentation(indentProbe);
    v.setEstimate((id, depth) => {
      const n = o.doc.nodes.has(nodeOf(id)) ? o.contentOf(id) : undefined;
      const perLine = Math.max(10, Math.floor(cols - (indent.at(depth) + BULLET_GAP + 32 + (phone() ? FOLD_COLUMN : 0)) / ch));
      const lines = (text: string) => Math.max(1, Math.ceil(text.length / perLine));
      const text = n?.text ?? '';
      const textLines = props.minimal && text.includes('\n')
        ? text.split('\n').reduce((sum, line) => sum + lines(line), 0)
        : lines(text);
      let h = textLines * lh + ROW_PAD;
      // Notes are set smaller (index.css): about NOTE_SCALE of a text line each, NOTE_LINES at most.
      if (!props.minimal && n?.note) {
        let shown = 0;
        for (const line of n.note.split('\n')) shown += lines(line);
        h += Math.min(NOTE_LINES, shown) * lh * NOTE_SCALE;
      }
      return Math.max(touchCapable() ? 30 : 0, h);
    });
    const [start] = range();
    Array.from(windowEl.children).forEach((el, k) => v.measure(start + k, el.getBoundingClientRect().height));
    setViewport(scroller.clientHeight);
    bumpLayout();
  };

  onMount(() => {
    updateMetrics();
    let width = scroller.clientWidth;
    let height = scroller.clientHeight;
    const resize = new ResizeObserver(() => {
      setViewport(scroller.clientHeight);
      // Shorter: on a phone the keyboard came up (index.html makes it shrink
      // the page). The row being edited must stay above it.
      if (scroller.clientHeight < height) {
        const f = o.focus();
        const i = f ? o.rows.indexOf(f.id) : -1;
        if (i >= 0) ensureVisible(i);
        revealCaret();
      }
      height = scroller.clientHeight;
      if (scroller.clientWidth === width) return;
      width = scroller.clientWidth;
      updateMetrics();
    });
    resize.observe(scroller);
    onCleanup(() => resize.disconnect());

    // Global keys and Esc also work when no row is being edited; the editing
    // row and the search box handle their own keys.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!active() || e.defaultPrevented) return;
      const target = e.target as HTMLElement;
      if (props.minimal) {
        if (e.code === 'Space' && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
          e.preventDefault();
          o.openCapture();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === 'KeyK' || e.code === 'KeyF')) {
          e.preventDefault();
          openOmnibox(o.query());
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyM' && !o.readOnly) {
          const selected = [...o.selectedSet()];
          const f = o.focus();
          const ids = selected.length ? selected : f ? [f.id] : [];
          if (ids.length) {
            e.preventDefault();
            setOmnibox({ scope: null, query: '', moveIds: ids });
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyO') {
          e.preventDefault();
          o.toggleHideCompleted();
          return;
        }
        if ((e.altKey || e.metaKey) && !e.ctrlKey && !e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
          const moved = e.code === 'BracketLeft' ? o.navGoBack() : o.navGoForward();
          if (moved) e.preventDefault();
          return;
        }
        if (omnibox()) return;
        if (emptyEditable() && !e.isComposing && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
            target === scroller && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          addBullet();
        } else if (!e.isComposing && target instanceof Element && !target.closest('input, textarea, .menu')) {
          if (e.key === 'Escape' && !target.closest('[contenteditable]') && !o.selection() && (o.query() || o.filter())) {
            e.preventDefault();
            o.setQuery('', true, true);
            return;
          }
          if (e.key === 'ArrowLeft' && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && !target.closest('[contenteditable]')) {
            e.preventDefault();
            o.zoomOut();
            return;
          }
          if (!o.readOnly) {
            if (onSelectionKeys(e, o, true)) return;
            if (!o.selection() && !target.closest('[contenteditable]') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
                (e.key === 'ArrowUp' || e.key === 'ArrowDown') && enterVisibleRow(e.key === 'ArrowDown')) {
              e.preventDefault();
              return;
            }
            onHistoryKeys(e, o, true);
          }
        }
        return;
      }
      // Quick capture to the Inbox: from anywhere, while editing too (by the physical key: any layout).
      if (e.code === 'Space' && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
        e.preventDefault();
        return o.openCapture();
      }
      // Go to a place by its name, as in Workflowy: from anywhere, the search box too.
      if (e.code === 'KeyK' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        return o.openGoTo();
      }
      // Ctrl+Alt+←/→ in a day: the day before / after, wherever the caret is.
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (o.stepDay(e.key === 'ArrowLeft' ? -1 : 1)) e.preventDefault();
        return;
      }
      if (target.isContentEditable || target.tagName === 'INPUT' || target.closest('.selectionbar, .row-menu, .menu')) return;
      if (!target.closest('.navigation-sidebar') && onSelectionKeys(e, o)) return;
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        return o.showHelp();
      }
      if (e.key === 'Escape' && (o.query() || o.filter())) return o.setQuery('', true);
      if (e.key === 'ArrowLeft' && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        return o.zoomOut();
      }
      onGlobalKeys(e, o);
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
    document.addEventListener('selectionchange', rememberCaret);
    window.addEventListener('keydown', rememberCaret, true);
    window.addEventListener('pointerdown', rememberCaret, true);
    onCleanup(() => {
      document.removeEventListener('selectionchange', rememberCaret);
      window.removeEventListener('keydown', rememberCaret, true);
      window.removeEventListener('pointerdown', rememberCaret, true);
    });
    const onCopy = (e: ClipboardEvent) => { if (props.minimal && active()) copyBullets(e, o); };
    const onCut = (e: ClipboardEvent) => { if (props.minimal && active()) cutBullets(e, o); };
    window.addEventListener('copy', onCopy);
    window.addEventListener('cut', onCut);
    onCleanup(() => {
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('cut', onCut);
    });
  });

  const ensureVisible = (i: number) => {
    const y = v.offsetOf(i) + top();
    const bottom = y + v.heightOf(i);
    const st = scroller.scrollTop;
    const vh = scroller.clientHeight;
    let next = st;
    if (y < st) next = y - PAD;
    else if (bottom > st + vh) next = bottom - vh + PAD;
    if (next === st) return;
    scroller.scrollTop = next;
    setScrollTop(scroller.scrollTop);
  };

  /**
   * Keeps the caret's line, descenders and a little air included, clear of
   * the outline's edges: at the bottom that is the editing bar over the
   * keyboard. Runs on every input, as a typed line may wrap onto a new one.
   */
  const revealCaret = () => {
    const el = document.activeElement as HTMLElement | null;
    if (!el?.isContentEditable || !scroller.contains(el)) return;
    const sel = getSelection();
    let r = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    if (!r?.height) r = el.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const room = (parseFloat(getComputedStyle(el).lineHeight) || 24) * CARET_ROOM;
    const below = r.bottom + room - box.bottom;
    const above = box.top - (r.top - room);
    if (below > 0) scroller.scrollTop += below;
    else if (above > 0) scroller.scrollTop -= above;
    else return;
    setScrollTop(scroller.scrollTop);
  };

  /** Room under the last row: half the outline's height, so the end of a list can be worked on mid-screen. */
  const tail = () => Math.max(PAD, Math.round(viewport() / 2));

  // A new text size (menu) changes characters per line and line height.
  createEffect(on([textScale, fontStack, () => props.minimal], () => updateMetrics(), { defer: true }));

  // Zooming starts at the top of the new level (zooming out then scrolls to the
  // bullet we left, through the focus effect below).
  createEffect(on(o.zoom, () => {
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));

  // A reload is the same view again: the zoom from the address, folded as
  // it was, the search and the scroll as they were (reload.ts). A new start
  // without a place in the address (the installed app always is): today's
  // day, if there is the structure.
  const again = reloaded();
  syncZoomWithHash(o, active, !o.paneManaged);
  const spot = again && !o.paneManaged ? takeSpot() : null;
  const same = spot !== null && spot.zoom === o.zoom();
  if (o.paneManaged) {
    onMount(() => requestAnimationFrame(() => { scroller.scrollTop = o.paneScroll; setScrollTop(scroller.scrollTop); }));
  } else if (again) {
    if (!props.minimal && same && spot.query) o.setQuery(spot.query, true);
    if (!props.minimal) o.stayedToday();
  } else if (!props.minimal && !location.hash) o.goToday(true);
  onMount(() => {
    const row = same ? spot.row : null;
    if (row) requestAnimationFrame(() => {
      if (headEl) setHead(headEl.getBoundingClientRect().height);
      const i = o.rows.indexOf(row);
      if (i < 0) return;
      scroller.scrollTop = top() + v.offsetOf(i) + spot!.offset;
      setScrollTop(scroller.scrollTop);
    });
  });
  const onLeave = () => {
    const y = scroller.scrollTop - top();
    const i = v.indexAt(Math.max(0, y));
    const row = o.rows.ids[i] ?? null;
    if (o.paneManaged) return;
    keepSpot({ zoom: o.zoom(), query: o.query(), row, offset: row ? y - v.offsetOf(i) : 0 });
  };
  addEventListener('pagehide', onLeave);
  onCleanup(() => removeEventListener('pagehide', onLeave));
  const onVisible = () => !props.minimal && active() && document.visibilityState === 'visible' && o.resumed();
  document.addEventListener('visibilitychange', onVisible);
  onCleanup(() => document.removeEventListener('visibilitychange', onVisible));
  onCleanup(o.watchMidnight(() => !props.minimal && active()));

  createEffect(on(o.homeRequests, () => {
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));

  // A new search shows its results from the top.
  createEffect(on(o.filter, (f) => {
    if (!f) return;
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));

  createEffect(() => {
    const focus = o.focus();
    if (focus && focus === viewportCaret) return;
    const id = focus?.id ?? (props.minimal ? o.selection()?.head : undefined);
    if (!id) return;
    if (props.minimal) o.rowsVersion();
    const i = o.rows.indexOf(id);
    if (i >= 0) ensureVisible(i);
  });

  // A click on the empty space below the rows edits the last one.
  /**
   * The guide line under the pointer: the lines of a row's indent are its
   * ancestors' (index.css `.row::before`), one per level, through each
   * ancestor's bullet. Returns that ancestor's row, and where its line runs
   * in the spacer; null off a line. Fair room either side of the 1 px line.
   */
  const guideAt = (e: MouseEvent): { key: RowKey; top: number; height: number; left: number } | null => {
    const row = e.target as HTMLElement;
    if (!row.classList?.contains('row')) return null;
    const depth = Number(row.dataset.depth);
    if (!depth) return null;
    const indent = indentation(indentProbe);
    const half = (parseFloat(getComputedStyle(row).getPropertyValue('--bullet')) || 20) / 2;
    const x = e.clientX - row.getBoundingClientRect().left;
    // The nearest line; past --deep they stand closer (index.css).
    let k = 0;
    for (let d = 1; d < depth; d++) if (Math.abs(x - indent.at(d) - half) < Math.abs(x - indent.at(k) - half)) k = d;
    if (Math.abs(x - (indent.at(k) + half)) > (touch() ? 10 : 5)) return null;
    let key: RowKey | null = row.dataset.id!;
    for (let d = depth; d > k && key; d--) key = o.rows.parentKey(key);
    const i = key ? o.rows.indexOf(key) : -1;
    if (i < 0) return null;
    const from = v.offsetOf(i + 1);
    const to = v.offsetOf(o.rows.subtreeEnd(i));
    return { key: key!, top: top() + from, height: to - from, left: windowEl.offsetLeft + indent.at(k) + half };
  };
  const [hotGuide, setHotGuide] = createSignal<{ key: RowKey; top: number; height: number; left: number } | null>(null);
  const onMouseMove = (e: MouseEvent) => {
    if (props.minimal) return;
    const g = drag.target() ? null : guideAt(e);
    const cur = hotGuide();
    if (g?.key !== cur?.key || g?.top !== cur?.top) setHotGuide(g);
  };

  const onMouseDown = (e: MouseEvent) => {
    if (props.minimal) return;
    // A click on a guide line folds the bullet whose line it is, kept in sight.
    const g = e.button === 0 ? guideAt(e) : null;
    if (g) {
      e.preventDefault();
      setHotGuide(null);
      o.fold(g.key, true);
      const i = o.rows.indexOf(g.key);
      if (i >= 0) ensureVisible(i);
      return;
    }
    if (e.target !== scroller && !(e.target as HTMLElement).classList.contains('spacer')) return;
    e.preventDefault();
    const last = o.rows.ids[o.rows.length - 1];
    if (last) o.setFocus({ id: last, caret: o.contentOf(last).text.length });
  };

  return (
    <div class="outline" classList={{ 'has-navigation': !props.minimal, 'minimal-outline': props.minimal }}>
      <Show when={!props.minimal && active()}><Shortcuts o={o} /></Show>
      <Show when={!props.minimal && active() && o.opened && !o.readOnly}>
        <SyncDialog o={o} />
      </Show>
      <Show when={o.readOnly}>
        <div class="banner" role="status">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
          Документ уже открыт в другой вкладке — здесь только просмотр. Закройте ту вкладку, и эта сразу станет редактируемой.
        </div>
      </Show>
      <Show when={active() && o.toast()}>
        {(text) => (
          <div class="toast" role="status">
            {text()}
            <Show when={o.toastLink()}>
              {(link) => (
                <>
                  {' '}
                  <button data-action="Outline.1" type="button" class="toast-link" onMouseDown={(e) => e.preventDefault()} onClick={() => link().run()}>
                    {link().label}
                  </button>
                </>
              )}
            </Show>
            <Show when={o.toastAction()}>
              {(action) => (
                <button data-action="Outline.2" type="button" class="toast-action" onMouseDown={(e) => e.preventDefault()} onClick={() => action().run()}>
                  {action().label}
                </button>
              )}
            </Show>
          </div>
        )}
      </Show>
      <Show when={active()}><QuickCapture o={o} minimal={props.minimal} /><Show when={!props.minimal}><GoTo o={o} /></Show></Show>
      <Show when={!props.minimal}>
      <header class="workspace-heading headingbar">
        <div class="zoom-heading">
          <Show when={o.zoom()} keyed fallback={<div class="document-home-title">Главная</div>}>{(id) => <ZoomTitle o={o} id={id} />}</Show>
        </div>
        <CaptureButton o={o} />
        <button class="navigation-toggle navigation-hamburger icon-button" type="button" data-action="navigation.open"
          aria-label={navigationOpen() ? 'Свернуть панель навигации' : 'Открыть панель навигации'}
          title={navigationOpen() ? 'Свернуть панель' : 'Открыть панель'}
          aria-expanded={navigationOpen()} aria-controls={navigationId}
          onMouseDown={(e) => e.preventDefault()} onClick={() => setNavigationRequests((n) => n + 1)}><NavigationIcon /></button>
      </header>
      </Show>
      <Show when={props.minimal}>
        <header class="minimal-topbar">
          <Crumbs o={o} scrolled={scrollTop() > 0} navigation minimal={props.minimal} toggleView={props.toggleView} navOpen={minimalNavOpen()} onToggleNav={toggleMinimalNav} navId={navigationId} onOpenSearch={() => openOmnibox(o.query())} onAttachFile={() => void attachFromPicker()} onConfigureDrive={openDriveConfig} />
        </header>
      </Show>
      <div class="workspace">
        <Show when={!props.minimal}>
        <Sidebar o={o} requests={navigationRequests} onOpenChange={setNavigationOpen} active={active} navigationId={navigationId} />
        </Show>
        <Show when={props.minimal}>
          <MinimalSidebar o={o} open={minimalNavOpen} overlay={minimalOverlay} onClose={() => setMinimalNav(false)} navId={navigationId} />
        </Show>
        {/* The list and, zoomed in, the bullet's sketch: left of it, or above it on an upright screen. */}
        <div class="desk">
        <Show when={!props.minimal && o.sketchShown()} keyed>
          {(id) => <Sketch o={o} id={id} />}
        </Show>
        <div class="main">
          <Show when={!props.minimal}>
            <header ref={observeHeader} class="document-header">
              <Crumbs o={o} scrolled={scrollTop() > 0} navigation minimal={props.minimal} toggleView={props.toggleView} />
            </header>
          </Show>
          <div ref={scroller} class="scroller" classList={{ 'on-guide': !props.minimal && !!hotGuide(), 'file-drop': !!props.minimal && fileDrop() }}
            role={emptyEditable() ? 'button' : undefined} tabIndex={emptyEditable() ? 0 : undefined}
            aria-label={emptyEditable() ? 'Новый пункт' : undefined}
            onDragOver={(e) => {
              if (!props.minimal || o.readOnly || !e.dataTransfer?.types.includes('Files')) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (!fileDrop()) setFileDrop(true);
            }}
            onDragLeave={(e) => {
              if (!props.minimal || !fileDrop()) return;
              if (e.relatedTarget instanceof Node && scroller.contains(e.relatedTarget)) return;
              setFileDrop(false);
            }}
            onDrop={(e) => {
              if (!props.minimal || o.readOnly) return;
              const files = Array.from(e.dataTransfer?.files ?? []);
              if (!files.length) return;
              e.preventDefault();
              setFileDrop(false);
              const rowId = (e.target instanceof Element ? e.target.closest<HTMLElement>('.row')?.dataset.id : undefined) as RowKey | undefined;
              void attachFiles(files, rowId);
            }}
            onClick={(e) => {
              if (!props.minimal || (e.target !== scroller && e.target !== spacer)) return;
              if (emptyEditable()) addBullet();
              else if (o.focus()) o.setFocus(null);
              else if (o.selection()) o.select(null);
            }}
            onScroll={() => { o.paneScroll = scroller.scrollTop; setScrollTop(scroller.scrollTop); }}
            onMouseDown={onMouseDown} onMouseMove={onMouseMove} onMouseLeave={() => setHotGuide(null)} onInput={revealCaret}>
            <div ref={spacer} class="spacer" style={{ height: `${top() + total() + tail() + (showAdd() ? ADD_HEIGHT : 0) + foot()}px` }}>
              <span ref={probe} class="probe" aria-hidden="true">0000000000</span>
              <span ref={indentProbe} class="probe indent-probe" aria-hidden="true" />
              <Show when={!props.minimal && o.zoom()} keyed>
                {(id) => (
                  <div ref={observeHead} class="zoomhead">
                    <ZoomNote o={o} id={id} />
                  </div>
                )}
              </Show>
              <Show when={hasMinimalHead()}>
                <div ref={observeHead} class="zoomhead minimal-zoomhead">
                  <Show when={o.zoom()} keyed>
                    {(id) => <MinimalBranchTitle o={o} id={id} onOpenRefs={setRefPop} />}
                  </Show>
                  <Show when={o.filter()}>
                    {(f) => (
                      <div class="minimal-filter-bar" role="region" aria-label="Активный фильтр">
                        <button
                          type="button"
                          class="minimal-filter-query"
                          onClick={() => openOmnibox(o.query())}
                          title="Изменить поиск"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                          </svg>
                          <span class="minimal-filter-text">{o.query()}</span>
                          <span class="minimal-filter-count">
                            {f().count} {plural(f().count, 'пункт', 'пункта', 'пунктов')}
                          </span>
                        </button>
                        <button
                          type="button"
                          class="minimal-filter-clear"
                          aria-label="Сбросить фильтр"
                          title="Сбросить фильтр (Esc)"
                          onClick={() => o.setQuery('', true, true)}
                        >×</button>
                      </div>
                    )}
                  </Show>
                </div>
              </Show>
              <div ref={windowEl} class="window" style={{ transform: `translateY(${top() + v.offsetOf(range()[0])}px)` }}>
                <For each={ids()}>
                  {(id, k) => <Row o={o} id={id} depth={o.rows.depths[range()[0] + k()]} observe={observe} grab={drag.start} minimal={props.minimal} onHighlightContextMenu={setHlMenu} onOpenRefs={props.minimal ? setRefPop : undefined} onAttachFiles={props.minimal ? (files, rowId, range) => void attachFiles(files, rowId, range) : undefined} />}
                </For>
              </div>
              <Show when={props.minimal && !o.readOnly && !o.filter()}>
                <button
                  data-action="minimal.empty.add"
                  type="button"
                  class="minimal-empty-add"
                  style={{ top: `${top() + total() + 6}px` }}
                  aria-label="Добавить пункт"
                  title="Добавить пункт"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    addBullet();
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
                    <path d="M6 2v8M2 6h8" />
                  </svg>
                </button>
              </Show>
              <Show when={props.minimal && o.hiddenDoneCount() > 0}>
                <button
                  data-action="minimal.show-completed"
                  type="button"
                  class="minimal-hidden-done"
                  style={{ top: `${top() + total() + (!o.readOnly && !o.filter() ? 36 : 10)}px` }}
                  onClick={(e) => {
                    e.stopPropagation();
                    o.setHideCompleted(false);
                  }}
                >
                  <span>Скрыто выполненных: {o.hiddenDoneCount()}</span>
                  <span class="minimal-hidden-done-action">Показать</span>
                </button>
              </Show>
              <Show when={drag.target()}>
                {(t) => <div class="drop-line" style={{ top: `${t().top}px`, left: `${t().left}px` }} />}
              </Show>
              {/* The guide line under the pointer, lit through its bullet's whole branch: a click folds it. */}
              <Show when={!props.minimal && hotGuide()}>
                {(g) => <div class="guide-hot" style={{ top: `${g().top}px`, height: `${g().height}px`, left: `${g().left}px` }} />}
              </Show>
              {/* A search that finds nothing says so, rather than leaving a blank page. */}
              <Show when={o.filter()?.count === 0}>
                <p class="no-results" role="status" style={{ top: `${top()}px` }}>
                  {o.zoom() ? 'Здесь ничего не найдено' : 'Ничего не найдено'}
                </p>
              </Show>
              <Show when={showAdd()}>
                {/* Sits right under the last row: the rows above it end at `total`. */}
                <button data-action="Outline.3"
                  type="button"
                  class="add"
                  style={{ top: `${top() + total()}px` }}
                  title="Новый пункт"
                  aria-label="Новый пункт"
                  onClick={addBullet}
                >
                  <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                    <path d="M6 1.5v9M1.5 6h9" />
                  </svg>
                </button>
              </Show>
              {/* Under a zoomed-in list (and its "+"): the places that link here, the way back. */}
              <Show when={!props.minimal && o.zoom()} keyed>
                {(id) => (
                  <div ref={observeFoot} class="backlinks-slot" style={{ top: `${top() + total() + (showAdd() ? ADD_HEIGHT : 0)}px` }}>
                    <Backlinks o={o} id={id} />
                  </div>
                )}
              </Show>
            </div>
          </div>
        </div>
        </div>
        {/* Beside the outline, not over it: the caret and the work stay there. Out of the way of a phone's keyboard, unless that keyboard types into its filter. */}
        <Show when={o.trashOpen()}>
          <Trash o={o} onTyping={setTrashTyping} />
        </Show>
      </div>
      {/* Its buttons act on the row being edited; not while the keys go to the trash's filter. */}
      <Show when={active() && !trashTyping()}>
        <EditBar o={o} minimal={props.minimal} />
      </Show>
      <Show when={active()}><SelectionBar o={o} minimal={props.minimal} /></Show>
      <Show when={active()}>
        <Suggest o={o} minimal={props.minimal} />
        <Show when={props.minimal}>
          <MinimalOmnibox o={o} request={omnibox()} onClose={() => setOmnibox(null)} />
          <RefPopover o={o} request={refPop()} onClose={() => setRefPop(null)} />
          <Show when={driveConfigOpen()}>
            <div class="omnibox-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setDriveConfigOpen(false); }}>
              <form
                class="minimal-drive-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Настройка Google Диска"
                onSubmit={(e) => {
                  e.preventDefault();
                  writeDriveClientId(driveClientDraft());
                  setDriveConfigOpen(false);
                  o.notify(driveClientDraft().trim() ? 'Google Client ID сохранён' : 'Google Client ID очищен');
                }}
              >
                <div class="minimal-drive-title">Google Диск</div>
                <p class="minimal-drive-desc">
                  Файлы загружаются приватно в папку <code>Listik</code> на вашем Диске, а в текст вставляется ссылка <code>[имя](url)</code>.
                </p>
                <input
                  type="text"
                  class="minimal-drive-input"
                  value={driveClientDraft()}
                  placeholder="OAuth Client ID (…apps.googleusercontent.com)"
                  aria-label="Google OAuth Client ID"
                  autofocus
                  onInput={(e) => setDriveClientDraft(e.currentTarget.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setDriveConfigOpen(false); } }}
                />
                <div class="minimal-drive-actions">
                  <button type="button" class="minimal-drive-btn" onClick={() => setDriveConfigOpen(false)}>Отмена</button>
                  <button type="submit" class="minimal-drive-btn primary">Сохранить</button>
                </div>
              </form>
            </div>
          </Show>
          <Show when={hlMenu()}>
            {(m) => {
              const swatches: { color: HighlightColor; label: string }[] = [
                { color: 'y', label: 'Жёлтый' },
                { color: 'g', label: 'Лаймовый' },
                { color: 'r', label: 'Коралловый' },
                { color: 'c', label: 'Циан' },
              ];
              const left = Math.max(8, Math.min(m().x, innerWidth - 216));
              const topPos = Math.max(8, Math.min(m().y + 6, innerHeight - 52));
              const pick = (color: HighlightColor | null) => {
                o.setHighlight(m().id, m().start, m().end, color);
                setHlMenu(null);
              };
              return (
                <div
                  class="minimal-hl-menu"
                  role="menu"
                  aria-label="Цвет выделения"
                  style={{ left: `${left}px`, top: `${topPos}px` }}
                  onMouseDown={(e) => e.preventDefault()}
                >
                  <For each={swatches}>
                    {(s) => (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={m().color === s.color}
                        aria-label={s.label}
                        title={s.label}
                        class="minimal-hl-swatch-btn"
                        classList={{ active: m().color === s.color }}
                        onClick={() => pick(s.color)}
                      >
                        <span class={`hl-swatch hl-swatch-${s.color}`} aria-hidden="true" />
                      </button>
                    )}
                  </For>
                  <span class="minimal-hl-sep" aria-hidden="true" />
                  <button
                    type="button"
                    role="menuitem"
                    class="minimal-hl-remove"
                    aria-label="Убрать выделение"
                    title="Убрать выделение"
                    onClick={() => pick(null)}
                  >×</button>
                </div>
              );
            }}
          </Show>
        </Show>
        <Show when={!props.minimal}><RowMenu o={o} /></Show>
      </Show>
    </div>
  );
}
