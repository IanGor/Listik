import { Favorites, toggleFavorite } from '../model/favorites';
import { batch, createSignal, type Accessor, type Setter } from 'solid-js';
import {
  addCalendarWeek, addYear, createStructure, DAY_TEMPLATE, dayOf, fillDay, findDayTemplate, findInbox, findPeriod, hasStructure, matchesTemplateTrees, packCalendar, calendarPackingPlan, openPeriods, periodAt, periodName, hasYear, sameDate, yearTags, type DayDate, type Period,
} from '../model/calendar';
import { appendTrees, deleteMany, deleteNode, mergeUp, moveManyInto, placeTrees, relink, setCollapsed, setNote, setOutlineDepth, setText, sinkDone, toggleDone, toggleTask, type Ctx, makeMirror } from '../model/commands';
import { invert, TRASH, type Doc } from '../model/doc';
import { deletionPlan } from '../model/commands';
import { parseAutoReplaceRules, serializeAutoReplaceRules, type AutoReplaceRule } from '../model/autoreplace';
import { clock } from '../model/clock';
import { highlightAt, plainText, setHighlightColor, toggleFormat, toggleHighlight, wrapSelection, type HighlightColor, type WrapMarker } from '../model/format';
import { History, focusAfter, type HistoryEntry } from '../model/history';
import { linkEnd, resolveLink, titleOf } from '../model/links';
import { VisibleRows, contextOf, keepSet, nodeOf, type RowKey } from '../model/rows';
import { TextIndex, findMatches, isEmptyQuery, parseQuery, type Query } from '../model/search';
import { TagIndex, searchable, tagText } from '../model/tags';
import { timeOfDay } from '../model/time';
import { insertTemplate, templateTree } from '../model/templates';
import { deletedEntries, purgeTrash, restoreDeleted, type Deleted } from '../model/trash';
import type { Focus, NodeId, Op } from '../model/types';
import type { Persistence } from '../persist/idb';
import { deserialize } from '../persist/serialize';
import type { NotebookStorage } from '../persist/notebook';
import type { SyncStatus } from '../sync/engine';
import { plural } from '../util/plural';
import type { Opened, SyncHandle } from '../sync/setup';
import { selectionIn } from './caret';
import { NodeSignals } from './node-signals';
import { narrow } from './screen';

/** A task checked off stays struck through where it is this long, then goes last among its siblings, ms. */
export const SINK_DELAY = 3000;
/** How long «Удалено · Отменить» stays after more than one bullet went, ms. */
export const DELETE_TOAST_MS = 8000;

interface Sinking {
  ops: Op[];
  ids: NodeId[];
  at: Map<NodeId, { parent: NodeId | null; order: string }>;
  moved: Op[];
}

const TRASH_OPEN = 'listik-trash-open';
const HIDE_COMPLETED = 'listik-hide-completed';
/** Places gone to lately, kept at most (the omnibox shows fewer). */
const RECENT_MAX = 20;

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the setting lasts for this page.
  }
}

/**
 * Where the caret goes: a text offset, or a horizontal position on the row's
 * first/last line (↑/↓). `id` is a row's key (model/rows.ts: a bullet under
 * a mirror shows in a row of its own).
 */
export type FocusRequest = Focus | { id: NodeId; x: number; line: 'first' | 'last'; note?: true };

/** What of the zoom title is being edited (ZoomHeader.tsx) and where the caret goes; null when neither. */
export type TitleEdit = { note: boolean; caret: number } | null;

/** What the places line (GoTo.tsx) is open for: going to a place, or moving rows into one. */
/** The places line: going to a place, or putting rows into one (`mirror`: a copy of each, «Зеркало в…»). */
export type PlaceLine = { kind: 'go' } | { kind: 'move'; keys: RowKey[]; label: string; mirror?: boolean };

/** Several rows selected: from `anchor` (where it started) to `head` (the moving end). */
export interface Selection {
  anchor: RowKey;
  head: RowKey;
  /** Keep the visible interval bounded by its endpoints. */
  exact?: boolean;
  /** Started via touch interaction (shows the touch SelectionBar in minimal mode). */
  touch?: boolean;
}

/** The active search: what was asked and what it found when applied. */
export interface SearchFilter {
  query: Query;
  matches: ReadonlySet<NodeId>;
  count: number;
}

/** Glue between the model and the view: the doc, its derived state and the reactive handles the UI reads. */
export class Outliner {
  readonly doc: Doc;
  readonly rows: VisibleRows;
  readonly tags: TagIndex;
  readonly text: TextIndex;
  readonly ctx: Ctx;
  readonly history: History;
  readonly nodes: NodeSignals;
  /** Changes whenever the visible rows change. */
  readonly rowsVersion: Accessor<number>;
  /** Changes on every document commit or rollback (text edits included). */
  readonly docVersion: Accessor<number>;
  private setDocVersion: Setter<number>;
  /** The row being edited; null when nothing is. A new object on every request, even for the same row. */
  readonly focus: Accessor<FocusRequest | null>;
  /** The text in the search box. */
  readonly query: Accessor<string>;
  /** The applied search; null shows the whole outline. */
  readonly filter: Accessor<SearchFilter | null>;
  /** The zoomed-in bullet, whose children are the top level; null for the whole outline. */
  readonly zoom: Accessor<NodeId | null>;
  /** Bumped by `goHome`: the view scrolls back to the top. */
  readonly homeRequests: Accessor<number>;
  /** A short message at the bottom of the screen. */
  readonly toast: Accessor<string | null>;
  /** A button in the toast ("Отменить"), while it shows. */
  readonly toastAction: Accessor<{ label: string; run: () => void } | null>;
  private setToastAction: Setter<{ label: string; run: () => void } | null>;
  /** A word of the toast's own that leads somewhere (the "Inbox" of "Записано в Inbox"), after its text. */
  readonly toastLink: Accessor<{ label: string; run: () => void } | null>;
  private setToastLink: Setter<{ label: string; run: () => void } | null>;
  /** The quick capture line (QuickCapture.tsx) is open: a thought to the Inbox from anywhere. */
  readonly captureOpen: Accessor<boolean>;
  private setCaptureOpen: Setter<boolean>;
  /** What was typed in the capture line and closed unsaved (Esc): it is there again next time. */
  captureDraft = '';
  /** Where the caret was in the outline when the capture line opened: it goes back there. */
  private captureBack: FocusRequest | null = null;
  readonly selection: Accessor<Selection | null>;
  /** The trash panel (Trash.tsx) is open beside the outline. */
  readonly trashOpen: Accessor<boolean>;
  private setTrashOpen: Setter<boolean>;
  /** Global Hide Completed toggle. */
  readonly hideCompleted: Accessor<boolean>;
  private setHideCompletedSignal: Setter<boolean>;
  private hideCompletedApplied = false;
  /** Back/forward navigation history across zoomed branches. */
  private navBack: { zoom: NodeId | null; focus: { id: RowKey; caret: number } | null }[] = [];
  private navForward: { zoom: NodeId | null; focus: { id: RowKey; caret: number } | null }[] = [];
  private navNavigating = false;
  private readonly navVersion: Accessor<number>;
  private setNavVersion: Setter<number>;
  private lastCaretByZoom = new Map<NodeId | null, { id: RowKey; caret: number }>();
  /** Sparse, synchronized node bookmarks. */
  private readonly favorites: Favorites;
  private readonly favoriteVersion: Accessor<number>;
  private readonly setFavoriteVersion: Setter<number>;
  /** Places zoomed into lately, newest first, calendar periods aside. */
  readonly recentPlaces: Accessor<NodeId[]>;
  private setRecentPlaces: Setter<NodeId[]>;
  /** Where bullets were moved to lately, newest first. */
  readonly recentTargets: Accessor<NodeId[]>;
  private setRecentTargets: Setter<NodeId[]>;
  private recentName: string | null = null;
  /** Rows being dragged (with their subtrees), shown dimmed. */
  readonly dragged: Accessor<ReadonlySet<RowKey>>;
  readonly setDragged: Setter<ReadonlySet<RowKey>>;
  /** The stored document's persistence; null for in-memory documents. */
  persistence: Persistence | null = null;
  /** The document's database, sync settings and keys; null for in-memory documents. */
  opened: Opened | null = null;
  /** The live sync session, once sync is set up in the writing tab. Not reactive: read `syncing()` first. */
  syncHandle: SyncHandle | null = null;
  /** What the sync engine reports; `stopped` when there is none. */
  readonly syncStatus: Accessor<SyncStatus>;
  private setSyncStatus: Setter<SyncStatus>;
  private unwatchSync: (() => void) | null = null;
  private synced = false;
  private afterSync: (() => void)[] = [];
  private erased = new Map<NodeId, string>();
  private retitled: { id: NodeId; before: string } | null = null;
  docName = '';
  readonlyNotebooks?: NotebookStorage;
  /** Bumped to open the sync dialog. */
  readonly syncRequests: Accessor<number>;
  private setSyncRequests: Setter<number>;
  /** Another tab holds the document: nothing here may change it. */
  readonly readOnly: boolean;
  /** `?empty`: a new document stays a lone empty bullet, without the structure (tests start from it). */
  bare = false;
  private setRowsVersion: Setter<number>;
  private setFocusSignal: Setter<FocusRequest | null>;
  private setQuerySignal: Setter<string>;
  private setFilterSignal: Setter<SearchFilter | null>;
  private openMatchedChildren = false;
  private setZoomSignal: Setter<NodeId | null>;
  private setHomeRequests: Setter<number>;
  private setToast: Setter<string | null>;
  private setSelectionSignal: Setter<Selection | null>;
  private selectionCache: { selection: Selection; version: number; set: Set<RowKey>; roots: RowKey[]; first: RowKey | null; last: RowKey | null; minDepth: number } | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCheck = new Map<NodeId, Sinking>();
  private pendingSearch: number | null = null;
  private stopDocument: (() => void) | null = null;

