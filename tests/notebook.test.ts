import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { isoWeek } from '../src/model/calendar';
import { erases, inkPoint, insertPortal, normalizePortals, makeStroke, NotebookInk, tilesFor, type NotebookSheet, type WeekPeriod } from '../src/model/notebook';
import { openDb, putMeta, getMeta, request } from '../src/persist/db';
import { NotebookStorage } from '../src/persist/notebook';
import { Persistence } from '../src/persist/idb';
import { encryptedCodec, plainCodec } from '../src/persist/codec';
import { deviceKey, isEncrypted } from '../src/sync/crypto';

const period: WeekPeriod = { kind: 'week', y: 2026, m: 12, w: isoWeek(2026, 12, 4) };
const sampleStroke = makeStroke('stroke-1', 'pen', [[12, 1018, 2], [40, 1031, 3]], 1);
const emptySheet: NotebookSheet = { week: 'original-week', period, portals: [] };

describe('notebook ink', () => {
  it('uses pressure and speed to shape the pen, tracks fast strokes closely, and keeps marker width fixed', () => {
    const first = { x: 0, y: 0, time: 0, pressure: 0.3 };
    const start = inkPoint(first, 'pen');
    const slow = inkPoint({ x: 2, y: 0, time: 20, pressure: 0.2 }, 'pen', start, first);
    const light = inkPoint({ x: 10, y: 0, time: 20, pressure: 0.2 }, 'pen', start, first);
    const heavy = inkPoint({ x: 10, y: 0, time: 20, pressure: 0.8 }, 'pen', start, first);
    const fast = inkPoint({ x: 40, y: 0, time: 20, pressure: 0.8 }, 'pen', start, first);
    expect(light[0]).toBeCloseTo(8);
    expect(fast[0] / 40).toBeGreaterThan(slow[0] / 2);
    expect(heavy[2]).toBeGreaterThan(light[2]);
    expect(fast[2]).toBeLessThan(heavy[2]);
    expect(inkPoint({ x: 1, y: 2, time: 1, pressure: 0.8 }, 'yellow')[2])
      .toBe(inkPoint({ x: 7, y: 2, time: 8, pressure: 0.1 }, 'yellow')[2]);
  });

  it('uses the actual movement to size a stroke, even when the displayed point lags behind', () => {
    const sample = { x: 30, y: 5, time: 16, pressure: 0.6 };
    const last = { ...sample, x: 29, time: 8 };
    const steady = inkPoint(sample, 'pen', [29, 5, 1], last);
    const lagged = inkPoint(sample, 'pen', [20, 5, 1], last);
    expect(steady[2]).toBe(lagged[2]);
  });

  it('routes a stroke across both tiles and keeps one overscan tile at each edge', () => {
    expect(tilesFor(0, 575, 1)).toEqual([0, 1]);
    expect(tilesFor(4096, 5200, 1)).toEqual([3, 4, 5, 6]);
    expect(sampleStroke).toMatchObject({ minY: 1016, maxY: 1034 });
    const ink = new NotebookInk([sampleStroke]);
    expect(ink.at(0)).toEqual([sampleStroke]);
    expect(ink.at(1)).toEqual([sampleStroke]);
    expect(ink.at(2)).toEqual([]);
  });

  it('erases an entire crossing stroke and restores its stacking order on undo', () => {
    expect(erases(sampleStroke, [0, 1026, 2], [60, 1026, 2])).toBe(true);
    expect(erases(sampleStroke, [0, 1045, 2], [60, 1045, 2])).toBe(false);
    const upper = makeStroke('mark', 'green', [[12, 1026, 5]], 2);
    const ink = new NotebookInk([sampleStroke, upper]);
    ink.commit({ add: [], remove: [sampleStroke] });
    expect(ink.at(1)).toEqual([upper]);
    expect(ink.undo()).toEqual({ add: [sampleStroke], remove: [] });
    expect(ink.at(1)).toEqual([sampleStroke, upper]);
    ink.redo();
    expect(ink.at(0)).not.toContain(sampleStroke);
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
