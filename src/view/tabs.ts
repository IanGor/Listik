import { createSignal, untrack, type Accessor } from 'solid-js';
import type { NodeId } from '../model/types';

export interface TabEntry {
  id: string;
  sheet?: { week: NodeId; number: number };
  zoom: NodeId | null;
  query: string;
  scrollTop: number;
}

export interface TabsSnapshot {
  tabs: TabEntry[];
  activeId: string;
  lastTextId?: string;
}

export const TABS_STORAGE_KEY = 'listik-tabs-v1';
const MAX_TABS = 24;

export function tabDropIndex(centers: readonly number[], fromIndex: number, left: number, right: number): number {
  let index = fromIndex;
  if (left < centers[fromIndex]) {
    while (index > 0 && left < centers[index - 1]) index--;
  }
  if (right > centers[fromIndex]) {
    while (index < centers.length - 1 && right > centers[index + 1]) index++;
  }
  return index;
}

let seq = 0;
function nextTabId(): string {
  seq += 1;
  return `tab-${Date.now().toString(36)}-${seq}`;
}

function sanitizeTab(raw: unknown): TabEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id.trim() ? r.id : nextTabId();
  const zoom = typeof r.zoom === 'string' && r.zoom.trim() ? (r.zoom as NodeId) : null;
  const query = typeof r.query === 'string' ? r.query : '';
  const scrollTop = typeof r.scrollTop === 'number' && Number.isFinite(r.scrollTop) && r.scrollTop >= 0
    ? Math.round(r.scrollTop)
    : 0;
  const sheet = r.sheet as TabEntry['sheet'];
  if (sheet && typeof sheet.week === 'string' && sheet.week && Number.isInteger(sheet.number) && sheet.number >= 1 && sheet.number <= 53) {
    return { id, sheet, zoom: null, query: '', scrollTop: 0 };
  }
  return { id, zoom, query, scrollTop };
}

export function readStoredTabs(storageKey = TABS_STORAGE_KEY): TabsSnapshot | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || !Array.isArray(parsed.tabs)) return null;
    const seen = new Set<string>();
    const tabs: TabEntry[] = [];
    for (const item of parsed.tabs) {
      const tab = sanitizeTab(item);
      if (!tab || seen.has(tab.id)) continue;
      if (tab.sheet && tabs.some(t => t.sheet?.week === tab.sheet?.week)) continue;
      seen.add(tab.id);
      tabs.push(tab);
      if (tabs.length >= MAX_TABS) break;
    }
    if (tabs.length === 0) return null;
    const activeId = typeof parsed.activeId === 'string' && seen.has(parsed.activeId)
      ? parsed.activeId
      : tabs[0].id;
    const lastTextId = tabs.find(t => !t.sheet && t.id === parsed.lastTextId)?.id;
    return { tabs, activeId, lastTextId };
  } catch {
    return null;
  }
}

export function writeStoredTabs(snapshot: TabsSnapshot, storageKey = TABS_STORAGE_KEY): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      tabs: snapshot.tabs.map((t) => ({
        id: t.id,
        sheet: t.sheet,
        zoom: t.zoom,
        query: t.query,
        scrollTop: Math.max(0, Math.round(t.scrollTop)),
      })),
      activeId: snapshot.activeId,
      lastTextId: snapshot.lastTextId,
    }));
  } catch {
    // Local tab state is optional if storage is unavailable.
  }
}

export interface TabsStore {
  readonly tabs: Accessor<TabEntry[]>;
  readonly activeId: Accessor<string>;
  readonly activeTab: () => TabEntry;
  lastText: () => TabEntry | undefined;
  openSheet: (sheet: NonNullable<TabEntry['sheet']>, scrollTop?: number) => TabEntry;
  /** Open a new tab on Home and make it active; returns the created tab. */
  openNew: (currentScrollTop?: number) => TabEntry;
  /** Open a node in a new background tab appended at the end; does not change activeId. */
  openBackground: (zoom: NodeId) => TabEntry;
  /** Activate an existing tab by id; returns the newly active tab or null if unchanged/missing. */
  activate: (id: string, currentScrollTop?: number) => TabEntry | null;
  /** Activate tab by 1-based index (9 jumps to the last tab). */
  activateByIndex: (oneBased: number, currentScrollTop?: number) => TabEntry | null;
  move: (id: string, toIndex: number) => boolean;
  moveActive: (delta: number) => boolean;
  /** Close a tab by id (no-op if it is the last tab). Returns newly active tab if active changed, else null. */
  close: (id: string, currentScrollTop?: number) => { closed: boolean; nextActive: TabEntry | null };
  /** Update the active tab's zoom and/or query when the user navigates within it. */
  syncActive: (patch: { zoom?: NodeId | null; query?: string; scrollTop?: number }) => void;
  /** Persist scrollTop of the active tab without re-rendering tabs. */
  saveActiveScroll: (scrollTop: number) => void;
  /** Drop zoom references to deleted nodes across tabs. */
  pruneDeleted: (exists: (id: NodeId) => boolean) => void;
}

