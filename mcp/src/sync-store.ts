import { readFileSync, rmSync } from 'node:fs';
import { clock } from '../../src/model/clock';
import { invert, type Doc, type DocListener } from '../../src/model/doc';
import { applyMerged } from '../../src/model/merge';
import type { Op } from '../../src/model/types';
import { coalesce, deserialize, serialize } from '../../src/persist/serialize';
import { GoneError, HttpError, httpTransport, type Transport } from '../../src/sync/client';
import {
  dataKey, decryptWith, deriveKek, encryptWith, openKeyslot, tokenFromKek, type Encrypted,
} from '../../src/sync/crypto';
import { fromBase64, fromUtf8, sha256, toBase64, utf8 } from '../../src/sync/encoding';
import { FORMAT, openSnapshot } from '../../src/sync/engine';
import { cachePathFor, writeFileAtomicSecure, type ListikConfig } from './config';

interface BatchBody {
  device: string;
  f?: number;
  id?: string;
  prev: string;
  ops: Op[];
}

interface CacheFile {
  v: 1;
  dek: string;
  token: string;
  device: string;
  head: number;
  headHash: string;
  snapshotSeq: number;
  snapshot: string;
}

const MAX_PUSH_RETRIES = 5;
const OUTDATED_MSG = 'A newer version of Listik wrote to the sync log; update listik-mcp-server before syncing.';

const opsAad = (docId: string, seq: number) => `listik|${docId}|ops|${seq}`;

const pack = (e: Encrypted): Uint8Array => {
  const out = new Uint8Array(e.iv.length + e.ct.length);
  out.set(e.iv);
  out.set(e.ct, e.iv.length);
  return out;
};

const unpack = (b: Uint8Array): Encrypted => ({ enc: 1, iv: b.subarray(0, 12), ct: b.subarray(12) });

const randomBase64 = (bytes: number): string => toBase64(crypto.getRandomValues(new Uint8Array(bytes)));

export interface ListikStoreOptions {
  /** Directory for local decrypted cache (mode 0600). Pass null to disable caching. */
  cacheDir?: string | null;
  /** Custom fetch implementation for tests. */
  fetchFn?: typeof fetch;
}

export interface StoreMeta {
  server: string;
  docId: string;
  head: number;
  snapshotSeq: number;
}

/**
 * Headless sync client for Listik, fully compatible with `src/sync/engine.ts`
 * and `server/index.js`. Holds one Doc in memory, caches decrypted state on
 * disk (mode 0600) to avoid repeated Argon2id derivations, and serializes all
 * reads and mutations through a promise mutex.
 */
export class ListikStore {
  private readonly config: ListikConfig;
  private readonly cachePath: string | null;
  private readonly fetchFn?: typeof fetch;

  private doc: Doc | null = null;
  private key: CryptoKey | null = null;
  private dek: Uint8Array | null = null;
  private token: string | null = null;
  private transport: Transport | null = null;
  private head = 0;
  private headHash = '';
  private device = randomBase64(9);
  private snapshotSeq = -1;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(config: ListikConfig, options: ListikStoreOptions = {}) {
    this.config = config;
    this.cachePath = options.cacheDir === null ? null : cachePathFor(config, options.cacheDir);
    this.fetchFn = options.fetchFn;
  }

  get meta(): StoreMeta {
    return {
      server: this.config.server,
      docId: this.config.docId,
      head: this.head,
      snapshotSeq: this.snapshotSeq,
    };
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.catch(() => {});
    return run;
  }

  private makeTransport(token: string): Transport {
    return httpTransport(this.config.server, this.config.docId, token, this.fetchFn);
  }

  private loadCache(): boolean {
    if (!this.cachePath) return false;
    try {
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as CacheFile;
      if (raw.v !== 1 || typeof raw.dek !== 'string' || typeof raw.token !== 'string' || typeof raw.snapshot !== 'string') {
        return false;
      }
      this.doc = deserialize(raw.snapshot);
      this.dek = fromBase64(raw.dek);
      this.token = raw.token;
      this.device = typeof raw.device === 'string' && raw.device ? raw.device : randomBase64(9);
      this.head = raw.head;
      this.headHash = raw.headHash;
      this.snapshotSeq = raw.snapshotSeq;
      this.transport = this.makeTransport(raw.token);
      return true;
    } catch {
      return false;
    }
  }