  constructor(doc: Doc, options: { readOnly?: boolean } = {}) {
    this.doc = doc;
    this.history = new History();
    this.nodes = new NodeSignals();
    this.readOnly = options.readOnly ?? false;
    this.rows = new VisibleRows(doc);
    this.tags = new TagIndex(doc);
    this.text = new TextIndex(doc);
    this.ctx = { doc, rows: this.rows };
    [this.rowsVersion, this.setRowsVersion] = createSignal(this.rows.version);
    [this.focus, this.setFocusSignal] = createSignal<FocusRequest | null>(null, { equals: false });
    [this.query, this.setQuerySignal] = createSignal('');
    [this.filter, this.setFilterSignal] = createSignal<SearchFilter | null>(null);
    [this.zoom, this.setZoomSignal] = createSignal<NodeId | null>(null);
    [this.homeRequests, this.setHomeRequests] = createSignal(0);
    [this.syncRequests, this.setSyncRequests] = createSignal(0);
    [this.syncStatus, this.setSyncStatus] = createSignal<SyncStatus>({ phase: 'stopped', pending: 0, head: 0 });
    [this.toast, this.setToast] = createSignal<string | null>(null);
    [this.toastAction, this.setToastAction] = createSignal<{ label: string; run: () => void } | null>(null);
    [this.toastLink, this.setToastLink] = createSignal<{ label: string; run: () => void } | null>(null);
    [this.captureOpen, this.setCaptureOpen] = createSignal(false);
    [this.selection, this.setSelectionSignal] = createSignal<Selection | null>(null);
    [this.dragged, this.setDragged] = createSignal<ReadonlySet<RowKey>>(new Set());
    this.favorites = new Favorites(doc);
    [this.favoriteVersion, this.setFavoriteVersion] = createSignal(this.favorites.version);
    [this.recentPlaces, this.setRecentPlaces] = createSignal<NodeId[]>([]);
    [this.recentTargets, this.setRecentTargets] = createSignal<NodeId[]>([]);
    [this.trashOpen, this.setTrashOpen] = createSignal(readSetting(TRASH_OPEN) === '1' && !narrow());
    [this.hideCompleted, this.setHideCompletedSignal] = createSignal(readSetting(HIDE_COMPLETED) === '1');
    [this.docVersion, this.setDocVersion] = createSignal(0);
    [this.navVersion, this.setNavVersion] = createSignal(0);
    writeSetting('listik-hide-done', null);
    doc.subscribe(this.nodes);
    this.stopDocument = doc.subscribe({
      op: () => {},
      rollback: () => {
        this.setFavoriteVersion(this.favorites.version);
        this.setDocVersion((v) => v + 1);
      },
      commit: () => {
        this.setDocVersion((v) => v + 1);
        if (this.favorites.version !== this.favoriteVersion()) this.setFavoriteVersion(this.favorites.version);
        const z = this.zoom();
        if (z && (!doc.has(z) || !doc.inOutline(z))) this.zoomTo(null);
        this.syncRows();
        const cur = this.focus();
        if (cur && this.rows.indexOf(cur.id) < 0) this.setFocus(null);
      },
    });
    this.text.warmUpInIdle();
  }

  disposeView(): void {
    this.stopDocument?.();
    this.rows.dispose();
    clearTimeout(this.pendingSearch ?? undefined);
    clearTimeout(this.toastTimer ?? undefined);
  }

  private transact(fn: () => void): Op[] {
    return this.doc.transact(fn);
  }

  /** Moves the caret; editing a row ends a selection. */
  setFocus(f: FocusRequest | null): void {
    const cur = this.caretNow();
    if (cur && 'caret' in cur && !cur.note) this.lastCaretByZoom.set(this.zoom(), { id: cur.id, caret: cur.caret });
    if (f && 'caret' in f && !f.note) this.lastCaretByZoom.set(this.zoom(), { id: f.id, caret: f.caret });
    if (this.retitled && (!f || !this.doc.has(nodeOf(f.id)) || this.contentOf(f.id).id !== this.retitled.id)) this.settleTitle();
    batch(() => {
      const previous = this.focus();
      if (previous && previous.id !== f?.id && this.rows.retainedEditor(previous.id)) {
        this.rows.releaseEditor();
        this.syncRows();
      }
      if (f && this.selection()) this.setSelectionSignal(null);
      this.setFocusSignal(f);
    });
  }

  /** Selects rows from `anchor` to `head` (null clears); leaves editing. */
  select(selection: Selection | null): void {
    if (selection) this.settleTitle();
    batch(() => {
      this.setSelectionSignal(selection);
      if (selection) this.setFocusSignal(null);
    });
  }

  /** Shift+↑/↓ in a selection: moves its head one row. */
  extendSelection(step: -1 | 1): void {
    const s = this.selection();
    if (!s) return;
    const i = this.rows.indexOf(s.head) + step;
    if (i >= 0 && i < this.rows.length) this.select({ ...s, head: this.rows.ids[i] });
  }

  /** The selected rows from anchor to head. Reactive. */
  selectedSet(): ReadonlySet<RowKey> {
    return this.selectionInfo().set;
  }

  /** Selected rows not inside another selected one, in order: what block commands act on. */
  selectionRoots(): RowKey[] {
    return this.selectionInfo().roots;
  }

  /** First and last visible selected rows and their shallowest nesting depth. Reactive. */
  selectionBounds(): { first: RowKey | null; last: RowKey | null; minDepth: number } {
    const { first, last, minDepth } = this.selectionInfo();
    return { first, last, minDepth };
  }

  /** Does the row show one of two or more copies of a bullet (model/mirrors.ts)? Backspace at its start takes out that copy alone. */
  isCopy(key: RowKey): boolean {
    const id = nodeOf(key);
    return !!this.doc.nodes.get(id)?.mirrorOf || this.doc.isCopy(id);
  }

  /** What the row shows: its bullet, or a mirror's original (model/mirrors.ts). */
  contentOf(key: RowKey) {
    return this.doc.content(nodeOf(key));
  }

  private selectionInfo(): { set: Set<RowKey>; roots: RowKey[]; first: RowKey | null; last: RowKey | null; minDepth: number } {
    const selection = this.selection();
    const version = this.rowsVersion();
    if (!selection) return { set: new Set(), roots: [], first: null, last: null, minDepth: 0 };
    const cache = this.selectionCache;
    if (cache && cache.selection === selection && cache.version === version) return cache;
    const a = this.rows.indexOf(selection.anchor);
    const h = this.rows.indexOf(selection.head);
    const set = new Set<RowKey>();
    const roots: RowKey[] = [];
    let first: RowKey | null = null;
    let last: RowKey | null = null;
    let minDepth = Infinity;
    if (a >= 0 && h >= 0) {
      const start = Math.min(a, h);
      let end = Math.max(a, h) + 1;
      // A root is a row outside the subtrees of the roots before it.
      let rootEnd = start;
      for (let i = start; i < end; i++) {
        const sub = this.rows.subtreeEnd(i);
        if (!selection.exact) end = Math.max(end, sub);
        const key = this.rows.ids[i];
        set.add(key);
        if (first === null) first = key;
        last = key;
        const depth = this.rows.depths[i];
        if (depth < minDepth) minDepth = depth;
        if (i >= rootEnd) {
          roots.push(key);
          rootEnd = sub;
        }
      }
    }
    this.selectionCache = { selection, version, set, roots, first, last, minDepth: set.size ? minDepth : 0 };
    return this.selectionCache;
  }

  /**
   * Sets the search text. The search itself runs once per frame however fast
   * the typing (or right away with `now`), and its cost depends on the
   * number of bullets scanned, never on rendering them all.
   */
  setQuery(text: string, now = false, openMatches?: boolean): void {
    if (openMatches !== undefined) this.openMatchedChildren = openMatches;
    this.setQuerySignal(text);
    if (this.pendingSearch !== null) cancelAnimationFrame(this.pendingSearch);
    this.pendingSearch = null;
    if (now) this.applyQuery();
    else this.pendingSearch = requestAnimationFrame(() => {
      this.pendingSearch = null;
      this.applyQuery();
    });
  }

  favoriteNodes(): NodeId[] {
    this.favoriteVersion();
    return this.favorites.list();
  }

  toggleFavorite(id: NodeId): void {
    if (this.readOnly) return;
    this.run(({ doc }) => toggleFavorite(doc, id));
  }

  /** Clicking a tag toggles filtering the current branch by it (showing matched nodes and their children). */
  toggleTagFilter(tag: string): void {
    const token = tagText(tag);
    if (this.query().trim().toLowerCase() === token.toLowerCase()) this.setQuery('', true, true);
    else this.setQuery(token, true, true);
  }

  /** Minimal UI: enable or disable applying the global hideCompleted preference to VisibleRows. */
  applyHideCompleted(enabled: boolean): void {
    this.hideCompletedApplied = enabled;
    this.rows.setHideDone(enabled && this.hideCompleted());
    this.syncRows();
  }

  /** Global Hide Completed toggle (minimal UI). Search and filters always show completed items. */
  setHideCompleted(hide: boolean): void {
    this.setHideCompletedSignal(hide);
    writeSetting(HIDE_COMPLETED, hide ? '1' : null);
    if (!this.hideCompletedApplied) return;
    batch(() => {
      this.rows.setHideDone(hide);
      this.syncRows();
      const cur = this.focus();
      if (cur && this.rows.indexOf(cur.id) < 0) this.setFocus(null);
    });
  }