export function createTabsStore(
  initial: { zoom: NodeId | null; query: string },
  storageKey = TABS_STORAGE_KEY,
): TabsStore {
  const stored = readStoredTabs(storageKey);
  let startTabs: TabEntry[];
  let startActiveId: string;

  if (stored) {
    startTabs = stored.tabs;
    startActiveId = stored.activeId;
    // If the URL hash explicitly pointed to a zoom on load, reflect it in the active tab.
    if (initial.zoom !== null) {
      startTabs = startTabs.map((t) => (
        !t.sheet && t.id === startActiveId
          ? { ...t, zoom: initial.zoom, query: initial.query }
          : t
      ));
    }
  } else {
    const first: TabEntry = {
      id: nextTabId(),
      zoom: initial.zoom,
      query: initial.query,
      scrollTop: 0,
    };
    startTabs = [first];
    startActiveId = first.id;
  }

  const [tabs, setTabs] = createSignal<TabEntry[]>(startTabs);
  const [activeId, setActiveId] = createSignal<string>(startActiveId);

  let lastTextId = stored?.lastTextId;
  const lastText = () => tabs().find(t => !t.sheet && t.id === lastTextId) ?? tabs().find(t => !t.sheet);
  const persist = (nextTabs: TabEntry[], nextActive: string) => {
    if (nextTabs.some(t => t.id === nextActive && !t.sheet)) lastTextId = nextActive;
    writeStoredTabs({ tabs: nextTabs, activeId: nextActive, lastTextId }, storageKey);
  };

  persist(startTabs, startActiveId);

  const activeTab = () => {
    const list = tabs();
    const cur = activeId();
    return list.find((t) => t.id === cur) ?? list[0];
  };

  const withSavedScroll = (list: TabEntry[], scrollTop?: number): TabEntry[] => {
    if (scrollTop === undefined) return list;
    const rounded = Math.max(0, Math.round(scrollTop));
    const cur = activeId();
    let changed = false;
    const next = list.map((t) => {
      if (t.sheet || t.id !== cur || t.scrollTop === rounded) return t;
      changed = true;
      return { ...t, scrollTop: rounded };
    });
    return changed ? next : list;
  };

  const openNew = (currentScrollTop?: number, sheet?: TabEntry['sheet']): TabEntry => {
    const base = withSavedScroll(tabs(), currentScrollTop);
    const created: TabEntry = {
      ...(sheet && { sheet }),
      id: nextTabId(),
      zoom: null,
      query: '',
      scrollTop: 0,
    };
    const next = base.length >= MAX_TABS ? [...base.slice(1), created] : [...base, created];
    setTabs(next);
    setActiveId(created.id);
    persist(next, created.id);
    return created;
  };

  const openBackground = (zoom: NodeId): TabEntry => {
    const base = tabs();
    const created: TabEntry = {
      id: nextTabId(),
      zoom,
      query: '',
      scrollTop: 0,
    };
    let trimmed = base;
    if (base.length >= MAX_TABS) {
      const evictIdx = base.findIndex((t) => t.id !== activeId());
      if (evictIdx >= 0) trimmed = [...base.slice(0, evictIdx), ...base.slice(evictIdx + 1)];
      else trimmed = base.slice(1);
    }
    const next = [...trimmed, created];
    setTabs(next);
    persist(next, activeId());
    return created;
  };

  const activate = (id: string, currentScrollTop?: number): TabEntry | null => {
    if (id === activeId()) return null;
    const base = withSavedScroll(tabs(), currentScrollTop);
    const target = base.find((t) => t.id === id);
    if (!target) return null;
    if (base !== tabs()) setTabs(base);
    setActiveId(target.id);
    persist(base, target.id);
    return target;
  };

  const activateByIndex = (oneBased: number, currentScrollTop?: number): TabEntry | null => {
    const list = tabs();
    if (list.length <= 1 || oneBased < 1) return null;
    const idx = oneBased === 9 ? list.length - 1 : oneBased - 1;
    if (idx < 0 || idx >= list.length) return null;
    return activate(list[idx].id, currentScrollTop);
  };

  const move = (id: string, toIndex: number): boolean => {
    const list = tabs();
    const from = list.findIndex((tab) => tab.id === id);
    if (from < 0 || !Number.isFinite(toIndex)) return false;
    const to = Math.max(0, Math.min(list.length - 1, Math.trunc(toIndex)));
    if (from === to) return false;
    const next = [...list];
    next.splice(from, 1);
    next.splice(to, 0, list[from]);
    setTabs(next);
    persist(next, activeId());
    return true;
  };

  const moveActive = (delta: number): boolean => {
    const id = activeId();
    return move(id, tabs().findIndex((tab) => tab.id === id) + delta);
  };

  const close = (id: string, currentScrollTop?: number): { closed: boolean; nextActive: TabEntry | null } => {
    const base = withSavedScroll(tabs(), currentScrollTop);
    if (base.length <= 1) return { closed: false, nextActive: null };
    const idx = base.findIndex((t) => t.id === id);
    if (idx < 0) return { closed: false, nextActive: null };
    const wasActive = id === activeId();
    const next = [...base.slice(0, idx), ...base.slice(idx + 1)];
    const nextActiveTab = wasActive ? next[Math.min(idx, next.length - 1)] : null;
    const nextActiveId = nextActiveTab ? nextActiveTab.id : activeId();
    setTabs(next);
    if (nextActiveTab) setActiveId(nextActiveId);
    persist(next, nextActiveId);
    return { closed: true, nextActive: nextActiveTab };
  };

  const syncActive = (patch: { zoom?: NodeId | null; query?: string; scrollTop?: number }): void => {
    // Sync outline changes without subscribing the caller to tab selection.
    const cur = untrack(activeId);
    const list = untrack(tabs);
    let changed = false;
    const next = list.map((t) => {
      if (t.sheet || t.id !== cur) return t;
      const zoom = patch.zoom !== undefined ? patch.zoom : t.zoom;
      const query = patch.query !== undefined ? patch.query : t.query;
      const scrollTop = patch.scrollTop !== undefined ? Math.max(0, Math.round(patch.scrollTop)) : t.scrollTop;
      if (zoom === t.zoom && query === t.query && scrollTop === t.scrollTop) return t;
      changed = true;
      return { ...t, zoom, query, scrollTop };
    });
    if (!changed) return;
    setTabs(next);
    persist(next, cur);
  };

  const saveActiveScroll = (scrollTop: number): void => {
    const cur = activeId();
    const rounded = Math.max(0, Math.round(scrollTop));
    const list = tabs();
    const idx = list.findIndex((t) => t.id === cur);
    if (idx < 0 || list[idx].sheet || list[idx].scrollTop === rounded) return;
    list[idx] = { ...list[idx], scrollTop: rounded };
    persist(list, cur);
  };

  const pruneDeleted = (exists: (id: NodeId) => boolean): void => {
    const list = tabs();
    let changed = false;
    const next = list.map((t) => {
      if (t.zoom === null || exists(t.zoom)) return t;
      changed = true;
      return { ...t, zoom: null, scrollTop: 0 };
    });
    if (!changed) return;
    setTabs(next);
    persist(next, activeId());
  };

  return {
    tabs,
    activeId,
    activeTab,
    openNew,
    openBackground,
    lastText,
    openSheet(sheet, scrollTop) {
      const match = tabs().find(t => t.sheet?.week === sheet.week);
      return match ? activate(match.id, scrollTop) ?? match : openNew(scrollTop, sheet);
    },
    activate,
    activateByIndex,
    move,
    moveActive,
    close,
    syncActive,
    saveActiveScroll,
    pruneDeleted,
  };
}
