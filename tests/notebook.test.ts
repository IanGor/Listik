import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { isoWeek } from '../src/model/calendar';
import {
  buildNotebookToc, erases, inkPoint, insertPortal, normalizePortals, makeStroke,
  NOTEBOOK_COLUMN_RIGHT, NOTEBOOK_MARGIN, NotebookInk, PORTAL_SCREEN_GAP, resolvePortalTops, smoothStrokePoints, tilesFor, tilesForX,
  type NotebookSheet, type Stroke, type WeekPeriod,
} from '../src/model/notebook';
import { openDb, putMeta, getMeta, request } from '../src/persist/db';
import { NotebookStorage } from '../src/persist/notebook';
import { Persistence } from '../src/persist/idb';
import { encryptedCodec, plainCodec } from '../src/persist/codec';
import { deviceKey, isEncrypted } from '../src/sync/crypto';

const period: WeekPeriod = { kind: 'week', y: 2026, m: 12, w: isoWeek(2026, 12, 4) };
const sampleStroke = makeStroke('stroke-1', 'pen', [[12, 1018, 2], [40, 1031, 3]], 1);
const emptySheet: NotebookSheet = { week: 'original-week', period, portals: [] };

describe('notebook ink', () => {
  it('smooths coordinates and modulates pen width gently by pressure and speed while keeping marker fixed', () => {
    const first = { x: 0, y: 0, time: 0, pressure: 0.3 };
    const start = inkPoint(first, 'pen');
    expect(start[0]).toBe(0);
    expect(start[1]).toBe(0);

    const light = inkPoint({ x: 10, y: 4, time: 20, pressure: 0.2 }, 'pen', start, first);
    const heavy = inkPoint({ x: 10, y: 4, time: 20, pressure: 0.85 }, 'pen', start, first);
    const fast = inkPoint({ x: 40, y: 8, time: 20, pressure: 0.85 }, 'pen', start, first);
    expect(light[0]).toBeGreaterThan(0);
    expect(light[0]).toBeLessThan(10);
    expect(heavy[2]).toBeGreaterThan(light[2]);
    expect(fast[2]).toBeLessThan(heavy[2]);

    const raw: [number, number, number][] = [
      [0, 0, 1.4], [10, 2, 1.5], [20, 0, 1.6], [30, 2, 1.5], [40, 0, 1.4],
    ];
    const smoothed = smoothStrokePoints(raw, 'pen');
    expect(smoothed[0]).toEqual(raw[0]);
    expect(smoothed.at(-1)).toEqual(raw.at(-1));
    expect(smoothed[2][1]).toBeGreaterThan(0);

    // Sharp corners stay anchored.
    const corner: [number, number, number][] = [[0, 0, 1.5], [10, 0, 1.5], [20, 0, 1.5], [10, 10, 1.5]];
    expect(smoothStrokePoints(corner, 'pen')[2]).toEqual([20, 0, 1.5]);

    expect(inkPoint({ x: 1, y: 2, time: 1, pressure: 0.8 }, 'yellow')[2])
      .toBe(inkPoint({ x: 7, y: 2, time: 8, pressure: 0.1 }, 'yellow')[2]);
    expect(inkPoint({ x: 1, y: 2, time: 1, pressure: 0.5 }, 'yellow')[2]).toBeGreaterThan(start[2] * 5);
  });

  it('routes strokes across 2D tiles including negative X and legacy strokes without minX/maxX', () => {
    expect(tilesFor(0, 575, 1)).toEqual([0, 1]);
    expect(tilesFor(4096, 5200, 1)).toEqual([3, 4, 5, 6]);
    expect(tilesForX(-120, 1100, 0)).toEqual([-1, 0, 1]);
    expect(NOTEBOOK_MARGIN).toBe(112);
    expect(NOTEBOOK_COLUMN_RIGHT).toBeLessThan(834); // Fits 11" iPad Pro M4 portrait width (834 CSS px)
    expect(sampleStroke).toMatchObject({ minX: 10, maxX: 43, minY: 1016, maxY: 1034 });

    const crossingX = makeStroke('cross-x', 'pen', [[-30, 50, 2], [20, 50, 2]], 2);
    const legacy = { id: 'legacy', ink: 'pen', order: 3, points: [[1050, 60, 2]], minY: 58, maxY: 62 } as Stroke;
    const ink = new NotebookInk([sampleStroke, crossingX, legacy]);
    expect(ink.has(0, 0)).toBe(true);
    expect(ink.has(-1, 0)).toBe(true);
    expect(ink.has(1, 0)).toBe(true);
    expect(ink.has(0, 2)).toBe(false);
    expect(ink.at(-1, 0)).toEqual([crossingX]);
    expect(ink.at(0, 0)).toEqual([sampleStroke, crossingX]);
    expect(ink.at(0, 1)).toEqual([sampleStroke]);
    expect(ink.at(1, 0)).toEqual([legacy]);
    expect(ink.at(0, 2)).toEqual([]);
  });

  it('erases an entire crossing stroke and restores its stacking order on undo', () => {
    expect(erases(sampleStroke, [0, 1026, 2], [60, 1026, 2])).toBe(true);
    expect(erases(sampleStroke, [0, 1045, 2], [60, 1045, 2])).toBe(false);
    const upper = makeStroke('mark', 'green', [[12, 1026, 5]], 2);
    const ink = new NotebookInk([sampleStroke, upper]);
    ink.commit({ add: [], remove: [sampleStroke] });
    expect(ink.at(0, 1)).toEqual([upper]);
    expect(ink.undo()).toEqual({ add: [sampleStroke], remove: [] });
    expect(ink.at(0, 1)).toEqual([sampleStroke, upper]);
    ink.redo();
    expect(ink.at(0, 0)).not.toContain(sampleStroke);
    ink.undo();
    ink.commit({ add: [makeStroke('new', 'pen', [[20, 3028, 2]], ink.nextOrder())], remove: [] });
    expect(ink.canRedo).toBe(false);
    expect(ink.end).toBe(3030);
  });
});