  toggleHideCompleted(): void {
    this.setHideCompleted(!this.hideCompleted());
  }

  /** Completed tasks currently hidden in the open branch (0 when off or while a filter is active). */
  hiddenDoneCount(): number {
    this.rowsVersion();
    this.hideCompleted();
    return this.rows.hiddenDoneCount();
  }

  /** Minimal UI: physically move rows into `target` (one undo step, toast with Undo and link to destination). */
  moveRowsTo(keys: RowKey[], target: NodeId): void {
    if (this.readOnly || !keys.length || !this.doc.has(target) || !this.doc.inOutline(target)) return;
    const valid = keys.filter((k) => this.rows.indexOf(k) >= 0);
    if (!valid.length) return;
    const at = valid.map((k) => this.rows.indexOf(k));
    const after = Math.max(...at) + 1;
    const before = Math.min(...at) - 1;
    const stay = this.rows.ids[after] ?? this.rows.ids[before] ?? null;
    if (this.selection()) this.select(null);
    let count = 0;
    const ops = this.run((ctx) => {
      count = moveManyInto(ctx, valid, target);
      return stay && this.rows.indexOf(stay) >= 0 ? { id: stay, caret: 0 } : undefined;
    });
    if (!count) return;
    const label = plainText(this.doc.content(target).text, true).trim() || 'Без названия';
    this.notify(
      count > 1 ? `Перенесено ${count} ${plural(count, 'пункт', 'пункта', 'пунктов')} в` : 'Перенесено в',
      { label: 'Отменить', run: () => this.takeBack(ops, 'Перенос отменён') },
      { label, run: () => { this.hideToast(); this.zoomTo(target); } },
    );
  }

  /** Minimal UI: jump directly to any node (branches zoom in; leaves open their parent and focus the row). */
  jumpToNode(id: NodeId): void {
    if (!this.doc.has(id) || id === this.doc.root || !this.doc.inOutline(id)) return;
    const hasChildren = (this.doc.host(id)?.children.length ?? 0) > 0;
    batch(() => {
      this.setQuery('', true, true);
      if (hasChildren) {
        this.zoomTo(id, false);
        this.setFocus(null);
      } else {
        const parent = this.doc.get(id).parent;
        this.zoomTo(parent === this.doc.root ? null : parent, false);
        this.setFocus({ id, caret: 0 });
      }
    });
  }

  /**
   * A click on a `[[link]]`: zoom into the bullet it names, where it really
   * is in the outline (model/links.ts). A search is cleared, so all of it
   * shows. `from`, the row clicked in, is remembered: its place leads the
   * backlinks there (Backlinks.tsx), the way back. A link to nothing yet
   * can make its bullet in Inbox when the caller supports that action.
   */
  followLink(title: string, _from?: RowKey, createTarget = true): boolean {
    this.settleTitle();
    let id = resolveLink(this.doc, this.text, title);
    const inbox = !id && createTarget ? findInbox(this.doc) : null;
    if (!id && inbox !== null && !this.readOnly) {
      this.run((ctx) => void appendTrees(ctx, inbox, [{ text: title.trim(), children: [] }]), this.keepFocus());
      id = resolveLink(this.doc, this.text, title);
    }
    if (!id) {
      if (createTarget) this.notify(`Нет пункта «${title.trim()}»`);
      return false;
    }
    batch(() => {
      this.setQuery('', true);
      this.setFocus(null);
      this.zoomTo(id);
    });
    return true;
  }

  /**
   * A backlink taken: to the place where the link stands (its bullet's
   * parent, zoomed into, or the whole outline), the caret on that bullet
   * right after the link.
   */
  goToBacklink(id: NodeId, target: NodeId): void {
    if (!this.doc.has(id)) return;
    const n = this.doc.get(id);
    const end = linkEnd(n.text, this.doc.get(target).text);
    batch(() => {
      this.zoomTo(n.parent === this.doc.root ? null : n.parent);
      const key = this.rows.locate(id);
      if (key) this.setFocus({ id: key, caret: end < 0 ? 0 : end });
    });
  }

  private currentNavSpot(): { zoom: NodeId | null; focus: { id: RowKey; caret: number } | null } {
    const z = this.zoom();
    const cur = this.caretNow();
    const focus = cur && 'caret' in cur ? { id: cur.id, caret: cur.caret } : (this.lastCaretByZoom.get(z) ?? null);
    return { zoom: z, focus };
  }

  private hasValidNavSpot(list: { zoom: NodeId | null; focus: { id: RowKey; caret: number } | null }[]): boolean {
    const cur = this.zoom();
    for (let i = list.length - 1; i >= 0; i--) {
      const spot = list[i];
      if (spot.zoom !== null && (!this.doc.has(spot.zoom) || !this.doc.inOutline(spot.zoom))) continue;
      if (spot.zoom !== cur) return true;
    }
    return false;
  }

  canNavBack(): boolean {
    this.navVersion();
    this.docVersion();
    return this.hasValidNavSpot(this.navBack);
  }

  canNavForward(): boolean {
    this.navVersion();
    this.docVersion();
    return this.hasValidNavSpot(this.navForward);
  }

  /** Step backward in branch navigation history (Alt+[ / Cmd+[). */
  navGoBack(): boolean {
    return this.stepNavHistory(this.navBack, this.navForward);
  }

  /** Step forward in branch navigation history (Alt+] / Cmd+]). */
  navGoForward(): boolean {
    return this.stepNavHistory(this.navForward, this.navBack);
  }

  private stepNavHistory(
    from: { zoom: NodeId | null; focus: { id: RowKey; caret: number } | null }[],
    to: { zoom: NodeId | null; focus: { id: RowKey; caret: number } | null }[],
  ): boolean {
    let changed = false;
    while (from.length) {
      const spot = from.pop()!;
      changed = true;
      if (spot.zoom !== null && (!this.doc.has(spot.zoom) || !this.doc.inOutline(spot.zoom))) continue;
      if (spot.zoom === this.zoom()) continue;
      to.push(this.currentNavSpot());
      if (to.length > 50) to.shift();
      this.setNavVersion((v) => v + 1);
      this.navNavigating = true;
      try {
        batch(() => {
          this.zoomTo(spot.zoom, false);
          if (spot.focus && this.rows.indexOf(spot.focus.id) >= 0) {
            const len = this.contentOf(spot.focus.id).text.length;
            this.setFocus({ id: spot.focus.id, caret: Math.min(spot.focus.caret, len) });
          } else {
            this.setFocus(null);
          }
        });
      } finally {
        this.navNavigating = false;
      }
      return true;
    }
    if (changed) this.setNavVersion((v) => v + 1);
    return false;
  }

  beforeZoom?: () => void;

  /**
   * Zoom into a bullet: it becomes the title, its children the top level.
   * A search in progress is cleared: you went to a place found, so it shows
   * whole (a search started inside a zoom covers only that bullet). With
   * `keepSearch` (a crumb: up the path), the search stays and runs again
   * over the new place, so its results show level after level. Navigation
   * preserves all fold states, including those under mirrors.
   */
  zoomTo(key: RowKey | null, keepSearch = false): void {
    this.beforeZoom?.();
    this.settleTitle();
    let id = key && nodeOf(key);
    // A mirror has no inside of its own: zooming into it leads to the original (model/mirrors.ts).
    if (id && this.doc.has(id)) id = this.doc.origin(id);
    const target = id && id !== this.doc.root && this.doc.has(id) ? id : null;
    if (target === this.zoom()) return;
    if (!this.navNavigating) {
      this.navBack.push(this.currentNavSpot());
      if (this.navBack.length > 50) this.navBack.shift();
      this.navForward = [];
      this.setNavVersion((v) => v + 1);
    }
    batch(() => {
      // The new top first: under the filter that rebuild lists only the paths, and the clear then lists the place.
      this.rows.setTop(target ?? this.doc.root);
      this.setZoomSignal(target);
      if (this.selection()?.exact) this.select(null);
      if (this.query() || this.filter()) this.setQuery(keepSearch ? this.query() : '', true);
      this.syncRows();
      const cur = this.focus();
      if (cur && this.rows.indexOf(cur.id) < 0) this.setFocus(null);
    });
    if (target) {
      this.enterDay(target);
      this.visited(target);
    }
  }

  /** A place zoomed into goes first among the recent ones; calendar periods are reached by «Сегодня», `#secret` ones through the outline only. */
  private visited(id: NodeId): void {
    if (periodAt(this.doc, id) || !searchable(this.doc, id)) return;
    this.remember(id, this.recentPlaces, this.setRecentPlaces, 'listik-recent');
  }

  /** `id` first in a list of recent ones, kept on this device under `prefix:<document>`. */
  private remember(id: NodeId, list: Accessor<NodeId[]>, set: Setter<NodeId[]>, prefix: string): void {
    const next = [id, ...list().filter((r) => r !== id)].slice(0, RECENT_MAX);
    set(next);
    if (this.recentName !== null) writeSetting(`${prefix}:${this.recentName}`, JSON.stringify(next));
  }

  /** The recent places and move targets last on this device for the document `name`, as the folds do. */
  /**
   * Once per document on this device: the calendar's years, months and weeks
   * made open by earlier versions get folded, as new ones are made
   * (model/calendar.ts `openPeriods`). Folding stays on the device, so each
   * device does it once; no undo step.
   */
  foldCalendar(name: string): void {
    const key = `listik-calendar-folded:${name}`;
    if (this.readOnly || readSetting(key)) return;
    const open = openPeriods(this.doc);
    if (open.length) this.scaffold((ctx) => {
      for (const id of open) setCollapsed(ctx, id, true);
    });
    writeSetting(key, '1');
  }

