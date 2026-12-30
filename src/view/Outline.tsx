import { WeeklyNotebook, type NotebookView } from './WeeklyNotebook';
import { notebookState } from './notebook-state';
import { watchWindowControls } from './window-controls';
import { MinimalSidebar } from './MinimalSidebar';
import { MinimalOmnibox, type OmniboxRequest } from './MinimalOmnibox';
import { RefPopover, type RefPopoverRequest } from './MinimalRefs';
import { formatDriveLink, maybeAutoBackup, pickAnyFiles, readDriveClientId, uploadToGoogleDrive, writeDriveClientId } from './gdrive';
import { AutoReplaceDialog } from './AutoReplaceDialog';
import { BackupDialog } from './BackupDialog';
import { serialize } from '../persist/serialize';
import { plural } from '../util/plural';
import { SelectionBar } from './SelectionBar';
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from 'solid-js';
import { appendChild, appendTrees, insertText } from '../model/commands';
import { nodeOf, type RowKey } from '../model/rows';
import { narrow, phone, touchCapable } from './screen';
import { createDrag } from './drag';
import { indentation } from './indent';
import { EditBar } from './EditBar';
import { keepSpot, reloaded, takeSpot } from './reload';
import { onHistoryKeys, onSelectionKeys } from './keymap';
import type { Outliner } from './outliner';
import { copyBullets, copySelectedBullets, cutBullets } from './outline-clipboard';
import { caretBoxAt, focusIn, lineHeight, offsetFromPoint } from './caret';
import { Row, type HighlightMenuRequest } from './Row';
import type { HighlightColor } from '../model/format';
import { QuickCapture } from './QuickCapture';
import { Suggest } from './Suggest';
import { Trash } from './Trash';
import { SyncDialog } from './SyncDialog';
import { Crumbs, MinimalBranchTitle } from './ZoomHeader';
import { syncZoomWithHash } from './zoom-hash';
import { Virtualizer } from './virtualizer';
import { textScalePercent } from './textsize';
import { TabBar } from './TabBar';
import { createTabsStore, type TabEntry } from './tabs';

/** Space above the first and below the last row, px; zoomed in, above the title. */
const PAD = 14;
/** Rows rendered beyond the viewport on each side, px. */
const OVERSCAN = 600;
/** Vertical padding of `.row`, px. */
const ROW_PAD = 4;
/** Width of the bullet and the gap after it, px: `--bullet` plus the `.row` gap. */
const BULLET_GAP = 26;
/** The column kept free at the end of every row for the fold arrow on a touch screen, px (`--fold` in index.css). */
const FOLD_COLUMN = 32;
/** Air kept between the caret's line and the edge it nears, in lines: room for descenders (р, у, д). */
const CARET_ROOM = 0.6;
/** Keep the active editing line in the upper 2/3 of the viewport while typing or stepping down. */
const BOTTOM_CUSHION = 1 / 3;

const MINIMAL_NAV_KEY = 'listik-minimal-nav-open';
function readMinimalNavPref(): boolean {
  try { return localStorage.getItem(MINIMAL_NAV_KEY) !== 'false'; }
  catch { return true; }
}
function writeMinimalNavPref(value: boolean): void {
  try { localStorage.setItem(MINIMAL_NAV_KEY, String(value)); }
  catch { /* Optional local view preference. */ }
}