it('lays out older overlapping portals and inserts at the nearest free position below the tap', () => {
  const portal = (id: string, y: number) => ({ id, y, target: id });
  const old = [portal('c', 170), portal('a', 100), portal('b', 100), portal('d', 300)];
  const layout = normalizePortals(old);
  expect(layout.map(({ id, y }) => [id, y])).toEqual([['a', 100], ['b', 140], ['c', 180], ['d', 300]]);
  expect(normalizePortals(layout)).toEqual(layout);
  expect(insertPortal(layout, portal('new', 80)).map((p) => p.y)).toEqual([100, 140, 180, 220, 300]);
  expect(insertPortal(layout, portal('new', 60))[0].y).toBe(60);
  expect(insertPortal(layout, portal('new', 0))[0].y).toBe(16);
});

it('resolves screen-space portal tops without overlap for tall wrapped titles and zoomed-out cascades', () => {
  // Well-separated portals stay centered on their anchorY.
  const sparse = resolvePortalTops([
    { id: 'b', anchorY: 200, height: 28 },
    { id: 'a', anchorY: 50, height: 40 },
  ]);
  expect(sparse.get('a')).toBe(30);
  expect(sparse.get('b')).toBe(186);

  // A tall multi-line portal pushes the neighbor below it down by height + gap.
  const tall = resolvePortalTops([
    { id: 'a', anchorY: 100, height: 90 }, // ideal top 55, bottom 145
    { id: 'b', anchorY: 140, height: 28 }, // ideal top 126 -> pushed to 149
  ]);
  expect(tall.get('a')).toBe(55);
  expect(tall.get('b')).toBe(145 + PORTAL_SCREEN_GAP);

  // Tight zoomed-out cascade of 3+ portals never overlaps.
  const cascade = [
    { id: 'p3', anchorY: 36, height: 28 },
    { id: 'p1', anchorY: 20, height: 52 },
    { id: 'p2', anchorY: 28, height: 44 },
    { id: 'p4', anchorY: 28, height: 32 },
  ];
  const resolved = resolvePortalTops(cascade, 4);
  const ordered = [...cascade].sort((a, b) => a.anchorY - b.anchorY || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const curr = ordered[i];
    expect(resolved.get(curr.id)!).toBeGreaterThanOrEqual(resolved.get(prev.id)! + prev.height + 4);
  }
});

it('builds a hierarchical book-style TOC from active portals based on node ancestry', () => {
  // Tree: week -> day1 -> task1; week -> day2; inbox -> note
  const info: Record<string, { title: string; origin: string; ancestors: string[] }> = {
    week: { title: '@w50', origin: 'week', ancestors: ['month', 'year'] },
    day1: { title: '@d08', origin: 'day1', ancestors: ['week', 'month', 'year'] },
    task1: { title: 'Задача 1', origin: 'task1', ancestors: ['day1', 'week', 'month', 'year'] },
    day2: { title: '@d09', origin: 'day2', ancestors: ['week', 'month', 'year'] },
    note: { title: 'Заметка', origin: 'note', ancestors: ['inbox'] },
  };
  // Even if interleaved on the canvas (day1 after note, task1 without day1),
  // children group under their nearest present ancestor while siblings preserve sheet order.
  const portals = [
    { id: 'p1', target: 'week', y: 100 },
    { id: 'p2', target: 'note', y: 200 },
    { id: 'p3', target: 'day2', y: 300 },
    { id: 'p4', target: 'task1', y: 400 },
    { id: 'p5', target: 'day1', y: 500 },
    { id: 'p6', target: 'deleted', y: 600 },
  ];
  const toc = buildNotebookToc(portals, (p) => info[p.target] ?? null);
  expect(toc.map(({ title, depth }) => [title, depth])).toEqual([
    ['@w50', 0],
    ['@d09', 1],
    ['@d08', 1],
    ['Задача 1', 2],
    ['Заметка', 0],
  ]);

  // Transitive nesting: if week is present and day1 is absent, task1 nests directly at depth 1 under week.
  const transitive = buildNotebookToc(
    [{ id: 'a', target: 'week', y: 50 }, { id: 'b', target: 'task1', y: 150 }],
    (p) => info[p.target] ?? null,
  );
  expect(transitive.map(({ title, depth }) => [title, depth])).toEqual([
    ['@w50', 0],
    ['Задача 1', 1],
  ]);
});