  /**
   * Year tags written by earlier versions become what the app writes now
   * (model/calendar.ts `yearTags`): a year `@y2026` is renamed `@y26`, a day
   * without its year gets it, so `@y26` filters them like every period made
   * since. With sync, once the server has been heard from, so a bullet
   * another device already fixed is not fixed twice; the same change made
   * on two devices at once merges into one. No undo step.
   */
  tagYears(): void {
    const run = () => {
      const fixes = yearTags(this.doc);
      if (fixes.length) this.scaffold((ctx) => {
        for (const { id, text } of fixes) setText(ctx, id, text);
      });
    };
    if (this.readOnly) return;
    if (this.syncing() && !this.synced) this.afterSync.push(run);
    else run();
  }

  keepRecent(name: string): void {
    this.recentName = name;
    const read = (prefix: string, set: Setter<NodeId[]>) => {
      try {
        const list: unknown = JSON.parse(readSetting(`${prefix}:${name}`) ?? '[]');
        if (Array.isArray(list)) set(list.filter((id): id is string => typeof id === 'string').slice(0, RECENT_MAX));
      } catch {
        // Unreadable: none yet.
      }
    };
    read('listik-recent', this.setRecentPlaces);
    read('listik-recent-targets', this.setRecentTargets);
  }

  /**
   * Where the caret is in the outline, read off the page: the focus request
   * is where editing began, and typing has moved on since. A line over the
   * outline (quick capture, places) puts it back there as it closes.
   */
  caretNow(): FocusRequest | null {
    const el = document.activeElement as HTMLElement | null;
    const f = this.focus();
    const offset = f && el?.isContentEditable && el.closest('.row') ? selectionIn(el)?.[0] : undefined;
    return f && offset !== undefined ? (el!.classList.contains('note') ? { id: f.id, caret: offset, note: true } : { id: f.id, caret: offset }) : f;
  }

  /** A toast's "Отменить": the ops undone, unless the document has changed under them; one undo step itself. */
  private takeBack(ops: Op[], message: string): void {
    try {
      const back = this.transact(() => [...ops].reverse().forEach((op) => this.doc.apply(invert(op))));
      this.history.record({ ops: back, before: null, after: null });
    } catch {
      // Changed since: what is there now stays.
    }
    this.notify(message);
  }

  /**
   * A day of the calendar entered for the first time gets the day template
   * (no undo step: `scaffold`). With sync, only once the server has been
   * heard from, and only if the day is still where the user is.
   */
  private enterDay(id: NodeId): void {
    if (this.readOnly || this.doc.get(id).children.length || periodAt(this.doc, id)?.kind !== 'day') return;
    const fill = () => {
      if (this.zoom() !== id || !this.doc.has(id)) return;
      this.scaffold((ctx) => fillDay(ctx, id, this.tags));
    };
    if (this.syncing() && !this.synced) this.afterSync.push(fill);
    else fill();
  }

  /**
   * The calendar the app builds by itself as you go (a year stepped into, a
   * day's template, the structure a first sync finds missing): applied and
   * saved, but no undo step. As one, Ctrl+Z after "Сегодня" or ‹ › took the
   * new year away, and the view with it, instead of the last edit. Unwanted,
   * it goes like any bullets. The caret stays where it is.
   */
  private scaffold(cmd: (ctx: Ctx) => void): void {
    if (this.readOnly) return;
    batch(() => {
      this.transact(() => cmd(this.ctx));
    });
  }

  /** The caret where it is, for a command that should not move it. */
  private keepFocus(): Focus | undefined {
    const f = this.focus();
    return f && 'caret' in f ? f : undefined;
  }

  /**
   * Makes sure the calendar has the period's year (model/calendar.ts
   * `addYear`, no undo step: `scaffold`), and finds the period. With sync, a missing
   * year waits for the server: null then.
   */
  private periodBullet(p: Period): NodeId | null {
    const found = findPeriod(this.doc, this.tags, p);
    if (found !== null || this.readOnly || hasYear(this.doc, this.tags, p.y)) return found;
    if (this.syncing() && !this.synced) return null;
    this.scaffold((ctx) => void addYear(ctx, this.tags, p.y));
    return findPeriod(this.doc, this.tags, p);
  }

  /**
   * «Сегодня» in the header, and the start: into today's day in the calendar
   * (model/calendar.ts), its year made first if this is the first time in
   * it. The caret stays out. `quiet` (the start) says nothing when there is
   * no structure or no such day.
   */
  goToday(quiet = false): void {
    const now = new Date();
    const today = dayOf(now);
    if (!this.ensureCalendarStructure(today.y)) return;
    const day = this.periodBullet(today);
    if (!day) {
      if (this.syncing() && !this.synced) {
        const zoom = this.zoom();
        this.afterSync.push(() => this.zoom() === zoom && !this.focus() && this.goToday(true));
        return;
      }
      return quiet ? undefined : this.notify(`В календаре нет дня ${periodName(today)}`);
    }
    batch(() => {
      this.setQuery('', true);
      this.setFocus(null);
      this.zoomTo(day);
    });
  }

  /**
   * The Inbox button: into the structure's Inbox, made last at the top level
   * if there is none (not an undo step, as the calendar the app builds). The
   * caret stays out, as after "Сегодня".
   */
  goInbox(): void {
    let inbox = findInbox(this.doc);
    if (inbox === null) {
      if (this.readOnly) return this.notify('Inbox ещё нет');
      this.scaffold((ctx) => void appendTrees(ctx, this.doc.root, [{ text: 'Inbox', children: [] }]));
      inbox = findInbox(this.doc);
      if (inbox === null) return;
    }
    const id = inbox;
    batch(() => {
      this.setQuery('', true);
      this.setFocus(null);
      this.zoomTo(id);
    });
  }

  /** Where the header's places lead, if the view is there: today's day or the Inbox. Reactive. */
  placeNow(): 'today' | 'inbox' | null {
    this.rowsVersion();
    const z = this.zoom();
    if (z === null || !this.doc.has(z)) return null;
    if (z === findInbox(this.doc)) return 'inbox';
    const p = periodAt(this.doc, z);
    const t = dayOf(new Date());
    return p?.kind === 'day' && t.kind === 'day' && p.y === t.y && p.m === t.m && p.d === t.d ? 'today' : null;
  }

  /** How many bullets wait in the Inbox (its first level); null without one. Reactive. */
  inboxCount(): number | null {
    this.rowsVersion();
    const inbox = findInbox(this.doc);
    return inbox === null ? null : this.doc.get(inbox).children.length;
  }

  /** Today, on the device's clock. */
  todayDate(): DayDate {
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
  }

  /**
   * The day for a step: found in the calendar, its year made first, its
   * template put in if it is new (model/calendar.ts; neither is an undo step:
   * `scaffold`). Null, with a word to the user, when there is none to be had.
   */
  private dayFor(date: DayDate): NodeId | null {
    if (!this.structure()) {
      this.notify('Структуры ещё нет: меню «⋯» → «Создать структуру»');
      return null;
    }
    const p: Period = { kind: 'day', ...date };
    const waiting = this.syncing() && !this.synced;
    const day = this.periodBullet(p);
    if (day === null || (waiting && !this.doc.get(day).children.length)) {
      this.notify(waiting ? 'День ещё не пришёл с сервера: попробуйте через минуту' : `В календаре нет дня ${periodName(p)}`);
      return null;
    }
    if (!this.doc.get(day).children.length) this.scaffold((ctx) => fillDay(ctx, day, this.tags));
    return day;
  }

  /** The calendar period currently zoomed into (day, week, month, quarter, year); null elsewhere. Reactive. */
  zoomPeriod(): Period | null {
    this.rowsVersion();
    const z = this.zoom();
    return z && this.doc.has(z) ? periodAt(this.doc, z) : null;
  }

  /** The day of the calendar the zoom is in (the day itself, not a week or a month); null elsewhere. Reactive. */
  zoomDay(): DayDate | null {
    const p = this.zoomPeriod();
    return p?.kind === 'day' ? { y: p.y, m: p.m, d: p.d } : null;
  }

  /** Whether a calendar day already holds user-written entries beyond the empty day template. */
  dayHasEntries(date: DayDate): boolean {
    const id = findPeriod(this.doc, this.tags, { kind: 'day', ...date });
    if (id === null || !this.doc.has(id)) return false;
    const host = this.doc.host(id);
    if (!host || !host.children.length) return false;
    const defaultTrees = DAY_TEMPLATE.map((text) => ({ text, children: [] }));
    if (matchesTemplateTrees(this.doc, host.children, defaultTrees)) return false;
    const tpl = findDayTemplate(this.doc, this.tags);
    if (tpl && matchesTemplateTrees(this.doc, host.children, templateTree(this.doc, tpl).children)) return false;
    for (const childId of host.children) {
      const child = this.doc.nodes.get(childId);
      if (!child || child.mirrorOf) continue;
      if (child.todo || child.note.trim() || child.children.length > 0) return true;
      const text = child.text.trim();
      if (text && text !== '#daynote' && !/^\d{2}:\d{2}$/.test(text)) return true;
    }
    return false;
  }

  /** Ensures a calendar structure exists before navigating from the sidebar calendar. */
  ensureCalendarStructure(year = new Date().getFullYear()): boolean {
    if (this.structure()) return true;
    if (this.readOnly) return false;
    const plan = calendarPackingPlan(this.doc);
    if (plan.error) return false;
    this.run((ctx) => void addYear(ctx, this.tags, year));
    return this.structure();
  }

  /** The view into the day of a date, as «Сегодня» leads into today. */
  goToDate(date: DayDate): void {
    if (sameDate(date, this.todayDate())) return this.goToday();
    const day = this.dayFor(date);
    if (day === null) return;
    batch(() => {
      this.setQuery('', true);
      this.setFocus(null);
      this.zoomTo(day);
    });
  }

