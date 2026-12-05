import type { NodeId } from '../model/types';
import type { NotebookBundle, NotebookStorage } from '../persist/notebook';
import { HttpError, type NotebookRemote, type Transport } from './client';
import { decryptWith, encryptWith } from './crypto';
import { fromUtf8, gunzip, gzip, utf8 } from './encoding';

const aad = (docId: string, week: NodeId) => `listik|${docId}|notebook|${week}`;
const DEBOUNCE_MS = 1500;
const RETRY_MS = 5000;

export async function sealNotebook(key: CryptoKey, docId: string, bundle: NotebookBundle): Promise<Uint8Array> {
  const packed = await gzip(utf8(JSON.stringify({ v: 1, ...bundle })));
  const { iv, ct } = await encryptWith(key, packed, aad(docId, bundle.sheet.week));
  const bytes = new Uint8Array(iv.length + ct.length);
  bytes.set(iv);
  bytes.set(ct, iv.length);
  return bytes;
}

export async function openNotebook(key: CryptoKey, docId: string, week: NodeId, bytes: Uint8Array): Promise<NotebookBundle> {
  const plain = await gunzip(await decryptWith(key, { enc: 1, iv: bytes.subarray(0, 12), ct: bytes.subarray(12) }, aad(docId, week)));
  const body = JSON.parse(fromUtf8(plain)) as NotebookBundle & { v: number };
  if (body.v !== 1 || body.sheet?.week !== week || body.sheet.period?.kind !== 'week'
    || !Array.isArray(body.strokes) || !Array.isArray(body.sheet.portals)) throw new Error('Invalid notebook data');
  return { sheet: body.sheet, strokes: body.strokes };
}

export class NotebookSync {
  private unsubscribe?: () => void;
  private readonly timers = new Map<NodeId, ReturnType<typeof setTimeout>>();
  private chain = Promise.resolve();
  private index?: Promise<void>;
  private retryIndex?: ReturnType<typeof setTimeout>;
  private readonly storage: NotebookStorage;
  private readonly transport: Transport;
  private readonly key: CryptoKey;
  private readonly docId: string;
  private readonly onRefused: () => void;

  constructor(storage: NotebookStorage, transport: Transport, key: CryptoKey, docId: string, onRefused: () => void) {
    this.storage = storage;
    this.transport = transport;
    this.key = key;
    this.docId = docId;
    this.onRefused = onRefused;
  }

  private active(): boolean { return this.unsubscribe !== undefined; }

  start(): void {
    this.unsubscribe ??= this.storage.onLocalChange((week) => this.schedule(week, DEBOUNCE_MS));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    clearTimeout(this.retryIndex);
    this.retryIndex = undefined;
  }

  refreshAll(): Promise<void> {
    clearTimeout(this.retryIndex);
    this.retryIndex = undefined;
    this.index ??= this.run(async () => {
      const remote = new Map((await this.transport.listNotebooks()).map((entry) => [entry.weekId, entry]));
      const local = await this.storage.weeks();
      const weeks = new Set([...remote.keys(), ...local]);
      for (const week of weeks) {
        if (!this.active()) return;
        try {
          await this.exchange(week, remote.get(week) ?? null);
        } catch (error) {
          this.failed(error, week);
        }
      }
    }).catch((error) => this.failed(error)).finally(() => { this.index = undefined; });
    return this.index;
  }

  refresh(week: NodeId): Promise<void> {
    return this.run(() => this.exchange(week)).catch((error) => this.failed(error, week));
  }

  private schedule(week: NodeId, delay: number): void {
    if (!this.active()) return;
    clearTimeout(this.timers.get(week));
    this.timers.set(week, setTimeout(() => {
      this.timers.delete(week);
      void this.refresh(week);
    }, delay));
  }

  private run(exchange: () => Promise<void>): Promise<void> {
    const next = this.chain.then(async () => { if (this.active()) await exchange(); });
    this.chain = next.catch(() => {});
    return next;
  }

  private failed(error: unknown, week?: NodeId): void {
    if (!this.active()) return;
    if (error instanceof HttpError && error.status === 401) {
      this.onRefused();
      return;
    }
    // Older servers have no notebook index. Their tree sync can continue normally.
    if (error instanceof HttpError && error.status === 404) return;
    if (!(error instanceof TypeError)) console.error('Notebook sync failed', error);
    if (week && !this.timers.has(week)) this.schedule(week, RETRY_MS);
    if (!week) this.retryIndex ??= setTimeout(() => { void this.refreshAll(); }, RETRY_MS);
  }

  private async exchange(week: NodeId, known?: NotebookRemote | null): Promise<void> {
    for (let attempt = 0; attempt < 4 && this.active(); attempt++) {
      const status = await this.storage.syncStatus(week, this.docId);
      let etag = known?.etag ?? null;
      let remote: NotebookBundle | null | undefined;
      if (known === undefined || status?.etag !== etag) {
        const response = known === null && !status?.etag ? null : await this.transport.getNotebook(week, status?.etag);
        if (response === 'unchanged') {
          etag = status?.etag ?? null;
        } else {
          etag = response?.etag ?? null;
          if (status?.etag !== etag) remote = response ? await openNotebook(this.key, this.docId, week, response.bytes) : null;
        }
      }
      if (!this.active() || (remote === undefined && !status?.dirty)) return;
      const prepared = await this.storage.prepareSync(week, this.docId, remote, etag);
      if (!prepared || !this.active()) return;
      const bytes = await sealNotebook(this.key, this.docId, prepared.bundle);
      if (!this.active()) return;
      const saved = await this.transport.putNotebook(week, etag, bytes);
      if (saved) {
        if (this.active()) await this.storage.acknowledgeSync(week, this.docId, saved.etag, prepared.revision);
        return;
      }
      known = undefined; // Another writer won the compare-and-set. Fetch and merge its version.
    }
    if (this.active() && !this.timers.has(week)) this.schedule(week, DEBOUNCE_MS);
  }
}