  private saveCache(): void {
    if (!this.cachePath || !this.doc || !this.dek || !this.token) return;
    const record: CacheFile = {
      v: 1,
      dek: toBase64(this.dek),
      token: this.token,
      device: this.device,
      head: this.head,
      headHash: this.headHash,
      snapshotSeq: this.snapshotSeq,
      snapshot: serialize(this.doc),
    };
    writeFileAtomicSecure(this.cachePath, JSON.stringify(record));
  }

  private clearCache(): void {
    if (!this.cachePath) return;
    try {
      rmSync(this.cachePath, { force: true });
    } catch {
      // Ignore missing cache file.
    }
  }

  private async authenticate(): Promise<void> {
    const { docId, passphrase } = this.config;
    const kek = await deriveKek(passphrase, docId);
    const token = await tokenFromKek(kek);
    const transport = this.makeTransport(token);
    let keyslot;
    try {
      keyslot = await transport.getKeyslot();
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) {
        throw new Error('Sync server rate-limited authentication attempts. Wait a few minutes and try again.');
      }
      if (e instanceof HttpError && (e.status === 401 || e.status === 404)) {
        throw new Error('Document with this docId and passphrase was not found on the sync server.');
      }
      throw e;
    }
    const { dek } = await openKeyslot(passphrase, docId, keyslot);
    this.dek = dek;
    this.token = token;
    this.key = await dataKey(dek);
    this.transport = transport;
    if (!this.device) this.device = randomBase64(9);
  }

  private async bootstrapFromSnapshot(): Promise<void> {
    if (!this.transport || !this.key) throw new Error('ListikStore is not authenticated');
    const snap = await this.transport.getSnapshot();
    if (!snap) throw new Error('No snapshot exists for this document on the sync server yet.');
    const body = await openSnapshot(this.key, this.config.docId, snap.seq, snap.bytes);
    this.doc = deserialize(body.snapshot);
    this.head = snap.seq;
    this.headHash = body.hash;
    this.snapshotSeq = snap.seq;
  }

  private async ensureConnected(): Promise<void> {
    if (this.doc && this.key && this.transport) return;
    if (this.loadCache() && this.dek) {
      this.key = await dataKey(this.dek);
      return;
    }
    await this.authenticate();
    await this.bootstrapFromSnapshot();
    this.saveCache();
  }

  private async reconnectFresh(): Promise<void> {
    this.clearCache();
    this.doc = null;
    this.key = null;
    this.dek = null;
    this.token = null;
    this.transport = null;
    await this.authenticate();
    await this.bootstrapFromSnapshot();
    this.saveCache();
  }

  /** Connects (or refreshes cache) and pulls all remote ops up to server head. */
  connect(): Promise<StoreMeta> {
    return this.enqueue(async () => {
      await this.ensureConnected();
      await this.pull();
      return this.meta;
    });
  }

  /** Pulls every batch after `this.head`; returns count of newly applied batches. */
  private async pull(allowReauth = true): Promise<number> {
    if (!this.transport || !this.key || !this.doc) {
      throw new Error('ListikStore is not connected');
    }
    let pulled = 0;
    let rebootstrapped = false;

    for (;;) {
      let page;
      try {
        page = await this.transport.getOps(this.head);
      } catch (e) {
        if (e instanceof GoneError) {
          await this.bootstrapFromSnapshot();
          rebootstrapped = true;
          continue;
        }
        if (e instanceof HttpError && e.status === 401 && allowReauth) {
          await this.reconnectFresh();
          return this.pull(false);
        }
        if (e instanceof HttpError && e.status === 401) {
          throw new Error('Authentication failed (401). The passphrase may have changed on another device.');
        }
        throw e;
      }

      if (page.head < this.head) {
        // Server was restored from an older backup; re-bootstrap from its current snapshot.
        await this.bootstrapFromSnapshot();
        rebootstrapped = true;
        continue;
      }

      if (!page.batches.length) break;

      let prev = this.headHash;
      const decoded: { seq: number; body: BatchBody; hash: string }[] = [];
      for (const b of page.batches) {
        const bytes = fromBase64(b.body);
        let body: BatchBody | null = null;
        try {
          body = JSON.parse(
            fromUtf8(await decryptWith(this.key, unpack(bytes), opsAad(this.config.docId, b.seq))),
          ) as BatchBody;
        } catch {
          // Handled below.
        }
        if (!body || body.prev !== prev) {
          throw new Error(`Batch ${b.seq} rejected: ${body ? 'hash chain broken' : 'cannot decrypt'}`);
        }
        if ((body.f ?? 1) > FORMAT) {
          throw new Error(OUTDATED_MSG);
        }
        prev = await sha256(bytes);
        decoded.push({ seq: b.seq, body, hash: prev });
      }

      const ops: Op[] = [];
      for (const d of decoded) {
        for (const op of d.body.ops) {
          if ('at' in op && op.at !== undefined) clock.observe(op.at);
          ops.push(op);
        }
      }

      if (ops.length) {
        this.doc.transact(() => {
          for (const op of ops) applyMerged(this.doc!, op);
        });
      }

      const last = decoded[decoded.length - 1];
      this.head = last.seq;
      this.headHash = last.hash;
      pulled += decoded.length;

      if (last.seq >= page.head) break;
    }

    if (pulled > 0 || rebootstrapped) this.saveCache();
    return pulled;
  }

  /** Pulls latest remote changes and runs a read-only callback against the live Doc. */
  read<T>(fn: (doc: Doc, meta: StoreMeta) => T): Promise<T> {
    return this.enqueue(async () => {
      await this.ensureConnected();
      await this.pull();
      return fn(this.doc!, this.meta);
    });
  }

  /**
   * Pulls latest changes, runs `fn(doc)` in a transaction, encrypts and pushes
   * the resulting ops with compare-and-append, rebasing on 409 conflicts.
   */
  mutate<T>(fn: (doc: Doc) => T): Promise<{ result: T; head: number; opsCount: number }> {
    return this.enqueue(async () => {
      await this.ensureConnected();
      await this.pull();
      const doc = this.doc!;

      const collected: Op[] = [];
      const listener: DocListener = {
        commit(ops) {
          for (const op of ops) collected.push(op);
        },
      };

      let result!: T;
      const unsubscribe = doc.subscribe(listener);
      try {
        doc.transact(() => {
          result = fn(doc);
        });
      } finally {
        unsubscribe();
      }

      const ops = coalesce(collected.filter((op) => op.t !== 'setCollapsed'));
      if (!ops.length) {
        return { result, head: this.head, opsCount: 0 };
      }

      const rollback = () => {
        doc.transact(() => {
          for (let i = ops.length - 1; i >= 0; i--) applyMerged(doc, invert(ops[i]));
        });
      };

      for (let attempt = 0; attempt < MAX_PUSH_RETRIES; attempt++) {
        const seq = this.head + 1;
        const body: BatchBody = {
          device: this.device,
          f: FORMAT,
          id: randomBase64(12),
          prev: this.headHash,
          ops,
        };
        const bytes = pack(
          await encryptWith(this.key!, utf8(JSON.stringify(body)), opsAad(this.config.docId, seq)),
        );
        let res;
        try {
          res = await this.transport!.postOps(this.head, toBase64(bytes));
        } catch (e) {
          rollback();
          throw e;
        }

        if ('seq' in res) {
          this.head = res.seq;
          this.headHash = await sha256(bytes);
          this.saveCache();
          return { result, head: this.head, opsCount: ops.length };
        }

        // Conflict (409): undo our local ops, pull remote ops, reapply ours via merge layer, retry.
        rollback();
        await this.pull();
        doc.transact(() => {
          for (const op of ops) applyMerged(doc, op);
        });
      }

      rollback();
      throw new Error(`Failed to push changes after ${MAX_PUSH_RETRIES} conflict retries.`);
    });
  }
}
