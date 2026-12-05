#!/usr/bin/env node
/**
 * Listik sync server: a dumb, ordered log of encrypted batches per document,
 * plus the latest encrypted snapshot and the key slot. It never sees a key,
 * a passphrase or any plaintext. Node 20+, no dependencies, files on disk.
 *
 *   LISTIK_DATA      data directory (default ./data)
 *   LISTIK_HOST      bind address (default 127.0.0.1; put TLS in front)
 *   LISTIK_PORT      port (default 8787)
 *   LISTIK_ORIGINS   allowed browser origins, comma-separated, or "*"
 *   LISTIK_RETENTION days to keep batches already folded into a snapshot (default 30)
 *   LISTIK_ALLOW_DELETE "1" lets DELETE remove a document (off otherwise: the app never deletes one)
 *   LISTIK_ALLOW_CREATE "1" accepts new documents; anything else (and unset) refuses them. Set it to create
 *                    yours, then take it away (read per request; with systemd edit sync.env and restart)
 *
 * Failed authentications and probes of unknown documents are rate-limited per address.
 *
 * API (all under /docs/:id, Authorization: Bearer <token>):
 *   PUT    keyslot            create the document (first token wins) or rotate the token
 *   GET    keyslot
 *   GET    ops?after=N        {head, snapshot, batches:[{seq, body}]}; 410 if N is before what is kept
 *   POST   ops                {parent, body}: append after `parent` → 201 {seq}, or 409 {head}
 *   GET    events             stream: "head: N" lines on connect and on every append
 *   PUT    snapshot           X-Seq: the sequence it covers; body: the encrypted snapshot
 *   GET    snapshot           the latest, X-Seq in the header
 *   GET    notebooks          list notebook revisions and sizes
 *   GET/PUT/DELETE notebooks/:weekId   encrypted weekly sheet, with ETag preconditions
 *   DELETE                    remove the document (only with LISTIK_ALLOW_DELETE=1)
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, open, readFile, readdir, rename, rm, stat, truncate } from 'node:fs/promises';
import { join } from 'node:path';

const DATA = process.env.LISTIK_DATA ?? './data';
const HOST = process.env.LISTIK_HOST ?? '127.0.0.1';
const PORT = Number(process.env.LISTIK_PORT ?? 8787);
const ORIGINS = (process.env.LISTIK_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const RETENTION_MS = Number(process.env.LISTIK_RETENTION ?? 30) * 86_400_000;
const MAX_OPS_BODY = 8 * 1024 * 1024;
const MAX_SNAPSHOT = 256 * 1024 * 1024;
const PAGE = 1000;
/** Failed authentications (or probes of unknown documents) per address before it is told to wait. */
const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 10 * 60_000;

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const hash = (s) => createHash('sha256').update(s).digest('hex');

/**
 * Writes a file whole or not at all: a temporary file, flushed to the disk,
 * renamed over the old one, and the directory flushed so the rename lasts
 * a power cut. A crash midway leaves the previous version.
 */
async function writeAtomic(path, data) {
  const tmp = `${path}.tmp`;
  const fh = await open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await rename(tmp, path);
  await syncDir(join(path, '..'));
}

