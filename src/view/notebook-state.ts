import { batch, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { nanoid } from 'nanoid';
import { findPeriod, isoWeek, periodAt, periodText } from '../model/calendar';
import { plainText } from '../model/format';
import { normalizePortals, insertPortal } from '../model/notebook';
import type { NotebookBacklink, NotebookPortal, NotebookSheet, Stroke, StrokeChange, WeekPeriod } from '../model/notebook';
import { searchable } from '../model/tags';
import type { NodeId } from '../model/types';
import { NotebookStorage } from '../persist/notebook';
import type { Outliner } from './outliner';

const layoutSheet = (sheet: NotebookSheet): NotebookSheet => ({ ...sheet, portals: normalizePortals(sheet.portals) });

interface OpenSheet { week: NodeId; strokes: Stroke[] }

export function notebookState(o: Outliner, onOpen: () => void, onClose: () => void) {
  const storage = o.persistence?.notebooks ?? o.readonlyNotebooks ?? new NotebookStorage('');
  const [sheets, setSheets] = createSignal(new Map<NodeId, NotebookSheet>());
  const [ready, setReady] = createSignal(false);
  const [session, setSession] = createSignal<OpenSheet>();
  const [position, setPosition] = createSignal<{ y?: number }>({});
  const [today, setToday] = createSignal(new Date());
  let opening = 0;
  let alive = true;
  const save = (write: Promise<void>) => {
    void write.catch((error) => {
      if (alive) o.notify(`Не удалось сохранить лист: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  onMount(() => {
    const tick = setInterval(() => setToday(new Date()), 60_000);
    void storage.sheets().then((items) => {
      if (!alive) return;
      setSheets(new Map(items.map((sheet) => [sheet.week, layoutSheet(sheet)])));
      setReady(true);
    }, () => { if (alive) o.notify('Не удалось загрузить список листов'); });
    onCleanup(() => {
      clearInterval(tick);
      alive = false;
      if (!o.persistence) storage.close();
    });
  });

  const live = (id: NodeId) => o.doc.has(id) && o.doc.inOutline(id);
  const visible = (id: NodeId) => live(id) && searchable(o.doc, id);
  const period = (id: NodeId): WeekPeriod | undefined => {
    o.docVersion();
    if (!live(id)) return;
    const at = periodAt(o.doc, id);
    return at?.kind === 'week' ? at : sheets().get(id)?.period;
  };
  const lookup = (p: WeekPeriod): NodeId | null => {
    o.docVersion();
    for (const [id, sheet] of sheets()) {
      if (!live(id)) continue;
      const at = period(id) ?? sheet.period;
      if (at.y === p.y && at.m === p.m && at.w === p.w) return id;
    }
    return findPeriod(o.doc, o.tags, p);
  };
  const current = (date: Date): WeekPeriod => {
    const y = date.getFullYear(), m = date.getMonth() + 1;
    return { kind: 'week', y, m, w: isoWeek(y, m, date.getDate()) };
  };

  const updateSheet = (sheet: NotebookSheet) =>
    setSheets((old) => new Map(old).set(sheet.week, sheet));

  const close = () => {
    opening++;
    if (session()) {
      setSession(undefined);
      onClose();
    }
  };

  createEffect(() => {
    o.docVersion();
    const sheet = session();
    if (sheet && !live(sheet.week)) close();
  });

  async function open(id: NodeId, at: WeekPeriod, y?: number): Promise<void> {
    if (!ready() || !live(id)) return;
    const token = ++opening;
    if (session()?.week === id) {
      setPosition({ y });
      onOpen();
      return;
    }
    try {
      let sheet = sheets().get(id);
      if (!sheet) {
        if (o.readOnly || !live(id) || token !== opening || !alive) return;
        sheet = await storage.ensureSheet({ week: id, period: at, portals: [] });
        if (alive) updateSheet(layoutSheet(sheet));
      }
      const strokes = await storage.strokes(id);
      if (!alive || token !== opening || !live(id)) return;
      batch(() => {
        setPosition({ y });
        setSession({ week: id, strokes });
        onOpen();
      });
    } catch {
      if (alive && token === opening) o.notify('Не удалось открыть лист недели');
    }
  }

  const toggle = (id: NodeId, p: WeekPeriod) => {
    if (session()?.week === id) close();
    else void open(id, p);
  };
  const toggleCurrent = () => {
    const p = current(new Date());
    const week = lookup(p) ?? o.notebookWeek(p);
    if (week) toggle(week, p);
    else o.notify('Не удалось открыть текущую неделю');
  };

  const portalIndex = createMemo(() => {
    o.docVersion();
    const index = new Map<NodeId, NotebookBacklink[]>();
    for (const [week, sheet] of sheets()) {
      if (!visible(week)) continue;
      for (const portal of sheet.portals) {
        if (!visible(portal.target)) continue;
        const origin = o.doc.origin(portal.target);
        const links = index.get(origin) ?? [];
        links.push({ ...portal, week });
        index.set(origin, links);
      }
    }
    return index;
  });
  const title = (id: NodeId) => {
    o.docVersion();
    if (!live(id)) return '';
    return plainText(o.doc.content(id).text, true).trim() || (period(id) ? periodText(period(id)!) : 'Без названия');
  };

  const changePortals = (week: NodeId, change: (portals: NotebookPortal[]) => NotebookPortal[]) => {
    const sheet = sheets().get(week);
    if (!sheet || o.readOnly || !live(week)) return;
    const next = { ...sheet, portals: change(sheet.portals) };
    updateSheet(next);
    save(storage.savePortals(next));
  };

  const calendarSheet = (p: WeekPeriod) => {
    const id = lookup(p);
    return id && sheets().has(id) ? id : null;
  };

  return {
    ready, session, position, period, title, close, toggle, toggleCurrent, calendarSheet,
    hasSheet: (week: NodeId) => sheets().has(week),
    currentHasSheet: () => !!calendarSheet(current(today())),
    currentIsOpen: () => session()?.week === lookup(current(today())),
    portals: (week: NodeId) => sheets().get(week)?.portals ?? [],
    backlinks: (id: NodeId) => {
      o.docVersion();
      return visible(id) ? portalIndex().get(o.doc.origin(id)) ?? [] : [];
    },
    openBacklink: ({ week, y }: NotebookBacklink) => {
      const p = period(week);
      if (p && visible(week)) void open(week, p, y);
    },
    portalTitle: ({ target }: NotebookPortal) => {
      o.docVersion();
      return visible(target) ? title(target) : null;
    },
    followPortal: ({ target }: NotebookPortal) => { if (visible(target)) o.jumpToNode(target); },
    addPortal: (week: NodeId, y: number, target: NodeId) => {
      if (target !== o.doc.root && visible(target)) {
        changePortals(week, (portals) => insertPortal(portals, { id: nanoid(), y, target }));
      }
    },
    removePortal: (week: NodeId, portal: NotebookPortal) => changePortals(week, (all) => all.filter((p) => p.id !== portal.id)),
    saveInk: (week: NodeId, change: StrokeChange) => {
      if (!o.readOnly && live(week)) save(storage.saveInk(week, change));
    },
  };
}

export type NotebookState = ReturnType<typeof notebookState>;
