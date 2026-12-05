import type { NotebookPortal, NotebookSheet, Stroke, StrokeChange } from '../model/notebook';
import type { NodeId } from '../model/types';
import { decryptWith, encryptWith, isEncrypted } from '../sync/crypto';
import { fromUtf8, utf8 } from '../sync/encoding';
import { LockedError } from './codec';
import { done, openDb, request } from './db';

const STORE = 'notebooks';
const sheetKey = (week: NodeId) => ['sheet', week];
const strokeKey = (week: NodeId, id: string) => ['stroke', week, id];
const syncKey = (week: NodeId) => ['sync', week];
const group = (...key: string[]) => IDBKeyRange.bound(key, [...key, []], false, true);
const context = (key: IDBValidKey) => `listik|local|notebook|${JSON.stringify(key)}`;
type RecordValue = NotebookSheet | Stroke;

export interface NotebookBundle { sheet: NotebookSheet; strokes: Stroke[] }
interface Pending {
  docId: string;
  etag: string | null;
  revision: number;
  created: boolean;
  ink: Map<string, number>;
  portals: Map<string, number>;
}
type RemoteChange = { week: NodeId; sheet?: NotebookSheet; ink: StrokeChange };

const dirty = (pending: Pending) => pending.created || pending.ink.size > 0 || pending.portals.size > 0;