async function syncDir(dir) {
  try {
    const fh = await open(dir, 'r');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch {
    // Not every platform flushes a directory; the file itself is on disk.
  }
}

/**
 * Appends a line to the log, flushed before the answer goes out; resolves to
 * the file's size before it. A write that fails (a full disk) is cut back to
 * where the file was: half a line left there swallowed the next batch
 * appended after it.
 */
async function appendDurable(path, line) {
  const size = await stat(path).then((s) => s.size, (e) => (e.code === 'ENOENT' ? 0 : Promise.reject(e)));
  try {
    const fh = await open(path, 'a');
    try {
      await fh.write(line);
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch (e) {
    await truncate(path, size).catch(() => {});
    throw e;
  }
  return size;
}

class HttpError extends Error {
  constructor(status, body) {
    super(typeof body === 'string' ? body : JSON.stringify(body));
    this.status = status;
    this.body = body;
  }
}

/** One document: its files, an in-memory copy of the log, and the clients listening for appends. */
class Document {
  constructor(id) {
    this.id = id;
    this.dir = join(DATA, 'docs', id);
    this.meta = null; // { tokenHash, head, snapshotSeq, created }
    this.ops = new Map(); // seq → { body, t }
    this.oldest = 1; // lowest seq still kept
    this.watchers = new Set();
    this.lock = Promise.resolve();
    this.loading = null;
    this.requests = 0; // requests using this instance, including unfinished bodies
  }

  /** Runs `fn` after every earlier write to this document. */
  serial(fn) {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => {});
    return run;
  }

  /** Reads the document from disk once; requests that come meanwhile wait for the same reading. */
  load() {
    if (this.meta) return Promise.resolve(true);
    this.loading ??= this.read().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  async read() {
    let meta;
    try {
      meta = JSON.parse(await readFile(join(this.dir, 'meta.json'), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return false;
      throw e;
    }
    let text = '';
    try {
      text = await readFile(join(this.dir, 'ops.jsonl'), 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    this.ops.clear();
    this.oldest = meta.head + 1;
    // A line cut short by a crash (or one past the head: appended, never
    // acknowledged) is left out and the log written again without it, rather
    // than the whole document refusing to open.
    let dropped = 0;
    for (const line of text.split('\n')) {
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        dropped++;
        continue;
      }
      if (!Number.isInteger(rec.seq) || rec.seq > meta.head || typeof rec.body !== 'string') {
        dropped++;
        continue;
      }
      this.ops.set(rec.seq, { body: rec.body, t: rec.t });
      if (rec.seq < this.oldest) this.oldest = rec.seq;
    }
    if (dropped) {
      console.error(`listik: ${this.id}: ${dropped} damaged or unacknowledged line(s) left out of the log`);
      await this.rewriteLog();
    }
    // Last: until the log is in, the document is not served.
    this.meta = meta;
    return true;
  }

  async saveMeta(meta = this.meta) {
    await writeAtomic(join(this.dir, 'meta.json'), JSON.stringify(meta));
  }

  /** The log file as the map holds it, in order. */
  async rewriteLog() {
    const lines = [...this.ops].sort((a, b) => a[0] - b[0]).map(([seq, r]) => JSON.stringify({ seq, body: r.body, t: r.t }));
    await writeAtomic(join(this.dir, 'ops.jsonl'), lines.length ? `${lines.join('\n')}\n` : '');
  }

  async create(tokenHash, keyslot) {
    await mkdir(this.dir, { recursive: true });
    const meta = { tokenHash, head: 0, snapshotSeq: -1, created: Date.now() };
    await writeAtomic(join(this.dir, 'keyslot.json'), JSON.stringify(keyslot));
    await this.saveMeta(meta);
    this.meta = meta;
  }

  authorized(token) {
    if (!this.meta || typeof token !== 'string') return false;
    const a = Buffer.from(hash(token));
    const b = Buffer.from(this.meta.tokenHash);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async append(parent, body) {
    return this.serial(async () => {
      if (parent !== this.meta.head) throw new HttpError(409, { head: this.meta.head });
      const seq = this.meta.head + 1;
      const t = Date.now();
      const file = join(this.dir, 'ops.jsonl');
      const size = await appendDurable(file, `${JSON.stringify({ seq, body, t })}\n`);
      this.meta.head = seq;
      try {
        await this.saveMeta();
      } catch (e) {
        // Not taken after all: nobody may see it, or after a restart another batch got its number.
        this.meta.head = seq - 1;
        await truncate(file, size).catch(() => {});
        throw e;
      }
      this.ops.set(seq, { body, t });
      for (const w of this.watchers) w(`head: ${seq}`);
      return seq;
    });
  }

  batches(after, limit) {
    const out = [];
    for (let seq = after + 1; seq <= this.meta.head && out.length < limit; seq++) {
      const rec = this.ops.get(seq);
      if (rec) out.push({ seq, body: rec.body });
    }
    return out;
  }

  async putSnapshot(seq, bytes) {
    return this.serial(async () => {
      if (seq > this.meta.head) throw new HttpError(400, 'snapshot ahead of the log');
      if (seq < this.meta.snapshotSeq) return; // an older snapshot: nothing to do
      // Publish the file and its sequence together through one atomic metadata
      // replacement. Never overwrite the committed file, even at the same seq.
      const previous = this.meta.snapshotFile ?? 'snapshot.bin';
      const snapshotFile = `snapshot-${randomUUID()}.bin`;
      await writeAtomic(join(this.dir, snapshotFile), bytes);
      const meta = { ...this.meta, snapshotSeq: seq, snapshotFile };
      try {
        await this.saveMeta(meta);
      } catch (e) {
        await rm(join(this.dir, snapshotFile), { force: true }).catch(() => {});
        throw e;
      }
      this.meta = meta;
      await rm(join(this.dir, previous), { force: true }).catch(() => {});
      await this.retire();
    });
  }

  getSnapshot() {
    return this.serial(async () => {
      if (this.meta.snapshotSeq < 0) throw new HttpError(404, 'no snapshot');
      const bytes = await readFile(join(this.dir, this.meta.snapshotFile ?? 'snapshot.bin'));
      return { bytes, seq: this.meta.snapshotSeq, head: this.meta.head };
    });
  }

  /** Drops batches the snapshot covers once they are older than the retention period. */
  async retire() {
    const cutoff = Date.now() - RETENTION_MS;
    let drop = this.oldest;
    while (drop <= this.meta.snapshotSeq && (this.ops.get(drop)?.t ?? Infinity) < cutoff) drop++;
    if (drop === this.oldest) return;
    for (let seq = this.oldest; seq < drop; seq++) this.ops.delete(seq);
    this.oldest = drop;
    await this.rewriteLog();
  }

  async destroy() {
    await rm(this.dir, { recursive: true, force: true });
    this.meta = null;
    this.ops.clear();
    for (const w of this.watchers) w('gone');
  }
}

/** address → { count, until }: refused requests, forgotten after the window. */
const failures = new Map();

function throttled(address) {
  const f = failures.get(address);
  if (!f) return false;
  if (Date.now() > f.until) {
    failures.delete(address);
    return false;
  }
  return f.count >= FAIL_LIMIT;
}

function noteFailure(address) {
  const now = Date.now();
  const f = failures.get(address);
  if (f && now <= f.until) f.count++;
  else failures.set(address, { count: 1, until: now + FAIL_WINDOW_MS });
  if (failures.size > 10_000) for (const [k, v] of failures) if (now > v.until) failures.delete(k);
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The address failures are counted against. `X-Forwarded-For` is believed
 * only from a proxy on this machine (the TLS proxy in front, DEPLOY.md), and
 * only its last entry, the one the proxy itself added: the first ones are
 * whatever the client sent, and taking them let anyone pick a fresh address
 * per request (or an owner's, to lock them out).
 */
export function addressOf(req) {
  const peer = req.socket.remoteAddress ?? '?';
  const forwarded = req.headers['x-forwarded-for'];
  if (!LOOPBACK.has(peer) || typeof forwarded !== 'string') return peer;
  return forwarded.split(',').map((s) => s.trim()).filter(Boolean).pop() ?? peer;
}

const docs = new Map();
const docFor = (id) => {
  let d = docs.get(id);
  if (!d) docs.set(id, (d = new Document(id)));
  return d;
};

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && (ORIGINS.includes('*') || ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Seq, If-Match, If-None-Match');
    res.setHeader('Access-Control-Expose-Headers', 'X-Seq, X-Head, ETag');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const json = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
};

const token = (req) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  if (url.pathname === '/health') return json(res, 200, { ok: true });
  const m = /^\/docs\/([^/]+)(?:\/(keyslot|ops|events|snapshot|notebooks(?:\/[A-Za-z0-9_.~-]{1,256})?))?$/.exec(url.pathname);
  if (!m || !ID.test(m[1])) throw new HttpError(404, 'not found');
  const [, id, part] = m;
  const address = addressOf(req);
  if (throttled(address)) throw new HttpError(429, 'too many failed attempts, try later');
  const doc = docFor(id);
  doc.requests++;
  try {
    await handleDocument(req, res, url, doc, part, address);
  } finally {
    doc.requests--;
    // Keep one lock per id while any request could still create the document.
    // Invalid, refused and aborted creations must not leave empty cache entries.
    if (!doc.requests && !doc.meta && !doc.watchers.size && docs.get(id) === doc) docs.delete(id);
  }
}

async function handleDocument(req, res, url, doc, part, address) {
  const id = doc.id;
  const exists = await doc.load();
  const refuse = (status, message) => {
    noteFailure(address);
    throw new HttpError(status, message);
  };

  if (part === 'keyslot' && req.method === 'PUT') {
    const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
    if (!body.keyslot || typeof body.keyslot !== 'object') throw new HttpError(400, 'keyslot missing');
    if (!exists) {
      if (process.env.LISTIK_ALLOW_CREATE !== '1') refuse(403, 'this server does not accept new documents');
      const t = body.token ?? token(req);
      if (typeof t !== 'string' || t.length < 16) throw new HttpError(400, 'token missing');
      // Two creations of one id at once: the first one wins, the second is told (it used to overwrite the token).
      await doc.serial(async () => {
        if (doc.meta) throw new HttpError(409, 'the document exists');
        await doc.create(hash(t), body.keyslot);
      });
      docs.set(id, doc);
      return json(res, 201, { created: true });
    }
    await doc.serial(async () => {
      // Check again at the point of use: an earlier queued rotation may
      // already have revoked this request's token.
      if (!doc.authorized(token(req))) refuse(401, 'unauthorized');
      const previous = doc.meta.keyslotFile ?? 'keyslot.json';
      const keyslotFile = `keyslot-${randomUUID()}.json`;
      await writeAtomic(join(doc.dir, keyslotFile), JSON.stringify(body.keyslot));
      const meta = { ...doc.meta, keyslotFile };
      if (typeof body.newToken === 'string' && body.newToken.length >= 16) meta.tokenHash = hash(body.newToken);
      try {
        await doc.saveMeta(meta);
      } catch (e) {
        await rm(join(doc.dir, keyslotFile), { force: true }).catch(() => {});
        throw e;
      }
      doc.meta = meta;
      await rm(join(doc.dir, previous), { force: true }).catch(() => {});
    });
    return json(res, 200, { updated: true });
  }

  if (!exists) refuse(404, 'no such document');
  if (!doc.authorized(token(req))) refuse(401, 'unauthorized');

  if (part === 'keyslot' && req.method === 'GET') {
    const bytes = await doc.serial(async () => {
      if (!doc.authorized(token(req))) refuse(401, 'unauthorized');
      return readFile(join(doc.dir, doc.meta.keyslotFile ?? 'keyslot.json'));
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(bytes);
  }
  if (part === 'notebooks' && req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 200, { notebooks: Object.values(doc.meta.notebooks ?? {}) });
  }
  if (part?.startsWith('notebooks/') && ['GET', 'PUT', 'DELETE'].includes(req.method)) {
    const weekId = part.slice('notebooks/'.length);
    const bytes = req.method === 'PUT' ? await readBody(req, MAX_SNAPSHOT) : null;
    return doc.serial(async () => {
      if (!doc.authorized(token(req))) refuse(401, 'unauthorized');
      const notebooks = Object.assign(Object.create(null), doc.meta.notebooks);
      const previous = notebooks[weekId];
      // Only generated UUIDs are used as filenames. The metadata rename commits the revision.
      const filename = (entry) => join(doc.dir, `notebook-${entry.etag.slice(1, -1)}.bin`);
      if (req.method === 'GET') {
        if (!previous) throw new HttpError(404, 'no notebook');
        if (req.headers['if-none-match'] === previous.etag) {
          res.writeHead(304, { ETag: previous.etag, 'Cache-Control': 'no-store' });
          return res.end();
        }
        const body = await readFile(filename(previous));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', ETag: previous.etag, 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      if ((req.headers['if-match'] !== undefined && req.headers['if-match'] !== previous?.etag)
          || (req.headers['if-none-match'] === '*' && previous)) throw new HttpError(412, 'notebook changed');
      let entry;
      if (bytes) {
        entry = { weekId, etag: `"${randomUUID()}"`, updatedAt: Date.now(), bytes: bytes.length };
        await writeAtomic(filename(entry), bytes);
        notebooks[weekId] = entry;
      } else {
        if (!previous) throw new HttpError(404, 'no notebook');
        delete notebooks[weekId];
      }
      const meta = { ...doc.meta, notebooks };
      try {
        await doc.saveMeta(meta);
      } catch (e) {
        if (entry) await rm(filename(entry), { force: true }).catch(() => {});
        throw e;
      }
      doc.meta = meta;
      if (previous) await rm(filename(previous), { force: true }).catch(() => {});
      for (const watcher of doc.watchers) watcher(`notebook: ${weekId}`);
      if (entry) res.setHeader('ETag', entry.etag);
      return json(res, 200, entry ?? { deleted: true });
    });
  }
  if (part === 'ops' && req.method === 'GET') {
    const after = Number(url.searchParams.get('after') ?? 0);
    const limit = Math.min(PAGE, Number(url.searchParams.get('limit') ?? PAGE));
    if (!Number.isInteger(after) || after < 0) throw new HttpError(400, 'bad after');
    const snapshot = doc.meta.snapshotSeq >= 0 ? { seq: doc.meta.snapshotSeq } : null;
    if (after + 1 < doc.oldest && after < doc.meta.head) throw new HttpError(410, { head: doc.meta.head, snapshot });
    return json(res, 200, { head: doc.meta.head, snapshot, batches: doc.batches(after, limit) });
  }
  if (part === 'ops' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req, MAX_OPS_BODY)).toString('utf8'));
    if (!Number.isInteger(body.parent) || typeof body.body !== 'string' || !body.body) throw new HttpError(400, 'parent and body required');
    const seq = await doc.append(body.parent, body.body);
    return json(res, 201, { seq });
  }
  if (part === 'events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.write(`head: ${doc.meta.head}\n`);
    const watcher = (line) => res.write(`${line}\n`);
    doc.watchers.add(watcher);
    const beat = setInterval(() => res.write('\n'), 25_000);
    req.on('close', () => {
      doc.watchers.delete(watcher);
      clearInterval(beat);
    });
    return;
  }
  if (part === 'snapshot' && req.method === 'PUT') {
    const seq = Number(req.headers['x-seq']);
    if (!Number.isInteger(seq) || seq < 0) throw new HttpError(400, 'X-Seq required');
    await doc.putSnapshot(seq, await readBody(req, MAX_SNAPSHOT));
    return json(res, 200, { seq: doc.meta.snapshotSeq });
  }
  if (part === 'snapshot' && req.method === 'GET') {
    const { bytes, seq, head } = await doc.getSnapshot();
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Seq': String(seq), 'X-Head': String(head), 'Content-Length': bytes.length });
    return res.end(bytes);
  }
  if (!part && req.method === 'DELETE') {
    // The app never deletes a document; a stolen token (or a device key used by a script on the app's origin) must not wipe it.
    if (process.env.LISTIK_ALLOW_DELETE !== '1') throw new HttpError(403, 'deleting documents is turned off on this server');
    await doc.destroy();
    docs.delete(id);
    return json(res, 200, { deleted: true });
  }
  throw new HttpError(404, 'not found');
}

export function createListikServer() {
  return createServer((req, res) => {
    cors(req, res);
    handle(req, res).catch((e) => {
      if (e instanceof HttpError) {
        if (typeof e.body === 'string') json(res, e.status, { error: e.body });
        else json(res, e.status, e.body);
      } else {
        console.error(e);
        json(res, 500, { error: 'internal error' });
      }
    });
  });
}

/** How many documents are held in memory (for tests). */
export const openDocuments = () => docs.size;

/** Loads every document directory, so `events` and `oldest` are right from the first request. */
export async function warmUp() {
  await mkdir(join(DATA, 'docs'), { recursive: true });
  for (const id of await readdir(join(DATA, 'docs'))) {
    try {
      if (ID.test(id) && (await stat(join(DATA, 'docs', id))).isDirectory()) await docFor(id).load();
    } catch (e) {
      // One damaged document must not keep the server, and every other document, down.
      console.error(`listik: ${id} did not load`, e);
      docs.delete(id);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await warmUp();
  createListikServer().listen(PORT, HOST, () => console.log(`listik sync on http://${HOST}:${PORT}, data in ${DATA}`));
}