export function Outline(props: { o: Outliner }) {
  const o = props.o;
  const navigationId = 'document-navigation';
  onCleanup(watchWindowControls());
  const navMedia = matchMedia('(max-width: 1023px)');
  const [narrowNav, setNarrowNav] = createSignal(navMedia.matches);
  const [minimalNavOpen, setMinimalNavOpen] = createSignal(!navMedia.matches && readMinimalNavPref());
  const views = new Map<string, NotebookView>();
  const notebook = notebookState(o, (week, number, y) => {
    const tab = tabs.openSheet({ week, number }, currentTabScroll());
    applyTab(tab, y);
  }, removeSheetTabs);
  const minimalOverlay = narrowNav;
  const onNavMedia = (e: MediaQueryListEvent) => {
    setNarrowNav(e.matches);
    setMinimalNavOpen(minimalOverlay() ? false : readMinimalNavPref());
  };
  navMedia.addEventListener('change', onNavMedia);
  onCleanup(() => navMedia.removeEventListener('change', onNavMedia));
  const setMinimalNav = (value: boolean) => {
    setMinimalNavOpen(value);
    if (!minimalOverlay()) writeMinimalNavPref(value);
  };
  const toggleMinimalNav = () => setMinimalNav(!minimalNavOpen());
  o.applyHideCompleted(true);
  onCleanup(() => o.applyHideCompleted(false));

  const [omnibox, setOmnibox] = createSignal<OmniboxRequest | null>(null);
  const openOmnibox = (query = '') => setOmnibox({ scope: o.zoom(), query });
  const placePortal = (week: string, y: number) => setOmnibox({
    scope: null, query: '', onPickNode: (id) => notebook.addPortal(week, y, id),
  });
  const [refPop, setRefPop] = createSignal<RefPopoverRequest | null>(null);
  const [fileDrop, setFileDrop] = createSignal(false);
  const [driveConfigOpen, setDriveConfigOpen] = createSignal(false);
  const [driveClientDraft, setDriveClientDraft] = createSignal('');
  const [backupsOpen, setBackupsOpen] = createSignal(false);
  const [autoReplaceOpen, setAutoReplaceOpen] = createSignal(false);
  const openDriveConfig = () => {
    setDriveClientDraft(readDriveClientId());
    setDriveConfigOpen(true);
  };
  const attachFiles = async (files: File[], targetRow?: RowKey, range?: [number, number]) => {
    if (o.readOnly || !files.length) return;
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
        void maybeAutoBackup(() => serialize(o.doc));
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

  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewport, setViewport] = createSignal(0);
  const [layout, bumpLayout] = createSignal(undefined, { equals: false });

  const v = new Virtualizer(o.rows, () => 24);
  onCleanup(() => v.dispose());

  /** The keyboard is up for the trash's own filter: the trash stays, it is what is typed into. */
  const [trashTyping, setTrashTyping] = createSignal(false);

  /** Where the first row starts in the scrolled area. */
  const [titleOpen, setTitleOpen] = createSignal(false);
  const titleId = () => (!narrow() || titleOpen()) ? o.zoom() : null;
  const hasHead = () => !!(titleId() || o.filter());
  const top = () => PAD;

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
  const emptyEditable = () => {
    o.rowsVersion();
    return !o.readOnly && !o.filter() && o.rows.length === 0;
  };
  const addBullet = () => o.run((ctx) => appendChild(ctx, o.rows.top));
  const rememberCaret = () => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !el.matches('.text[contenteditable]') || !windowEl.contains(el)) return;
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
  const drag = createDrag(o, () => ({ scroller, spacer, windowEl, indentProbe }));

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

  const updateMetrics = () => {
    const ch = probe.getBoundingClientRect().width / 10;
    const lh = parseFloat(getComputedStyle(windowEl).lineHeight) || 20;
    const cols = Math.max(20, Math.floor(windowEl.clientWidth / ch));
    const indent = indentation(indentProbe);
    v.setEstimate((id, depth) => {
      const n = o.doc.nodes.has(nodeOf(id)) ? o.contentOf(id) : undefined;
      const perLine = Math.max(10, Math.floor(cols - (indent.at(depth) + BULLET_GAP + 32 + (phone() ? FOLD_COLUMN : 0)) / ch));
      const lines = (text: string) => Math.max(1, Math.ceil(text.length / perLine));
      const text = n?.text ?? '';
      const textLines = text.includes('\n')
        ? text.split('\n').reduce((sum, line) => sum + lines(line), 0)
        : lines(text);
      const h = textLines * lh + ROW_PAD;
      return Math.max(touchCapable() ? 30 : 0, h);
    });
    const [start] = range();
    Array.from(windowEl.children).forEach((el, k) => v.measure(start + k, el.getBoundingClientRect().height));
    setViewport(scroller.clientHeight);
    bumpLayout();
  };

  createEffect(on(textScalePercent, () => {
    if (windowEl && probe && indentProbe) updateMetrics();
  }, { defer: true }));

  onMount(() => {
    if (!o.readOnly) {
      const runAutoBackup = () => void maybeAutoBackup(() => serialize(o.doc));
      runAutoBackup();
      const backupTimer = setInterval(runAutoBackup, 30 * 60_000);
      const onVisibility = () => {
        if (document.visibilityState === 'visible') runAutoBackup();
      };
      document.addEventListener('visibilitychange', onVisibility);
      onCleanup(() => {
        clearInterval(backupTimer);
        document.removeEventListener('visibilitychange', onVisibility);
      });
    }
    updateMetrics();
    let width = scroller.clientWidth;
    let height = scroller.clientHeight;
    const resize = new ResizeObserver(() => {
      setViewport(scroller.clientHeight);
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

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement;
      const onNotebook = target instanceof Element && !!target.closest('.weekly-notebook');
      if (!onNotebook && o.selection() && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyC' &&
          !target.closest('input, textarea, .menu') &&
          !(target.closest('[contenteditable]') && !getSelection()?.isCollapsed)) {
        e.preventDefault();
        copySelectedBullets(o);
        return;
      }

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
      if (!target.closest('input, textarea, .menu')) {
        const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
        const alt = e.altKey && !e.ctrlKey && !e.metaKey;
        const modOnly = mod && !e.shiftKey;
        const altOnly = alt && !e.shiftKey;
        if ((mod || alt) && e.shiftKey && (e.code === 'PageUp' || e.code === 'PageDown') && tabs.tabs().length > 1) {
          e.preventDefault();
          if (tabs.moveActive(e.code === 'PageUp' ? -1 : 1)) {
            scroller.parentElement?.querySelector('.minimal-tab-item.active')
              ?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' });
          }
          return;
        }
        if ((modOnly || altOnly) && e.code === 'KeyT') {
          e.preventDefault();
          openNewTab();
          return;
        }
        if ((modOnly || altOnly) && e.code === 'KeyW' && tabs.tabs().length > 1) {
          e.preventDefault();
          closeTab(tabs.activeId());
          return;
        }
        if ((modOnly || altOnly) && /^Digit[1-9]$/.test(e.code) && tabs.tabs().length > 1) {
          const digit = Number(e.code.slice(5));
          const list = tabs.tabs();
          const idx = digit === 9 ? list.length - 1 : digit - 1;
          if (idx >= 0 && idx < list.length) {
            e.preventDefault();
            const next = tabs.activateByIndex(digit, currentTabScroll());
            if (next) applyTab(next);
            return;
          }
        }
      }
      if (onNotebook || tabs.activeTab().sheet) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyM' && !o.readOnly) {
        const selected = [...o.selectedSet()];
        const f = o.focus();
        const moveIds = selected.length ? selected : f ? [f.id] : [];
        if (moveIds.length) {
          e.preventDefault();
          setOmnibox({ scope: null, query: '', moveIds });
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
          if (onSelectionKeys(e, o)) return;
          if (!o.selection() && !target.closest('[contenteditable]') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
              (e.key === 'ArrowUp' || e.key === 'ArrowDown') && enterVisibleRow(e.key === 'ArrowDown')) {
            e.preventDefault();
            return;
          }
          onHistoryKeys(e, o);
        }
      }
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
    const onCopy = (e: ClipboardEvent) => copyBullets(e, o);
    const onCut = (e: ClipboardEvent) => cutBullets(e, o);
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
    const bottomRoom = Math.max(PAD, Math.round(vh * BOTTOM_CUSHION));
    let next = st;
    if (y < st) next = y - PAD;
    else if (bottom > st + vh - bottomRoom) next = Math.min(bottom - (vh - bottomRoom), y - PAD);
    if (next === st) return;
    scroller.scrollTop = next;
    setScrollTop(scroller.scrollTop);
  };

  const revealCaret = () => {
    const el = document.activeElement as HTMLElement | null;
    if (!el?.isContentEditable || !scroller.contains(el)) return;
    const sel = getSelection();
    let r = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    if (!r?.height) r = el.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const room = (parseFloat(getComputedStyle(el).lineHeight) || 24) * CARET_ROOM;
    const bottomRoom = Math.max(room, box.height * BOTTOM_CUSHION);
    const below = r.bottom + bottomRoom - box.bottom;
    const above = box.top - (r.top - room);
    if (below > 0) {
      const delta = Math.min(below, Math.max(0, r.top - (box.top + room)));
      if (delta <= 0) return;
      scroller.scrollTop += delta;
    } else if (above > 0) {
      scroller.scrollTop -= above;
    } else return;
    setScrollTop(scroller.scrollTop);
  };

  /** Room under the last row: half the outline's height, so the end of a list can be worked on mid-screen. */
  const tail = () => Math.max(PAD, Math.round(viewport() / 2));

  let applyingTab = false;
  let pendingTabScroll: number | null = null;
  const currentTabScroll = () => pendingTabScroll ?? scroller?.scrollTop ?? 0;

  createEffect(on(o.zoom, () => {
    if (pendingTabScroll !== null) return;
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));

  const spot = reloaded() ? takeSpot() : null;
  syncZoomWithHash(o, () => true, true);
  if (spot && spot.zoom === o.zoom()) o.setQuery(spot.query, true, true);
  const tabs = createTabsStore({ zoom: o.zoom(), query: o.query() });
  const applyTab = (tab: TabEntry, y?: number) => {
    if (tab.sheet) {
      pendingTabScroll = null;
      o.setFocus(null);
      o.select(null);
      if (narrowNav()) setMinimalNavOpen(false);
      void notebook.show(tab.sheet.week, y);
      return;
    }
    notebook.close();
    applyingTab = true;
    pendingTabScroll = tab.scrollTop;
    try {
      const validZoom = tab.zoom && o.doc.has(tab.zoom) && o.doc.inOutline(tab.zoom) ? tab.zoom : null;
      o.zoomTo(validZoom, false);
      o.setQuery(tab.query, true, true);
    } finally {
      applyingTab = false;
    }
    requestAnimationFrame(() => {
      if (pendingTabScroll === null) return;
      const target = pendingTabScroll;
      pendingTabScroll = null;
      if (scroller) {
        scroller.scrollTop = target;
        setScrollTop(scroller.scrollTop);
      }
    });
  };
  createEffect(on([tabs.activeId, o.zoom, narrow], () => setTitleOpen(false)));
  const selectTab = (id: string) => {
    if (narrow() && id === tabs.activeId() && !tabs.activeTab().sheet && o.zoom()) {
      setTitleOpen(!titleOpen());
      return;
    }
    const next = tabs.activate(id, currentTabScroll());
    if (next) applyTab(next);
  };
  const openNewTab = () => {
    const created = tabs.openNew(currentTabScroll());
    applyTab(created);
  };
  const closeTab = (id: string) => {
    const { nextActive } = tabs.close(id, currentTabScroll());
    if (nextActive) applyTab(nextActive);
  };
  const openRowInNewTab = (key: RowKey) => {
    let id = nodeOf(key);
    if (!o.doc.has(id) || !o.doc.inOutline(id)) return;
    id = o.doc.origin(id);
    if (id === o.doc.root || !o.doc.has(id)) return;
    tabs.openBackground(id);
  };
  function removeSheetTabs(week: string | null) {
    for (const tab of tabs.tabs()) {
      if (!tab.sheet || (week !== null && tab.sheet.week !== week)) continue;
      if (tabs.tabs().length === 1) openNewTab();
      closeTab(tab.id);
      views.delete(tab.sheet.week);
    }
  }
  // The hidden outline still holds the last text tab. Resume it before
  // navigation, even when the destination equals its current branch.
  o.beforeZoom = () => untrack(() => {
    if (applyingTab || !tabs.activeTab().sheet) return;
    notebook.close();
    const text = tabs.lastText();
    if (text) tabs.activate(text.id);
    else tabs.openNew();
    tabs.syncActive({ zoom: o.zoom(), query: o.query() });
  });
  onCleanup(() => { o.beforeZoom = undefined; });
  const initialActive = tabs.lastText() ?? tabs.activeTab();
  createEffect(on(notebook.ready, ready => {
    if (ready && tabs.activeTab().sheet) applyTab(tabs.activeTab());
  }));
  if (o.zoom() === null && o.query() === '' && (initialActive.zoom !== null || initialActive.query !== '')) {
    applyTab(initialActive);
  }
  createEffect(() => {
    const zoom = o.zoom();
    const query = o.query();
    if (!applyingTab) tabs.syncActive({ zoom, query });
  });
  createEffect(on(o.docVersion, () => {
    const live = (id: string) => o.doc.has(id) && o.doc.inOutline(id);
    tabs.pruneDeleted(live);
    for (const tab of tabs.tabs()) {
      if (tab.sheet && !live(tab.sheet.week)) removeSheetTabs(tab.sheet.week);
    }
  }));

  const same = spot !== null && spot.zoom === o.zoom();
  onMount(() => {
    const row = same ? spot.row : null;
    if (row) requestAnimationFrame(() => {
      const i = o.rows.indexOf(row);
      if (i < 0) return;
      scroller.scrollTop = top() + v.offsetOf(i) + spot!.offset;
      setScrollTop(scroller.scrollTop);
    });
  });
  const onLeave = () => {
    tabs.saveActiveScroll(scroller.scrollTop);
    const y = scroller.scrollTop - top();
    const i = v.indexAt(Math.max(0, y));
    const row = o.rows.ids[i] ?? null;
    keepSpot({ zoom: o.zoom(), query: o.query(), row, offset: row ? y - v.offsetOf(i) : 0 });
  };
  addEventListener('pagehide', onLeave);
  onCleanup(() => removeEventListener('pagehide', onLeave));

  createEffect(on(o.homeRequests, () => {
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));

  createEffect(on(o.filter, (f) => {
    if (!f || pendingTabScroll !== null) return;
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));

  createEffect(() => {
    const focus = o.focus();
    if (focus && focus === viewportCaret) return;
    const selection = o.selection();
    const id = focus?.id ?? selection?.head;
    if (!id) return;
    const i = o.rows.indexOf(id);
    if (i >= 0) ensureVisible(i);
    if (focus) requestAnimationFrame(revealCaret);
  });

  return (
    <div class="outline minimal-outline">
      <Show when={o.opened && !o.readOnly}>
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
      <Show when={o.toast()}>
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
      <QuickCapture o={o} />
      <header class="minimal-topbar">
        <Crumbs
          o={o}
          scrolled={scrollTop() > 0}
          navOpen={minimalNavOpen()}
          onToggleNav={toggleMinimalNav}
          navId={navigationId}
          onOpenSearch={() => openOmnibox(o.query())}
          notebook={notebook}
          onAttachFile={() => void attachFromPicker()}
          onConfigureDrive={openDriveConfig}
          onOpenBackups={() => setBackupsOpen(true)}
          onOpenAutoReplace={() => setAutoReplaceOpen(true)}
        />
      </header>
      <div class="workspace" classList={{ 'with-notebook': !!tabs.activeTab().sheet }}>
        <MinimalSidebar notebook={notebook} o={o} open={minimalNavOpen} overlay={minimalOverlay} onClose={() => setMinimalNav(false)} navId={navigationId} />
        <div class="desk">
          <div class="main">
            <TabBar o={o} tabs={tabs} titleOpen={titleOpen()} onSelect={selectTab} onNew={openNewTab} onClose={closeTab} />
            <Show when={hasHead()}>
              <div class="minimal-zoomhead-wrap" classList={{ scrolled: scrollTop() > 0 }}>
                <div class="minimal-zoomhead-inner">
                  <div class="zoomhead minimal-zoomhead">
                    <Show when={titleId()} keyed>
                      {(id) => <MinimalBranchTitle o={o} id={id} onOpenRefs={setRefPop} notebook={notebook} />}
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
                </div>
              </div>
            </Show>
            <div ref={scroller} class="scroller" classList={{ 'file-drop': fileDrop() }}
              role={emptyEditable() ? 'button' : undefined} tabIndex={emptyEditable() ? 0 : undefined}
              aria-label={emptyEditable() ? 'Новый пункт' : undefined}
              onDragOver={(e) => {
                if (o.readOnly || !e.dataTransfer?.types.includes('Files')) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (!fileDrop()) setFileDrop(true);
              }}
              onDragLeave={(e) => {
                if (!fileDrop()) return;
                if (e.relatedTarget instanceof Node && scroller.contains(e.relatedTarget)) return;
                setFileDrop(false);
              }}
              onDrop={(e) => {
                if (o.readOnly) return;
                const files = Array.from(e.dataTransfer?.files ?? []);
                if (!files.length) return;
                e.preventDefault();
                setFileDrop(false);
                const rowId = (e.target instanceof Element ? e.target.closest<HTMLElement>('.row')?.dataset.id : undefined) as RowKey | undefined;
                void attachFiles(files, rowId);
              }}
              onClick={(e) => {
                if (e.target !== scroller && e.target !== spacer) return;
                if (emptyEditable()) addBullet();
                else if (o.focus()) o.setFocus(null);
                else if (o.selection()) o.select(null);
              }}
              onScroll={() => setScrollTop(scroller.scrollTop)}
              onInput={revealCaret}>
              <div ref={spacer} class="spacer" style={{ height: `${top() + total() + tail()}px` }}>
                <span ref={probe} class="probe" aria-hidden="true">0000000000</span>
                <span ref={indentProbe} class="probe indent-probe" aria-hidden="true" />
                <div ref={windowEl} class="window" style={{ transform: `translateY(${top() + v.offsetOf(range()[0])}px)` }}>
                  <For each={ids()}>
                    {(id, k) => <Row o={o} id={id} depth={o.rows.depths[range()[0] + k()]} observe={observe} grab={drag.start} onHighlightContextMenu={setHlMenu} onOpenRefs={setRefPop} notebook={notebook} onAttachFiles={(files, rowId, range) => void attachFiles(files, rowId, range)} onOpenInNewTab={openRowInNewTab} />}
                  </For>
                </div>
                <Show when={!o.readOnly && !o.filter()}>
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
                <Show when={o.hiddenDoneCount() > 0}>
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
                <Show when={o.filter()?.count === 0}>
                  <p class="no-results" role="status" style={{ top: `${top()}px` }}>
                    {o.zoom() ? 'Здесь ничего не найдено' : 'Ничего не найдено'}
                  </p>
                </Show>
              </div>
            </div>
            <Show when={notebook.session()} keyed>
              {(sheet) => (
                <WeeklyNotebook
                  sheetId={sheet.week}
                  title={notebook.title(sheet.week)}
                  ink={sheet.ink}
                  inkRevision={notebook.inkRevision()}
                  portals={notebook.portals(sheet.week)}
                  toc={notebook.toc(sheet.week)}
                  readOnly={o.readOnly}
                  position={notebook.position()}
                  portalTitle={notebook.portalTitle}
                  onInk={(change) => notebook.saveInk(sheet.week, change)}
                  onPlacePortal={(y) => placePortal(sheet.week, y)}
                  onFollowPortal={notebook.followPortal}
                  onRemovePortal={(portal) => notebook.removePortal(sheet.week, portal)}
                  onEngage={() => { if (o.focus()) o.setFocus(null); }}
                  view={views.get(sheet.week)}
                  onView={view => views.set(sheet.week, view)}
                />
              )}
            </Show>
          </div>
        </div>
        <Show when={o.trashOpen()}>
          <Trash o={o} onTyping={setTrashTyping} />
        </Show>
      </div>
      <Show when={!trashTyping()}>
        <EditBar o={o} />
      </Show>
      <SelectionBar o={o} />
      <Suggest o={o} />
      <MinimalOmnibox o={o} request={omnibox()} onClose={() => setOmnibox(null)} />
      <RefPopover o={o} notebook={notebook} request={refPop()} onClose={() => setRefPop(null)} />
      <BackupDialog
        o={o}
        open={backupsOpen()}
        onClose={() => setBackupsOpen(false)}
        onConfigureDrive={() => {
          setBackupsOpen(false);
          openDriveConfig();
        }}
      />
      <AutoReplaceDialog o={o} open={autoReplaceOpen()} onClose={() => setAutoReplaceOpen(false)} />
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
    </div>
  );
}