function mergeItems<T extends { id: string }>(remote: T[], local: T[], edits: Map<string, number>): T[] {
  return [...remote.filter(({ id }) => !edits.has(id)), ...local.filter(({ id }) => edits.has(id))];
}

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
  private readonly localChanges = new Set<(week: NodeId) => void>();
  private readonly remoteChanges = new Set<(change: RemoteChange) => void>();

  constructor(name: string, key?: CryptoKey) {
    this.name = name;
    this.key = key;
  }

  close(): void {
    void this.writes.then(() => this.db?.then((db) => db.close(), () => undefined));
  }

  flush(): Promise<void> { return this.writes; }

  onLocalChange(listener: (week: NodeId) => void): () => void {
    this.localChanges.add(listener);
    return () => this.localChanges.delete(listener);
  }

  onRemoteChange(listener: (change: RemoteChange) => void): () => void {
    this.remoteChanges.add(listener);
    return () => this.remoteChanges.delete(listener);
  }

  private changed(week: NodeId): void {
    for (const listener of this.localChanges) listener(week);
  }

  private open() { return this.db ??= openDb(this.name); }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.writes.then(operation);
    this.writes = next.then(() => undefined, () => undefined);
    return next;
  }

  private async records<T extends RecordValue>(range: IDBKeyRange): Promise<T[]> {
    const db = await this.open();
    const key = this.key;
    const store = db.transaction(STORE).objectStore(STORE);
    const [keys, values] = await Promise.all([request(store.getAllKeys(range)), request(store.getAll(range))]);
    return Promise.all(values.map((value, i) => decode<T>(value, keys[i], key)));
  }

  async sheets(): Promise<NotebookSheet[]> {
    if (!this.name) return [...this.memorySheets.values()];
    return this.write(() => this.records<NotebookSheet>(group('sheet')));
  }

  async weeks(): Promise<NodeId[]> {
    await this.writes;
    const db = await this.open();
    const keys = await request(db.transaction(STORE).objectStore(STORE).getAllKeys(group('sheet')));
    return keys.map((key) => (key as string[])[1]);
  }

  async strokes(week: NodeId): Promise<Stroke[]> {
    if (!this.name) return [...this.memoryStrokes.get(week)?.values() ?? []];
    return this.write(() => this.records<Stroke>(group('stroke', week)));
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
      if (current === undefined) this.changed(sheet.week);
      return current === undefined ? sheet : decode<NotebookSheet>(current, key, cryptoKey);
    });
  }

  async savePortals(sheet: NotebookSheet): Promise<void> {
    await this.changePortals(sheet.week, () => sheet.portals);
  }

  async changePortals(week: NodeId, change: (portals: NotebookPortal[]) => NotebookPortal[]): Promise<NotebookSheet | undefined> {
    if (!this.name) {
      const current = this.memorySheets.get(week);
      if (!current) return;
      const sheet = { ...current, portals: change(current.portals) };
      this.memorySheets.set(week, sheet);
      return sheet;
    }
    return this.write(async () => {
      const db = await this.open();
      const key = sheetKey(week);
      const raw = await request(db.transaction(STORE).objectStore(STORE).get(key));
      if (!raw) return;
      const current = await decode<NotebookSheet>(raw, key, this.key);
      const sheet = { ...current, portals: change(current.portals) };
      const ids = new Map(current.portals.map((portal) => [portal.id, portal]));
      const modified = sheet.portals.filter((portal) => {
        const old = ids.get(portal.id);
        ids.delete(portal.id);
        return old?.y !== portal.y || old.target !== portal.target;
      }).map(({ id }) => id);
      modified.push(...ids.keys());
      const record = await encode(sheet, key, this.key);
      const tx = db.transaction(STORE, 'readwrite');
      const finished = done(tx);
      const store = tx.objectStore(STORE);
      store.put(record, key);
      await this.mark(store, week, 'portals', modified);
      await finished;
      this.changed(week);
      return sheet;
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
      const finished = done(tx);
      const store = tx.objectStore(STORE);
      for (const stroke of change.remove) store.delete(strokeKey(week, stroke.id));
      for (const { key, record } of added) store.put(record, key);
      await this.mark(store, week, 'ink', [...change.remove, ...change.add].map(({ id }) => id));
      await finished;
      this.changed(week);
    });
  }

  private async mark(store: IDBObjectStore, week: NodeId, kind: 'ink' | 'portals', ids: string[]): Promise<void> {
    if (!ids.length) return;
    const key = syncKey(week);
    const pending = await request<Pending | undefined>(store.get(key));
    if (!pending) return; // A sheet that has never been synced is uploaded in full.
    const revision = ++pending.revision;
    for (const id of ids) pending[kind].set(id, revision);
    store.put(pending, key);
  }

  async syncStatus(week: NodeId, docId: string): Promise<{ etag: string | null; dirty: boolean } | undefined> {
    await this.writes;
    const db = await this.open();
    const pending = await request<Pending | undefined>(db.transaction(STORE).objectStore(STORE).get(syncKey(week)));
    if (pending?.docId === docId) return { etag: pending.etag, dirty: dirty(pending) };
  }

  /** Applies a remote version, then captures the remaining local edits for a conditional upload. */
  prepareSync(week: NodeId, docId: string, remote: NotebookBundle | null | undefined, etag: string | null): Promise<{ bundle: NotebookBundle; revision: number } | undefined> {
    return this.write(async () => {
      const db = await this.open();
      const store = db.transaction(STORE).objectStore(STORE);
      const sKey = sheetKey(week), pKey = syncKey(week);
      const range = group('stroke', week);
      const [rawSheet, saved, keys, values] = await Promise.all([
        request(store.get(sKey)), request<Pending | undefined>(store.get(pKey)),
        request(store.getAllKeys(range)), request(store.getAll(range)),
      ]);
      const sheet = rawSheet === undefined ? undefined : await decode<NotebookSheet>(rawSheet, sKey, this.key);
      const strokes = await Promise.all(values.map((value, i) => decode<Stroke>(value, keys[i], this.key)));
      const pending: Pending = saved?.docId === docId ? saved : {
        docId, etag: null, revision: 1, created: !!sheet,
        ink: new Map(strokes.map(({ id }) => [id, 1])),
        portals: new Map(sheet?.portals.map(({ id }) => [id, 1])),
      };
      if (remote === undefined) return sheet && dirty(pending) ? { bundle: { sheet, strokes }, revision: pending.revision } : undefined;

      pending.etag = etag;
      if (remote) pending.created = false;
      const base = remote?.sheet ?? (dirty(pending) ? sheet : undefined);
      const next = base && { ...base, portals: mergeItems(remote?.sheet.portals ?? [], sheet?.portals ?? [], pending.portals) };
      const merged = mergeItems(remote?.strokes ?? [], strokes, pending.ink);
      const old = new Set(strokes.map(({ id }) => id));
      const kept = new Set(merged.map(({ id }) => id));
      const ink = { add: merged.filter(({ id }) => !old.has(id)), remove: strokes.filter(({ id }) => !kept.has(id)) };
      const newStrokes = await Promise.all(ink.add.map(async (stroke) => {
        const key = strokeKey(week, stroke.id);
        return { key, record: await encode(stroke, key, this.key) };
      }));
      const record = next && await encode(next, sKey, this.key);
      const tx = db.transaction(STORE, 'readwrite');
      const update = tx.objectStore(STORE);
      if (next) {
        update.put(record, sKey);
        update.put(pending, pKey);
      } else {
        update.delete(sKey);
        update.delete(pKey);
      }
      for (const { id } of ink.remove) update.delete(strokeKey(week, id));
      for (const { key, record } of newStrokes) update.put(record, key);
      await done(tx);
      if (ink.add.length || ink.remove.length || JSON.stringify(sheet) !== JSON.stringify(next)) {
        for (const listener of this.remoteChanges) listener({ week, sheet: next, ink });
      }
      return next && dirty(pending) ? { bundle: { sheet: next, strokes: merged }, revision: pending.revision } : undefined;
    });
  }

  acknowledgeSync(week: NodeId, docId: string, etag: string, revision: number): Promise<void> {
    return this.write(async () => {
      const db = await this.open();
      const tx = db.transaction(STORE, 'readwrite');
      const finished = done(tx);
      const store = tx.objectStore(STORE), key = syncKey(week);
      const pending = await request<Pending | undefined>(store.get(key));
      if (pending?.docId === docId) {
        pending.etag = etag;
        pending.created = false;
        for (const edits of [pending.ink, pending.portals]) {
          for (const [id, edited] of edits) if (edited <= revision) edits.delete(id);
        }
        store.put(pending, key);
      }
      await finished;
    });
  }

  /** Notebook content follows the document's local encryption. */
  async rekey(key?: CryptoKey): Promise<void> {
    if (!this.name) return;
    return this.write(async () => {
      const db = await this.open();
      const before = db.transaction(STORE).objectStore(STORE);
      const [keys, values] = await Promise.all([request(before.getAllKeys()), request(before.getAll())]);
      const records = await Promise.all(values.map(async (raw, i) => {
        const id = keys[i];
        if (Array.isArray(id) && id[0] === 'sync') return raw;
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