  /** Locate or scaffold a week without changing the open branch or focus. */
  notebookWeek(p: Extract<Period, { kind: 'week' }>): NodeId | null {
    const week = this.periodBullet(p);
    if (week || this.readOnly || (this.syncing() && !this.synced)) return week;
    let created: NodeId | null = null;
    this.scaffold((ctx) => { created = addCalendarWeek(ctx, this.tags, p); });
    return created;
  }

  /** Month-owned ISO week, including weeks shared by two months. */
  goToCalendarWeek(y: number, m: number, w: number, savedWeek?: NodeId | null): void {
    if (!this.ensureCalendarStructure(y)) return;
    const p: Period = { kind: 'week', y, m, w };
    const id = savedWeek ?? this.periodBullet(p);
    if (id === null) return this.notify(this.syncing() && !this.synced
      ? 'Неделя ещё не пришла с сервера: попробуйте через минуту'
      : `В календаре нет недели ${periodName(p)}`);
    batch(() => {
      this.setQuery('', true);
      this.setFocus(null);
      this.zoomTo(id);
    });
  }

  /**
   * "Главная" on the home page (and the palette's «Главная»): back to the
   * top of the whole outline, out of the search. Folding the top level is
   * the path bar's own button now (`toggleLevel`): a crumb only leads
   * somewhere (UX audit, 29 October 2026).
   */
  goHome(): void {
    batch(() => {
      this.setQuery('', true);
      this.zoomTo(null);
      this.setFocus(null);
      this.setHomeRequests((n) => n + 1);
    });
  }

  /** The level button and its command share the same targets and next action. */
  levelState(): { kids: NodeId[]; open: NodeId[] } {
    this.rowsVersion();
    const parent = this.zoom() ?? this.doc.root;
    const kids = this.doc.get(parent).children.filter((c) => (this.rows.host(c)?.children.length ?? 0) > 0);
    return { kids, open: kids.filter((c) => !this.rows.folded(c) || (this.rows.onPath(c) && this.rows.unfolded(c))) };
  }

  /** Show either one or two levels inside the current branch. */
  toggleLevel(): void {
    const parent = this.zoom() ?? this.doc.root;
    const depth = this.levelState().open.length ? 1 : 2;
    batch(() => {
      this.run((ctx) => {
        this.rememberFolds(setOutlineDepth(ctx, parent, depth));
      });
      if (this.filter()) this.applyQuery();
    });
  }

  /** Is a calendar present (Calendar or legacy layout, model/calendar.ts)? Reactive. */
  structure(): boolean {
    this.rowsVersion();
    return hasStructure(this.doc, this.tags);
  }

  /** Auto-pack root years after initial sync, without adding a user undo step. */
  packCalendar(): void {
    if (this.readOnly) return;
    const run = () => {
      const plan = calendarPackingPlan(this.doc);
      if (plan.error) return this.notify(plan.error);
      if (plan.years.length) this.scaffold((ctx) => { packCalendar(ctx); });
    };
    if (this.syncing() && !this.synced) this.afterSync.push(run);
    else run();
  }

  /**
   * A new document's first start, or the first sync of one without the
   * structure (`bare` aside): the structure goes in, no undo step either way
   * (nobody asked for it: `scaffold`). At the start it takes the place of the
   * lone empty bullet.
   */
  firstStructure(start: boolean): void {
    if (this.readOnly || this.bare || this.structure()) return;
    if (!start) return this.scaffold((ctx) => void createStructure(ctx, new Date().getFullYear()));
    const [lone] = this.doc.get(this.doc.root).children;
    this.transact(() => {
      createStructure(this.ctx, new Date().getFullYear());
      if (lone && this.doc.get(lone).text === '' && !this.doc.get(lone).children.length) deleteNode(this.ctx, lone);
    });
  }

  /** Alt+→: zoom into a bullet and edit its first child. */
  zoomIn(id: RowKey): void {
    batch(() => {
      this.zoomTo(id);
      const first = this.rows.ids[0];
      if (first) this.setFocus({ id: first, caret: 0 });
    });
  }

  /** Alt+←: zoom out one level and edit the bullet we were in. */
  zoomOut(): void {
    const z = this.zoom();
    if (!z) return;
    batch(() => {
      this.zoomTo(this.doc.get(z).parent);
      this.setFocus({ id: z, caret: 0 });
    });
  }

  /** Nodes explicitly folded by the user; search must respect their saved state too. */
  private manualFolds = new Set<NodeId>();
  private manualFoldsSetting: string | null = null;

  private rememberFolds(keys: readonly RowKey[]): void {
    for (const key of keys) if (!contextOf(key)) this.manualFolds.add(nodeOf(key));
    if (this.manualFoldsSetting) writeSetting(this.manualFoldsSetting, JSON.stringify([...this.manualFolds].filter(id => this.doc.has(id))));
  }

  /**
   * How bullets fold under each mirror (model/rows.ts `folds`) lasts on this
   * device for the document `name`, as the theme does: read now, written
   * whenever it changes.
   */
  keepFolds(name: string): void {
    this.manualFoldsSetting = `listik-manual-folds:${name}`;
    try {
      const saved: unknown = JSON.parse(readSetting(this.manualFoldsSetting) ?? '[]');
      if (Array.isArray(saved)) this.manualFolds = new Set(saved.filter((id): id is string => typeof id === 'string' && this.doc.has(id)));
    } catch { /* Invalid preferences do not prevent opening the document. */ }
    const key = `listik-folds:${name}`;
    try {
      const entries: unknown = JSON.parse(readSetting(key) ?? '[]');
      if (Array.isArray(entries)) this.rows.loadFolds(entries.filter((e): e is [string, boolean] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'boolean'));
    } catch {
      // Unreadable: every mirror folds as its bullets do.
    }
    this.rows.onFolds = () => {
      const entries = this.rows.foldEntries();
      writeSetting(key, entries.length ? JSON.stringify(entries) : null);
    };
  }

  /** The menu: opens the trash panel beside the outline, or closes it; remembered per browser. */
  showTrash(open = !this.trashOpen()): void {
    this.setTrashOpen(open);
    writeSetting(TRASH_OPEN, open ? '1' : null);
  }

  /** What was deleted, newest first (model/trash.ts). Reactive. */
  deleted(): Deleted[] {
    this.rowsVersion();
    return deletedEntries(this.doc);
  }

  /** Permanently empties all entries currently in the trash (synced to other devices) and compacts local storage. */
  emptyTrash(): void {
    if (this.readOnly) return;
    let count = 0;
    this.scaffold(() => {
      count = purgeTrash(this.doc, Date.now() + 1);
    });
    if (count) {
      void this.persistence?.compact(true);
      this.notify('Корзина очищена, база сжата');
    }
  }

  /**
   * "Вернуть" in the trash panel: the block goes back where it was (one undo
   * step), and the caret to the end of its text, there among its neighbours.
   * If that place is not on the screen, the view goes to it first.
   */
  restoreDeleted(id: NodeId): void {
    if (this.readOnly) return;
    const landed: { home: boolean }[] = [];
    batch(() => {
      this.run((ctx) => {
        const r = restoreDeleted(ctx, id);
        if (r) landed.push(r);
      }, this.keepFocus());
      if (!landed.length) return;
      const caret = this.doc.content(id).text.length;
      let key = this.rows.locate(id);
      if (!key) {
        const parent = this.doc.get(id).parent!;
        this.zoomTo(parent === this.doc.root ? null : parent);
        key = this.rows.locate(id);
      }
      if (key) this.setFocus({ id: key, caret });
    });
    if (landed.length && !landed[0].home) this.notify('Прежнего места уже нет: пункт вернулся в конец списка');
  }

  /** Navigates to a node and puts the caret at the end of its text. */
  goToTask(task: NodeId): void {
    if (!this.doc.has(task)) return;
    const n = this.doc.get(task);
    batch(() => {
      this.zoomTo(n.parent === this.doc.root ? null : n.parent);
      const key = this.rows.locate(task);
      if (key) this.setFocus({ id: key, caret: this.doc.content(task).text.length });
    });
  }

  toggleTask(ids: RowKey[], keep?: Focus, sink = false): void {
    this.changeTasks((ctx) => toggleTask(ctx, ids), ids, keep, sink);
  }

  /** A swipe to the right (swipe.ts): `toggleTask`, the caret staying. */
  swipeCheck(key: RowKey, sink = false): void {
    this.toggleTask([key], this.keepFocus(), sink);
  }

  /** The checkbox or Ctrl+Enter: tasks checked, or unchecked if all are. */
  toggleDone(ids: RowKey[], keep?: Focus, sink = false): void {
    this.changeTasks((ctx) => toggleDone(ctx, ids), ids, keep, sink);
  }