describe('notebook storage', () => {
  it('keeps erasures made while an older blob is being uploaded', async () => {
    const storage = new NotebookStorage('notebook-upload-ack');
    await storage.ensureSheet(emptySheet);
    await storage.saveInk(emptySheet.week, { add: [sampleStroke], remove: [] });
    const sent = await storage.prepareSync(emptySheet.week, 'doc', null, null);
    expect(sent?.bundle.strokes).toEqual([sampleStroke]);
    await storage.saveInk(emptySheet.week, { add: [], remove: [sampleStroke] });
    await storage.acknowledgeSync(emptySheet.week, 'doc', 'first-etag', sent!.revision);
    expect(await storage.syncStatus(emptySheet.week, 'doc')).toEqual({ dirty: true, etag: 'first-etag' });
    const next = await storage.prepareSync(emptySheet.week, 'doc', sent!.bundle, 'next-etag');
    expect(next?.bundle.strokes).toEqual([]);
    storage.close();
  });

  it('upgrades an existing document and atomically creates one sheet per stable node ID', async () => {
    const name = 'notebook-upgrade';
    const old = indexedDB.open(name, 1);
    old.onupgradeneeded = () => {
      old.result.createObjectStore('meta');
      old.result.createObjectStore('oplog', { autoIncrement: true });
    };
    const previous = await request(old);
    await putMeta(previous, 'snapshot', 'existing document');
    previous.close();

    const storage = new NotebookStorage(name);
    const other = new NotebookStorage(name);
    const portal = { id: 'portal-1', target: 'target', y: 1657 };
    const alternative = { ...emptySheet, portals: [portal] };
    const [first, second] = await Promise.all([storage.ensureSheet(emptySheet), other.ensureSheet(alternative)]);
    expect(first).toEqual(second);
    expect(await storage.sheets()).toHaveLength(1);
    await storage.savePortals(alternative);
    await storage.saveInk(emptySheet.week, { add: [sampleStroke], remove: [] });
    const db = await openDb(name);
    expect(await getMeta(db, 'snapshot')).toBe('existing document');
    db.close();

    storage.close();
    other.close();
    const reopened = new NotebookStorage(name);
    expect(await reopened.sheets()).toEqual([alternative]);
    expect(await reopened.strokes('new-node-with-same-title')).toEqual([]);
    expect(await reopened.strokes(emptySheet.week)).toEqual([sampleStroke]);
    await reopened.saveInk(emptySheet.week, { add: [], remove: [sampleStroke] });
    await reopened.savePortals(emptySheet);
    expect(await reopened.strokes(emptySheet.week)).toEqual([]);
    expect(await reopened.sheets()).toEqual([emptySheet]);
    reopened.close();
  });

  it('isolates documents even when week IDs match', async () => {
    const first = new NotebookStorage('notebook-first');
    const second = new NotebookStorage('notebook-second');
    await first.ensureSheet(emptySheet);
    await first.saveInk(emptySheet.week, { add: [sampleStroke], remove: [] });
    expect(await second.sheets()).toEqual([]);
    expect(await second.strokes(emptySheet.week)).toEqual([]);
    first.close();
    second.close();
  });
});

it('keeps notebook ink and portals protected when document encryption changes', async () => {
  const name = 'notebook-rekey';
  const { persistence } = await Persistence.open(name);
  const a = await deviceKey();
  const b = await deviceKey();
  const sheet = { ...emptySheet, portals: [{ id: 'secret-portal', target: 'private-target', y: 1200 }] };
  await persistence.notebooks.ensureSheet(sheet);
  const write = persistence.notebooks.saveInk(sheet.week, { add: [sampleStroke], remove: [] });
  await persistence.recode(encryptedCodec(a));
  await write;

  const db = await openDb(name);
  const records = () => request(db.transaction('notebooks').objectStore('notebooks').getAll());
  expect((await records()).map(isEncrypted)).toEqual([true, true]);
  const locked = new NotebookStorage(name);
  await expect(locked.sheets()).rejects.toThrow('needs its key');
  locked.close();

  const opened = new NotebookStorage(name, a);
  expect(await opened.sheets()).toEqual([sheet]);
  expect(await opened.strokes(sheet.week)).toEqual([sampleStroke]);
  await persistence.recode(encryptedCodec(b));
  await expect(opened.sheets()).rejects.toThrow();
  opened.close();

  const rotated = new NotebookStorage(name, b);
  expect(await rotated.sheets()).toEqual([sheet]);
  expect(await rotated.strokes(sheet.week)).toEqual([sampleStroke]);
  rotated.close();
  await persistence.recode(plainCodec);
  expect(await records()).toEqual([sheet, sampleStroke]);
  db.close();
  persistence.close();
});
