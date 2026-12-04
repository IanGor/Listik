import type { NotebookSheet, Stroke, StrokeChange } from '../model/notebook';
import type { NodeId } from '../model/types';
import { decryptWith, encryptWith, isEncrypted } from '../sync/crypto';
import { fromUtf8, utf8 } from '../sync/encoding';
import { LockedError } from './codec';
import { done, openDb, request } from './db';

const STORE = 'notebooks';
const sheetKey = (week: NodeId) => ['sheet', week];
const strokeKey = (week: NodeId, id: string) => ['stroke', week, id];
const group = (...key: string[]) => IDBKeyRange.bound(key, [...key, []], false, true);
const context = (key: IDBValidKey) => `listik|local|notebook|${JSON.stringify(key)}`;
type RecordValue = NotebookSheet | Stroke;

async function decode<T extends RecordValue>(raw: unknown, key: IDBValidKey, cryptoKey?: CryptoKey): Promise<T> {
  if (!isEncrypted(raw)) return raw as T;
  if (!cryptoKey) throw new LockedError();
  return JSON.parse(fromUtf8(await decryptWith(cryptoKey, raw, context(key)))) as T;
}

function encode(value: RecordValue, key: IDBValidKey, cryptoKey?: CryptoKey) {
  return cryptoKey ? encryptWith(cryptoKey, utf8(JSON.stringify(value)), context(key)) : value;
}

export class NotebookStorage {
  private db?: Promise<IDBDatabase>;
  private writes = Promise.resolve();
  private readonly memorySheets = new Map<NodeId, NotebookSheet>();
  private readonly memoryStrokes = new Map<NodeId, Map<string, Stroke>>();
  private readonly name: string;
  private key?: CryptoKey;

  constructor(name: string, key?: CryptoKey) {
    this.name = name;
    this.key = key;
  }

  close(): void {
    void this.writes.then(() => this.db?.then((db) => db.close(), () => undefined));
  }

  private open() { return this.db ??= openDb(this.name); }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes.then(operation);
    this.writes = next.then(() => undefined, () => undefined);
    return next;
  }

  private async records<T extends RecordValue>(range: IDBKeyRange): Promise<T[]> {
    await this.writes;
    const db = await this.open();
    const key = this.key;
    const store = db.transaction(STORE).objectStore(STORE);
    const [keys, values] = await Promise.all([request(store.getAllKeys(range)), request(store.getAll(range))]);
    return Promise.all(values.map((value, i) => decode<T>(value, keys[i], key)));
  }

  async sheets(): Promise<NotebookSheet[]> {
    if (!this.name) return [...this.memorySheets.values()];
    return this.records<NotebookSheet>(group('sheet'));
  }

  async strokes(week: NodeId): Promise<Stroke[]> {
    if (!this.name) return [...this.memoryStrokes.get(week)?.values() ?? []];
    return this.records<Stroke>(group('stroke', week));
  }

  async ensureSheet(sheet: NotebookSheet): Promise<NotebookSheet> {
    if (!this.name) {
      const current = this.memorySheets.get(sheet.week) ?? sheet;
      this.memorySheets.set(sheet.week, current);
      return current;
    }
    return this.write(async () => {
      const db = await this.open();
      const key = sheetKey(sheet.week);
      const cryptoKey = this.key;
      const record = await encode(sheet, key, cryptoKey);
      const tx = db.transaction(STORE, 'readwrite');
      const finished = done(tx);
      const store = tx.objectStore(STORE);
      const current = await request(store.get(key));
      if (current === undefined) store.add(record, key);
      await finished;
      return current === undefined ? sheet : decode<NotebookSheet>(current, key, cryptoKey);
    });
  }

  async savePortals(sheet: NotebookSheet): Promise<void> {
    if (!this.name) {
      this.memorySheets.set(sheet.week, sheet);
      return;
    }
    return this.write(async () => {
      const db = await this.open();
      const key = sheetKey(sheet.week);
      const record = await encode(sheet, key, this.key);
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record, key);
      await done(tx);
    });
  }

  async saveInk(week: NodeId, change: StrokeChange): Promise<void> {
    if (!this.name) {
      const strokes = this.memoryStrokes.get(week) ?? new Map<string, Stroke>();
      for (const stroke of change.remove) strokes.delete(stroke.id);
      for (const stroke of change.add) strokes.set(stroke.id, stroke);
      this.memoryStrokes.set(week, strokes);
      return;
    }
    return this.write(async () => {
      const db = await this.open();
      const added = await Promise.all(change.add.map(async (stroke) => {
        const key = strokeKey(week, stroke.id);
        return { key, record: await encode(stroke, key, this.key) };
      }));
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const stroke of change.remove) store.delete(strokeKey(week, stroke.id));
      for (const { key, record } of added) store.put(record, key);
      await done(tx);
    });
  }

  /** Notebook records follow the document's local encryption even though sync does not transport them. */
  async rekey(key?: CryptoKey): Promise<void> {
    if (!this.name) return;
    return this.write(async () => {
      const db = await this.open();
      const before = db.transaction(STORE).objectStore(STORE);
      const [keys, values] = await Promise.all([request(before.getAllKeys()), request(before.getAll())]);
      const records = await Promise.all(values.map(async (raw, i) => {
        const id = keys[i];
        return encode(await decode(raw, id, this.key), id, key);
      }));
      const tx = db.transaction(STORE, 'readwrite');
      const after = tx.objectStore(STORE);
      records.forEach((value, i) => after.put(value, keys[i]));
      await done(tx);
      this.key = key;
    });
  }
}