  deleteRows(keys: RowKey[], elsewhere = false): void {
    const rows = keys.filter((k) => this.rows.indexOf(k) >= 0);
    if (this.readOnly || !rows.length) return;
    const sources = new Set<NodeId>();
    const families = new Map<NodeId, NodeId | null>();
    for (const k of new Set(rows.map((r) => nodeOf(r)))) {
      const plan = deletionPlan(this.doc, k);
      for (const source of plan.sources) sources.add(source);
      for (const id of plan.deleting) families.set(id, this.doc.get(id).paraOrigin ?? null);
    }
    const cur = this.focus();
    let keep: Focus | undefined;
    if (elsewhere && cur && 'caret' in cur) {
      const at = this.rows.indexOf(cur.id);
      const inside = rows.some((k) => {
        const i = this.rows.indexOf(k);
        return at >= i && at < this.rows.subtreeEnd(i);
      });
      if (at >= 0 && !inside) keep = cur;
    }
    if (this.selection()) this.select(null);
    const ops = this.run((ctx) => {
      const focus = rows.length === 1 && !this.hideCompletedApplied ? deleteNode(ctx, rows[0]) : deleteMany(ctx, rows);
      return elsewhere ? keep : focus;
    }, keep);
    if (!ops.length) return;
    const deleted = new Set<NodeId>();
    for (const op of ops) if (op.t === 'move' && op.to.parent === TRASH) {
      this.doc.walk(op.id, (n) => { if (!this.doc.inOutline(n.id)) deleted.add(n.id); });
    }
    const count = deleted.size;
    const sourceCount = [...sources].filter((id) => deleted.has(id)).length;
    const copies = [...deleted].filter((id) => {
      const source = families.get(id);
      return source != null && source !== id && sources.has(source);
    }).length;
    const message = sourceCount > 0
      ? sourceCount === 1 ? `Удалён источник и ${copies} ${plural(copies, 'копия', 'копии', 'копий')}`
        : `Удалено: ${sourceCount} ${plural(sourceCount, 'источник', 'источника', 'источников')} и ${copies} ${plural(copies, 'копия', 'копии', 'копий')}`
      : count > 1 ? `Удалено: ${count} ${plural(count, 'пункт', 'пункта', 'пунктов')}` : 'Удалено';
    this.notify(
      message,
      { label: 'Отменить', run: () => this.takeBack(ops, 'Удаление отменено') },
      null,
      count > 1 ? DELETE_TOAST_MS : undefined,
    );
  }

  /**
   * A press on a bullet that did not drag: a task's checkbox toggles; a plain
   * bullet zooms in.
   */
  pressBullet(id: RowKey): void {
    this.zoomTo(id);
  }

  /** A click on a task's checkbox (beside its bullet): checked or unchecked, the caret staying where it is. */
  pressCheck(id: RowKey, sink = true): void {
    const cur = this.focus();
    this.toggleDone([id], cur && 'caret' in cur ? cur : undefined, sink);
  }

  /**
   * Applies a change to tasks. Ones it checked off stay struck through where
   * they are for a moment (`SINK_DELAY`), then go last among their siblings
   * (`sink`). Each check waits its own full time: one unchecked and checked
   * again starts over, the earlier wait no longer counts (`lastCheck`).
   */
  private changeTasks(cmd: (ctx: Ctx) => void, ids: RowKey[], keep?: Focus, allowSink = true): void {
    if (!ids.length) return;
    const ops = this.run(cmd, keep);
    if (!allowSink) return;
    const checked = new Set<NodeId>();
    for (const op of ops) {
      if (op.t !== 'setDone') continue;
      if (op.to) checked.add(op.id);
      else this.lastCheck.delete(op.id);
    }
    const sink = [...new Set(ids.map(nodeOf))].filter((id) => checked.has(this.doc.content(id).id));
    if (!sink.length) return;
    const at = new Map(sink.map((id) => [id, { parent: this.doc.get(id).parent, order: this.doc.get(id).order }]));
    const entry: Sinking = { ops, ids: sink, at, moved: [] };
    for (const id of checked) this.lastCheck.set(id, entry);
    setTimeout(() => this.sink(entry), SINK_DELAY);
  }

  /**
   * Checked-off tasks go last among their siblings (model/commands.ts
   * `sinkDone`), once, unless unchecked, checked again since, gone or moved
   * by hand meanwhile (the place chosen stays);
   * still the last step, the check takes the move into its undo. A caret in
   * one stays where it was in the list, on the row that comes up in its
   * place. Then the toast "Выполнено": its "Отменить" brings them back
   * unchecked where they were, not to be looked for at the end.
   */
  private sink(entry: Sinking): void {
    const ids = entry.ids.filter((id) => {
      if (!this.doc.has(id) || !this.doc.inOutline(id)) return false;
      const { parent, order } = this.doc.get(id);
      const was = entry.at.get(id)!;
      if (parent !== was.parent || order !== was.order) return false;
      const n = this.doc.content(id);
      return n.done && this.lastCheck.get(n.id) === entry;
    });
    for (const [id, e] of this.lastCheck) if (e === entry) this.lastCheck.delete(id);
    if (this.readOnly || !ids.length) return;
    batch(() => {
      const cur = this.focus();
      const at = cur ? this.rows.indexOf(cur.id) : -1;
      const leaving = cur !== null && ids.some((id) => this.doc.within(nodeOf(cur.id), id));
      entry.moved = this.transact(() => sinkDone(this.ctx, ids));
      if (!entry.moved.length) return;
      if (!this.history.extend(entry.ops, entry.moved)) this.history.record({ ops: entry.moved, before: null, after: null });
      if (this.selection()) this.select(null);
      if (leaving) {
        const key = at >= 0 ? this.rows.ids[Math.min(at, this.rows.length - 1)] : undefined;
        this.setFocus(key ? { id: key, caret: 0 } : null);
      }
    });
    const n = new Set(ids.map((id) => this.doc.content(id).id)).size;
    this.notify(n > 1 ? `${n} ${plural(n, 'пункт выполнен', 'пункта выполнены', 'пунктов выполнены')}` : 'Выполнено', {
      label: 'Отменить',
      run: () => this.unsink(entry),
    });
  }

  /** The toast's "Отменить" for a check: the task unchecked, back where it was if it went last. */
  private unsink(entry: Sinking): void {
    this.takeBack([...entry.ops, ...entry.moved], 'Выполнение отменено');
  }

  /** Shows a message for a few seconds. */
  notify(message: string, action: { label: string; run: () => void } | null = null, link: { label: string; run: () => void } | null = null, ms = 4000): void {
    batch(() => {
      this.setToast(message);
      this.setToastAction(action);
      this.setToastLink(link);
    });
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.hideToast(), ms);
  }

  /** The toast goes (its time is up, or one of its buttons was taken). */
  hideToast(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    batch(() => {
      this.setToast(null);
      this.setToastAction(null);
      this.setToastLink(null);
    });
  }

  /**
   * Ctrl+Shift+Space, "Записать в Inbox" in the
   * menu: the quick capture line opens over the outline. Where the caret was
   * is read off the page first (the focus request is where editing began;
   * typing has moved on since), to go back there when the line closes.
   */
  openCapture(): void {
    if (this.readOnly) return;
    if (this.captureOpen()) return;
    this.captureBack = this.caretNow();
    this.setCaptureOpen(true);
  }

  /** The capture line closes: the caret goes back where it was in the outline. */
  closeCapture(): void {
    if (!this.captureOpen()) return;
    this.setCaptureOpen(false);
    const back = this.captureBack;
    this.captureBack = null;
    if (back && this.rows.indexOf(back.id) >= 0) this.setFocus({ ...back });
  }

  /**
   * The capture line's Enter: the thought goes first into the structure's
   * Inbox (created at the end of the top level if there is none), one undo
   * step; the place in the outline stays as it was. The toast can take it
   * back.
   */
  /** Creates a new bullet at the top of Inbox (creating Inbox if missing) and returns its ID. */
  createInInbox(text: string): NodeId | null {
    const t = text.trim();
    if (!t || this.readOnly) return null;
    let made: NodeId | null = null;
    const ops = this.transact(() => {
      let inbox = findInbox(this.doc);
      if (inbox === null) {
        appendTrees(this.ctx, this.doc.root, [{ text: '📥 Inbox', children: [] }]);
        inbox = findInbox(this.doc)!;
      }
      made = placeTrees(this.ctx, inbox, 0, [{ text: t, children: [] }])!.id;
    });
    this.history.record({ ops, before: null, after: null });
    return made;
  }

  capture(text: string): void {
    const t = text.trim();
    if (!t || this.readOnly) return;
    let made: NodeId | null = null;
    const ops = this.transact(() => {
      let inbox = findInbox(this.doc);
      if (inbox === null) {
        appendTrees(this.ctx, this.doc.root, [{ text: '📥 Inbox', children: [] }]);
        inbox = findInbox(this.doc)!;
      }
      made = placeTrees(this.ctx, inbox, 0, [{ text: t, children: [] }])!.id;
    });
    this.history.record({ ops, before: null, after: null });
    const id = made!;
    this.notify('Записано в', {
      label: 'Отменить',
      run: () => {
        if (!this.doc.has(id) || !this.doc.inOutline(id)) return;
        this.takeBack(ops, 'Запись убрана');
      },
    }, {
      // To the note just made, to go on writing it.
      label: 'Inbox',
      run: () => {
        this.hideToast();
        if (this.doc.has(id) && this.doc.inOutline(id)) this.goToTask(id);
      },
    });
  }

  /** Is sync set up (reactive)? */
  syncing(): boolean {
    return this.syncStatus().phase !== 'stopped';
  }

  /** The menu: opens the sync dialog. */
  showSync(): void {
    this.setSyncRequests((n) => n + 1);
  }

  /** Follows the current sync engine's status (call after `syncHandle` changes). */
  watchSync(): void {
    this.unwatchSync?.();
    this.unwatchSync = null;
    const engine = this.syncHandle?.engine;
    if (!engine) {
      this.setSyncStatus({ phase: 'stopped', pending: 0, head: 0 });
      return this.heardFromServer();
    }
    this.setSyncStatus(engine.status);
    this.unwatchSync = engine.subscribe((s) => {
      if (s.refused && !this.syncStatus().refused) this.notify('Пароль синхронизации сменили на другом устройстве', { label: 'Ввести новый', run: () => this.showSync() });
      if (s.outdated && !this.syncStatus().outdated) this.notify('На другом устройстве версия Listik новее: синхронизация ждёт обновления', { label: 'Обновить', run: () => location.reload() });
      this.setSyncStatus({ ...s });
      if (s.phase === 'synced' || s.phase === 'offline' || s.phase === 'error') this.heardFromServer();
    });
  }

  private heardFromServer(): void {
    this.synced = true;
    const pending = this.afterSync;
    this.afterSync = [];
    for (const fn of pending) fn();
  }

  /**
   * The search as a bullet's text shows it: its words and tags highlighted
   * only in a bullet found (all the words and tags of a clause are in it;
   * a mirror's row as its original), not in those shown above one as its
   * path, where a single word or tag would read as found too. Null: nothing
   * to highlight.
   */
  highlightFor(id: NodeId): Query | null {
    const f = this.filter();
    return f && this.doc.has(id) && f.matches.has(this.doc.origin(id)) ? f.query : null;
  }

  /** The first visible row that matches the search (a mirror's row matches as its original). */
  firstMatch(): RowKey | null {
    const f = this.filter();
    return (f && this.rows.ids.find((key) => f.matches.has(this.doc.origin(nodeOf(key))))) ?? null;
  }

  /**
   * Folds or unfolds a bullet (toggles if `folded` is omitted). Manual folds
   * persist in the document, including on a search path. Search remembers
   * which nodes were folded by hand instead of reopening them on navigation.
   */
  fold(key: RowKey, folded?: boolean, keep?: Focus): void {
    const id = nodeOf(key);
    if (this.rows.onPath(id)) {
      batch(() => {
        const shut = folded ?? this.rows.unfolded(key);
        this.run((ctx) => setCollapsed(ctx, key, shut), keep);
        this.rows.foldOnPath(id, shut);
        this.syncRows();
        this.moveFocus(keep ?? null);
      });
    } else if (contextOf(key) || this.rows.independentFolds) {
      // Under a mirror: folded there only, a view state, not an undo step.
      batch(() => {
        setCollapsed(this.ctx, key, folded ?? !this.rows.folded(key));
        this.syncRows();
        this.moveFocus(keep ?? null);
      });
    } else {
      const n = this.doc.get(id);
      this.run((ctx) => setCollapsed(ctx, id, folded ?? !n.collapsed), keep);
    }
    this.rememberFolds([key]);
  }

  /**
   * Runs a command as one transaction and one undo step, then focuses where
   * it says, or `keep`. `keep` is also where undo will put the caret. A
   * command that returns a row key moved the row there: the caret goes
   * with it. A bullet named by the command is looked for nearest to where
   * the caret was (`VisibleRows.locate`).
   */
  run(cmd: (ctx: Ctx) => Focus | RowKey | void, keep?: Focus): Op[] {
    if (this.readOnly) return [];
    let ops: Op[] = [];
    batch(() => {
      const current = this.focus();
      const before = keep ?? (current && 'caret' in current ? current : null);
      let result = undefined as Focus | RowKey | void;
      ops = this.transact(() => {
        result = cmd(this.ctx);
        this.keepErased();
      });
      // View-local folds intentionally produce no document ops/commit callback.
      this.syncRows();
      let target = typeof result === 'string' ? (before ? { ...before, id: result } : { id: result, caret: 0 }) : (result ?? keep);
      const near = before?.id ?? this.selection()?.head;
      const key = target && this.rows.locate(target.id, near);
      if (target && key) target = { ...target, id: key };
      this.history.record({ ops, before, after: target ?? null });
      this.moveFocus(target ?? null);
    });
    return ops;
  }

  /** Bullets erased to nothing that the command just deleted take their text along into the trash (`erased`). */
  private keepErased(): void {
    for (const [id, text] of this.erased) {
      const n = this.doc.nodes.get(id);
      if (n && this.doc.inOutline(id)) continue;
      this.erased.delete(id);
      if (n && n.text === '') setText(this.ctx, id, text);
    }
  }

  /** Backspace at a bullet's start (model/commands.ts `mergeUp`). */
  mergeUp(key: RowKey, keep: Focus): void {
    const first = this.zoom() !== null && this.rows.indexOf(key) === 0;
    this.run((ctx) => mergeUp(ctx, key), keep);
    if (first && !this.doc.inOutline(nodeOf(key))) {
      this.setFocus(null);
    }
  }

  /**
   * Puts `text` at the caret, in a bullet's text or its note, in place of the
   * `back` characters before the caret (a typed command). One undo step,
   * which brings back what was replaced. The caret goes after the text, or
   * `caret` characters into it (between the brackets of `[[]]`).
   */
  insert(at: Focus, text: string, back = 0, caret = text.length): void {
    this.run((ctx) => {
      const n = ctx.doc.content(nodeOf(at.id));
      const old = at.note ? n.note : n.text;
      const start = Math.max(0, at.caret - back);
      const next = old.slice(0, start) + text + old.slice(at.caret);
      if (at.note) setNote(ctx, at.id, next);
      else setText(ctx, at.id, next);
      return { ...at, caret: start + caret };
    }, at);
  }

  /**
   * Ctrl+B / Ctrl+I: bold or italic on or off around start..end, in a
   * bullet's text or note (model/format.ts). One undo step. Returns where the
   * selection goes, inside the markers, for the editor to select again.
   */
  format(at: Omit<Focus, 'caret'>, start: number, end: number, marker: '**' | '*'): { start: number; end: number } | null {
    if (this.readOnly) return null;
    const n = this.contentOf(at.id);
    const next = toggleFormat(at.note ? n.note : n.text, start, end, marker);
    const place = (caret: number): Focus => (at.note ? { id: at.id, caret, note: true } : { id: at.id, caret });
    this.run((ctx) => {
      if (at.note) setNote(ctx, at.id, next.text);
      else setText(ctx, at.id, next.text);
      return place(next.end);
    }, place(end));
    return next;
  }

  /** Minimal UI: wrap/unwrap `[start, end]` in `==…==` as one undo step. */
  toggleHighlight(id: RowKey, start: number, end: number): { start: number; end: number } | null {
    if (this.readOnly) return null;
    const n = this.contentOf(id);
    const next = toggleHighlight(n.text, start, end);
    this.run((ctx) => {
      setText(ctx, id, next.text);
      return { id, caret: next.end };
    }, { id, caret: end });
    return next;
  }

  /** Wrap `[start, end]` in a single typed marker (`*`, `_`, or `=`) as one undo step. */
  wrap(id: RowKey, start: number, end: number, marker: WrapMarker): { start: number; end: number } | null {
    if (this.readOnly) return null;
    const n = this.contentOf(id);
    const next = wrapSelection(n.text, start, end, marker);
    if (!next) return null;
    this.run((ctx) => {
      setText(ctx, id, next.text);
      return { id, caret: next.end };
    }, { id, caret: end });
    return next;
  }

  /** Synced auto-replace rules stored on `doc.root.note`. */
  autoReplaces(): AutoReplaceRule[] {
    this.docVersion();
    return parseAutoReplaceRules(this.doc.get(this.doc.root).note);
  }

  /** Saves auto-replace rules on `doc.root.note` (persisted and synced without cluttering undo history). */
  setAutoReplaces(rules: readonly AutoReplaceRule[]): void {
    if (this.readOnly) return;
    const root = this.doc.get(this.doc.root);
    const to = serializeAutoReplaceRules(rules);
    if (to === root.note) return;
    this.transact(() => {
      this.doc.apply({ t: 'setNote', id: this.doc.root, from: root.note, to, at: clock.now() });
    });
  }

  /** Atomically replaces `[start, end)` in a row's text as one undo step. */
  replaceRange(id: RowKey, start: number, end: number, replacement: string, caretAfter = start + replacement.length): void {
    if (this.readOnly) return;
    this.run((ctx) => {
      const cur = ctx.doc.content(nodeOf(id)).text;
      setText(ctx, id, cur.slice(0, start) + replacement + cur.slice(end));
      return { id, caret: caretAfter };
    }, { id, caret: end });
  }

  /** Minimal UI: recolor or remove an existing `==…==` highlight span in one undo step. */
  setHighlight(id: RowKey, spanStart: number, spanEnd: number, color: HighlightColor | null, keepFocus = false): { start: number; end: number } | null {
    if (this.readOnly) return null;
    const n = this.contentOf(id);
    const span = highlightAt(n.text, spanStart, spanEnd);
    if (!span) return null;
    const next = setHighlightColor(n.text, span, color);
    this.run(
      (ctx) => {
        setText(ctx, id, next.text);
        return keepFocus ? { id, caret: next.end } : undefined;
      },
      keepFocus ? { id, caret: spanEnd } : undefined,
    );
    return next;
  }

  /**
   * `((title))` completed (Suggest.tsx): the bullet becomes a mirror of
   * `target`, or a mirror goes in below it when the bullet holds other text.
   */
  makeMirror(id: RowKey, target: NodeId, start: number, end: number): void {
    this.run((ctx) => makeMirror(ctx, id, target, start, end), { id, caret: start });
  }

  /** Runs a built-in `/command` (currently `/time`). */
  slash(id: RowKey, start: number, end: number, name: string): void {
    if (this.readOnly) return;
    if (name === 'time') this.insert({ id, caret: end }, timeOfDay(), end - start);
  }

  /** A template taken from the `/` suggestions (model/templates.ts): what is inside it comes in, one undo step. */
  insertTemplate(id: RowKey, template: NodeId, start: number, end: number): void {
    let empty = false;
    this.run((ctx) => {
      const f = insertTemplate(ctx, id, template, start, end);
      empty = f === null;
      return f ?? { id, caret: start };
    }, { id, caret: start });
    if (empty) this.notify('В шаблоне пока ничего нет: добавьте в него пункты');
  }

  /**
   * Editing has moved on from a bullet whose text was typed: if its title
   * changed, links that led to it under the old one are rewritten to the new
   * one (model/commands.ts `relink`), one undo step, and a toast tells how
   * many. Not while typing: a title half typed may name another bullet.
   */
  settleTitle(): void {
    const r = this.retitled;
    this.retitled = null;
    if (!r || this.readOnly || !this.doc.has(r.id) || !searchable(this.doc, r.id)) return;
    let result = 0 as number | 'taken';
    const before = r.before;
    this.run((ctx) => {
      result = relink(ctx, this.text, r.id, before);
    }, this.keepFocus());
    const title = titleOf(this.doc.get(r.id).text);
    if (result === 'taken') this.notify(`Ссылки на «${titleOf(before)}» не изменены: «${title}» уже есть выше в документе`);
    else if (result) this.notify(`Ссылки на «${title}» обновлены в ${result} ${plural(result, 'пункте', 'пунктах', 'пунктах')}`);
  }

  /** A keystroke's worth of text: grouped with neighbouring keystrokes into one undo step. */
  type(id: RowKey, text: string): void {
    if (this.readOnly) return;
    const n = this.doc.content(nodeOf(id));
    if (this.retitled?.id !== n.id) {
      this.settleTitle();
      this.retitled = { id: n.id, before: n.text };
    }
    if (text.length < n.text.length) {
      if (!this.erased.has(n.id)) this.erased.set(n.id, n.text);
    } else if (text.length > n.text.length) this.erased.delete(n.id);
    batch(() => {
      const ops = this.transact(() => {
        setText(this.ctx, id, text);
      });
      this.history.record({ ops, before: null, after: null }, { typing: true });
    });
  }

  undo(): void {
    this.replay((doc) => this.history.undo(doc), false);
  }

  redo(): void {
    this.replay((doc) => this.history.redo(doc), true);
  }

  /**
   * Shows only matching bullets with their ancestors, or everything for an
   * empty query. Applying a search leaves editing; clearing it keeps the
   * edited row and scrolls back to it.
   */
  private applyQuery(): void {
    const query = parseQuery(this.query());
    batch(() => {
      if (isEmptyQuery(query)) {
        if (!this.filter()) return;
        this.rows.setFilter(null);
        this.setFilterSignal(null);
        const cur = this.focus();
        if (cur) this.setFocus(cur);
      } else {
        let matches = findMatches(query, this.tags, this.text, this.doc);
        const zoom = this.zoom();
        // Zoomed in: search only inside the zoomed-in bullet (under its mirrors too: their originals' insides show there), and the bullet itself.
        if (zoom) matches = new Set([...matches].filter((id) => id === zoom || this.rows.reaches(id)));
        // The zoomed-in bullet is found itself (gone up to it by the path) and nothing inside it is: all that is
        // inside shows, as below a match, rather than nothing. Found inside too (a tag in its note and its rows), the list narrows.
        const self = zoom !== null && matches.has(zoom) && matches.size === 1;
        const open = new Set<NodeId>();
        if (self) open.add(zoom);
        else if (this.openMatchedChildren) {
          for (const id of matches) if (id !== this.rows.top) open.add(id);
        }
        const shut = new Set<NodeId>();
        for (const id of this.manualFolds) {
          if (id === zoom || !this.doc.has(id)) continue;
          if (this.rows.folded(id)) { shut.add(id); open.delete(id); }
          else open.add(id);
        }
        this.rows.setFilter(self
          ? { keep: new Set([zoom]), open, shut }
          : { keep: keepSet(this.doc, matches, this.rows.top), open, shut });
        this.setFilterSignal({ query, matches, count: matches.size });
        this.setFocus(null);
      }
      this.syncRows();
    });
  }

  private replay(step: (doc: Doc) => HistoryEntry | null, forward: boolean): void {
    if (this.readOnly) return;
    batch(() => {
      const e = step(this.doc);
      if (e) this.moveFocus(focusAfter(e, forward));
    });
  }

  refreshView(): void { this.syncRows(); }

  /** Replaces outline and trash contents from a serialized snapshot JSON using a diff transaction (undo-safe and sync-friendly). */
  restoreFromSnapshot(json: string): void {
    if (this.readOnly) return;
    const backup = deserialize(json);
    const mapParent = (p: NodeId): NodeId => (p === backup.root ? this.doc.root : p);
    const backupIds = new Set<NodeId>();
    const walkBackup = (parent: NodeId, out: NodeId[]) => {
      for (const c of backup.get(parent).children) {
        backupIds.add(c);
        out.push(c);
        walkBackup(c, out);
      }
    };
    const backupOrder: NodeId[] = [];
    walkBackup(backup.root, backupOrder);
    walkBackup(TRASH, backupOrder);

    const ops = this.doc.transact(() => {
      // 1. Park surviving nodes that are reparenting or under a node slated for removal under root (prevents cycles and accidental deletion).
      const park: NodeId[] = [];
      for (const n of this.doc.nodes.values()) {
        if (n.id === this.doc.root || n.id === TRASH || !backupIds.has(n.id)) continue;
        const wantParent = mapParent(backup.get(n.id).parent!);
        const parentRemoved = n.parent !== this.doc.root && n.parent !== TRASH && !backupIds.has(n.parent!);
        if (n.parent !== this.doc.root && (parentRemoved || n.parent !== wantParent)) park.push(n.id);
      }
      if (park.length) {
        const tempOrders = this.doc.ordersAt(this.doc.root, this.doc.get(this.doc.root).children.length, park.length);
        park.forEach((id, i) => {
          const cur = this.doc.get(id);
          this.doc.apply({ t: 'move', id, from: { parent: cur.parent!, order: cur.order }, to: { parent: this.doc.root, order: tempOrders[i] } });
        });
      }

      // 2. Remove nodes absent from backup (top-most absent subtrees only; all surviving descendants were parked in step 1).
      const removeAbsent = (parent: NodeId) => {
        for (const id of [...this.doc.get(parent).children].reverse()) {
          if (!backupIds.has(id)) {
            this.doc.apply({ t: 'remove', parent, node: this.doc.snapshot(id) });
          } else {
            removeAbsent(id);
          }
        }
      };
      removeAbsent(this.doc.root);
      removeAbsent(TRASH);

      // 3. Insert nodes present in backup but absent from current doc (top-down, single node without children to avoid duplicating surviving children).
      for (const id of backupOrder) {
        if (this.doc.has(id)) continue;
        const bn = backup.get(id);
        const snap = { ...backup.snapshot(id), children: [] };
        this.doc.apply({ t: 'insert', parent: mapParent(bn.parent!), node: snap });
      }

      // 4. Move all nodes to their exact (parent, order) from backup.
      for (const id of backupOrder) {
        const cur = this.doc.get(id);
        const bn = backup.get(id);
        const wantParent = mapParent(bn.parent!);
        if (cur.parent !== wantParent || cur.order !== bn.order) {
          this.doc.apply({ t: 'move', id, from: { parent: cur.parent!, order: cur.order }, to: { parent: wantParent, order: bn.order } });
        }
      }

      // 5. Sync scalar fields on surviving nodes.
      for (const id of backupOrder) {
        const cur = this.doc.get(id);
        const bn = backup.get(id);
        if (cur.text !== bn.text) this.doc.apply({ t: 'setText', id, from: cur.text, to: bn.text, at: bn.updated });
        if (cur.note !== bn.note) this.doc.apply({ t: 'setNote', id, from: cur.note, to: bn.note, at: bn.updated });
        if (cur.collapsed !== bn.collapsed) this.doc.apply({ t: 'setCollapsed', id, from: cur.collapsed, to: bn.collapsed });
        if (!!cur.favorite !== !!bn.favorite) this.doc.apply({ t: 'setFavorite', id, from: !!cur.favorite, to: !!bn.favorite });
        if (cur.done && !bn.done) this.doc.apply({ t: 'setDone', id, from: true, to: false });
        if (cur.todo !== bn.todo) this.doc.apply({ t: 'setTodo', id, from: cur.todo, to: bn.todo });
        if (!cur.done && bn.done) this.doc.apply({ t: 'setDone', id, from: false, to: true, ...(bn.doneAt !== undefined ? { at: bn.doneAt } : {}) });
        if ((cur.mirrorOf ?? null) !== (bn.mirrorOf ?? null)) {
          this.doc.apply({ t: 'setMirror', id, from: cur.mirrorOf ?? null, to: bn.mirrorOf ?? null });
        }
        if (JSON.stringify(cur.strokes ?? []) !== JSON.stringify(bn.strokes ?? [])) {
          if (cur.strokes?.length) this.doc.apply({ t: 'removeStrokes', id, strokes: cur.strokes });
          if (bn.strokes?.length) this.doc.apply({ t: 'addStrokes', id, strokes: bn.strokes });
        }
      }
    });
    if (ops.length) this.history.record({ ops, before: null, after: null });
    batch(() => {
      this.select(null);
      this.setFocus(null);
      this.zoomTo(null, false);
      this.syncRows();
    });
  }

  private syncRows(): void {
    const s = this.selection();
    if (s?.exact && (this.rows.indexOf(s.anchor) < 0 || this.rows.indexOf(s.head) < 0)) this.select(null);
    this.setRowsVersion(this.rows.version);
  }

  /** Focuses `target` if given (its bullet's row nearest to it); otherwise drops focus if the focused row got hidden or removed. */
  private moveFocus(target: Focus | null): void {
    const key = target && this.rows.locate(target.id);
    if (target && key) return this.setFocus({ ...target, id: key });
    const cur = this.focus();
    if (cur && this.rows.indexOf(cur.id) < 0) this.setFocus(null);
  }
}
