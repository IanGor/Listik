import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The sync server's files across a crash: each test "restarts" it by
 * loading the module afresh (an empty memory) over the same data directory.
 */

let dataDir: string;
let server: Server | null = null;
let url = '';

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'listik-server-'));
  process.env.LISTIK_DATA = dataDir;
  process.env.LISTIK_RETENTION = '30';
  process.env.LISTIK_ALLOW_CREATE = '1';
});

afterEach(() => stop());

async function start(warm = true): Promise<void> {
  vi.resetModules();
  const mod = (await import('../server/index.js')) as { createListikServer(): Server; warmUp(): Promise<void> };
  if (warm) await mod.warmUp();
  server = mod.createListikServer();
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

function stop(): Promise<void> {
  const s = server;
  server = null;
  s?.closeAllConnections();
  return new Promise((resolve) => (s ? s.close(() => resolve()) : resolve()));
}

let n = 0;
const newId = () => `server-test-${n++}-${Date.now()}`;

async function call(id: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${url}/docs/${id}${path}`, { ...init, headers: { Authorization: `Bearer token-of-${id}`, 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) } });
}

async function create(id: string, batches: number): Promise<void> {
  expect((await call(id, '/keyslot', { method: 'PUT', body: JSON.stringify({ keyslot: { v: 1 } }) })).status).toBe(201);
  for (let k = 0; k < batches; k++) {
    expect((await call(id, '/ops', { method: 'POST', body: JSON.stringify({ parent: k, body: `batch-${k + 1}` }) })).status).toBe(201);
  }
}

const log = (id: string) => readFile(join(dataDir, 'docs', id, 'ops.jsonl'), 'utf8');
const ops = async (id: string) => (await call(id, '/ops?after=0')).json() as Promise<{ head: number; batches: { seq: number; body: string }[] }>;

describe('the sync server after a crash', () => {
  it('keeps the old keyslot and token if rotating credentials fails, even after restart', async () => {
    await start();
    const id = newId();
    await create(id, 1);
    const dir = join(dataDir, 'docs', id);
    const newToken = `new-token-of-${id}`;
    const oldKey = () => call(id, '/keyslot');
    const newKey = () => call(id, '/keyslot', { headers: { Authorization: `Bearer ${newToken}` } });
    const rotate = () => call(id, '/keyslot', { method: 'PUT', body: JSON.stringify({ keyslot: { v: 2 }, newToken }) });
    await mkdir(join(dir, 'meta.json.tmp'));
    expect((await rotate()).status).toBe(500);
    expect((await newKey()).status).toBe(401);
    expect(await (await oldKey()).json()).toEqual({ v: 1 });
    await stop();
    await start();
    expect((await newKey()).status).toBe(401);
    expect(await (await oldKey()).json()).toEqual({ v: 1 });
    await rm(join(dir, 'meta.json.tmp'), { recursive: true });
    expect((await rotate()).status).toBe(200);
    expect((await oldKey()).status).toBe(401);
    expect(await (await newKey()).json()).toEqual({ v: 2 });
    await stop();
    await start();
    expect((await oldKey()).status).toBe(401);
    expect(await (await newKey()).json()).toEqual({ v: 2 });
    await mkdir(join(dir, 'meta.json.tmp'));
    expect((await call(id, '/keyslot', {
      method: 'PUT', headers: { Authorization: `Bearer ${newToken}` }, body: '{"keyslot":{"v":3}}',
    })).status).toBe(500);
    expect(await (await newKey()).json()).toEqual({ v: 2 });
    await rm(join(dir, 'meta.json.tmp'), { recursive: true });
    expect((await readdir(dir)).filter((name) => /^keyslot.*\.json$/.test(name))).toHaveLength(1);
  });

  it('only one concurrent credential rotation can use the old token', async () => {
    await start();
    const id = newId();
    await create(id, 0);
    const attempts = [1, 2].map((v) => ({ keyslot: { v }, newToken: `rotation-${v}-token-of-${id}` }));
    const responses = await Promise.all(attempts.map((body) => call(id, '/keyslot', { method: 'PUT', body: JSON.stringify(body) })));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
    for (let i = 0; i < attempts.length; i++) {
      const res = await call(id, '/keyslot', { headers: { Authorization: `Bearer ${attempts[i].newToken}` } });
      if (responses[i].status === 200) {
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(attempts[i].keyslot);
      } else expect(res.status).toBe(401);
    }
  });

  it('keeps the committed snapshot and sequence when publishing metadata fails, including after restart', async () => {
    await start();
    const id = newId();
    await create(id, 2);
    const dir = join(dataDir, 'docs', id);
    // An existing deployment uses the original fixed filename.
    await stop();
    const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'));
    await writeFile(join(dir, 'snapshot.bin'), 'snapshot-1');
    await writeFile(join(dir, 'meta.json'), JSON.stringify({ ...meta, snapshotSeq: 1 }));
    await start();
    const check = async (seq: number) => {
      const res = await call(id, '/snapshot');
      expect(res.status).toBe(200);
      expect(res.headers.get('x-seq')).toBe(String(seq));
      expect(await res.text()).toBe(`snapshot-${seq}`);
    };
    const put = (seq: number, body = `snapshot-${seq}`) => call(id, '/snapshot', {
      method: 'PUT', headers: { 'X-Seq': String(seq) }, body,
    });
    await check(1);
    // Force the metadata write to fail after the snapshot file has been saved.
    await mkdir(join(dir, 'meta.json.tmp'));
    expect((await put(2)).status).toBe(500);
    await check(1);
    await stop();
    await start();
    await check(1);
    await rm(join(dir, 'meta.json.tmp'), { recursive: true });
    expect((await put(2)).status).toBe(200);
    await check(2);
    await stop();
    await start();
    await check(2);
    // Replacing a snapshot at the same sequence must also preserve the old file on failure.
    await mkdir(join(dir, 'meta.json.tmp'));
    expect((await put(2, 'uncommitted replacement')).status).toBe(500);
    await check(2);
    await rm(join(dir, 'meta.json.tmp'), { recursive: true });
    expect((await readdir(dir)).filter((name) => /^snapshot.*\.bin$/.test(name))).toHaveLength(1);
  });

  it('serves matching snapshot bytes and sequence during concurrent uploads', async () => {
    await start();
    const id = newId();
    await create(id, 10);
    const put = (seq: number) => call(id, '/snapshot', { method: 'PUT', headers: { 'X-Seq': String(seq) }, body: `snapshot-${seq}` });
    expect((await put(0)).status).toBe(200);
    await Promise.all(Array.from({ length: 10 }, async (_, i) => {
      expect((await put(i + 1)).status).toBe(200);
      const res = await call(id, '/snapshot');
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(`snapshot-${res.headers.get('x-seq')}`);
    }));
  });

  it('a log line cut short is left out: the document opens, keeps what was acknowledged and takes the next batch', async () => {
    await start();
    const id = newId();
    await create(id, 2);
    await stop();
    await appendFile(join(dataDir, 'docs', id, 'ops.jsonl'), '{"seq":3,"bo');
    await start();
    const page = await ops(id);
    expect(page.head).toBe(2);
    expect(page.batches.map((b) => b.body)).toEqual(['batch-1', 'batch-2']);
    expect((await call(id, '/ops', { method: 'POST', body: JSON.stringify({ parent: 2, body: 'batch-3' }) })).status).toBe(201);
    expect((await log(id)).trim().split('\n').map((l) => JSON.parse(l).body)).toEqual(['batch-1', 'batch-2', 'batch-3']);
  });

  it('a line past the head (appended, never acknowledged) is not served, and its number goes to the next batch', async () => {
    await start();
    const id = newId();
    await create(id, 1);
    await stop();
    await appendFile(join(dataDir, 'docs', id, 'ops.jsonl'), `${JSON.stringify({ seq: 2, body: 'never acknowledged', t: 0 })}\n`);
    await start();
    expect((await ops(id)).batches.map((b) => b.body)).toEqual(['batch-1']);
    expect(await (await call(id, '/ops', { method: 'POST', body: JSON.stringify({ parent: 1, body: 'batch-2' }) })).json()).toEqual({ seq: 2 });
    expect((await ops(id)).batches.map((b) => b.body)).toEqual(['batch-1', 'batch-2']);
  });

  it('one document that does not load keeps neither the server nor the other documents down', async () => {
    await start();
    const good = newId();
    const bad = newId();
    await create(good, 1);
    await create(bad, 1);
    await stop();
    await writeFile(join(dataDir, 'docs', bad, 'meta.json'), '{"tokenHash":');
    await start();
    expect((await ops(good)).batches.map((b) => b.body)).toEqual(['batch-1']);
    expect((await call(bad, '/ops?after=0')).status).toBe(500);
  });

  it('requests that come while a document is being read wait for the whole of it', async () => {
    await start();
    const id = newId();
    await create(id, 3);
    await stop();
    await start(false); // nothing read yet: the first requests read it
    const pages = await Promise.all([ops(id), ops(id), ops(id)]);
    for (const page of pages) expect(page.batches.map((b) => b.seq)).toEqual([1, 2, 3]);
  });
});

describe('the address failed attempts count against', () => {
  const req = (peer: string, forwarded?: string) => ({ socket: { remoteAddress: peer }, headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } });

  it('is the last X-Forwarded-For entry from a proxy on this machine, the peer otherwise', async () => {
    vi.resetModules();
    const { addressOf } = await import('../server/index.js');
    expect(addressOf(req('127.0.0.1', '203.0.113.7'))).toBe('203.0.113.7');
    expect(addressOf(req('::1', 'spoofed, 203.0.113.7'))).toBe('203.0.113.7'); // the client's own entries come first
    expect(addressOf(req('127.0.0.1'))).toBe('127.0.0.1');
    expect(addressOf(req('198.51.100.2', '203.0.113.7'))).toBe('198.51.100.2'); // not through the proxy: the header is the client's
  });

  it('a client inventing a first entry per request is still throttled', async () => {
    await start();
    const id = newId();
    await create(id, 0);
    let last = 0;
    for (let k = 0; k < 22; k++) {
      const res = await fetch(`${url}/docs/${id}/ops?after=0`, { headers: { Authorization: 'Bearer wrong-token', 'X-Forwarded-For': `10.0.0.${k}, 203.0.113.9` } });
      last = res.status;
    }
    expect(last).toBe(429);
    // Another client behind the proxy is not.
    expect((await fetch(`${url}/docs/${id}/ops?after=0`, { headers: { Authorization: `Bearer token-of-${id}`, 'X-Forwarded-For': '203.0.113.10' } })).status).toBe(200);
  });
});

describe('documents that are not there', () => {
  it.each(['keyslot.json.tmp', 'meta.json.tmp'])('does not publish a failed creation when %s cannot be written', async (blocked) => {
    await start();
    const { openDocuments } = await import('../server/index.js');
    const before = openDocuments();
    const id = newId();
    const dir = join(dataDir, 'docs', id);
    await mkdir(join(dir, blocked), { recursive: true });
    const put = () => call(id, '/keyslot', { method: 'PUT', body: '{"keyslot":{"v":1}}' });
    expect((await put()).status).toBe(500);
    expect(openDocuments()).toBe(before);
    expect((await call(id, '/ops?after=0')).status).toBe(404);
    await rm(join(dir, blocked), { recursive: true });
    expect((await put()).status).toBe(201);
    expect(await (await call(id, '/keyslot')).json()).toEqual({ v: 1 });
    await stop();
    await start();
    expect(await (await call(id, '/keyslot')).json()).toEqual({ v: 1 });
    expect((await ops(id)).head).toBe(0);
  });

  it('releases documents after invalid or disabled creation requests', async () => {
    await start();
    const { openDocuments } = await import('../server/index.js');
    const before = openDocuments();
    for (let k = 0; k < 30; k++) {
      expect((await call(newId(), '/keyslot', { method: 'PUT', body: '{}' })).status).toBe(400);
    }
    expect(openDocuments()).toBe(before);
    process.env.LISTIK_ALLOW_CREATE = '0';
    try {
      for (let k = 0; k < 5; k++) {
        expect((await call(newId(), '/keyslot', { method: 'PUT', body: '{"keyslot":{"v":1}}' })).status).toBe(403);
      }
      expect(openDocuments()).toBe(before);
    } finally {
      process.env.LISTIK_ALLOW_CREATE = '1';
    }
  });

  it('keeps one document while a creation body is arriving, and releases an aborted request', async () => {
    await start();
    const { openDocuments } = await import('../server/index.js');
    const before = openDocuments();
    const id = newId();
    let send!: ReturnType<typeof httpRequest>;
    const response = new Promise<number>((resolve, reject) => {
      send = httpRequest(`${url}/docs/${id}/keyslot`, { method: 'PUT', headers: { Authorization: `Bearer token-of-${id}` } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      send.on('error', reject);
      send.write('{"keyslot":');
    });
    void response.catch(() => {}); // teardown may abort it after an assertion failure
    await vi.waitFor(() => expect(openDocuments()).toBe(before + 1));
    expect((await call(id, '/ops?after=0')).status).toBe(404);
    expect(openDocuments()).toBe(before + 1);
    // The competing creator must share the same lock, even after the probe.
    expect((await call(id, '/keyslot', { method: 'PUT', body: '{"keyslot":{"v":2}}' })).status).toBe(201);
    send.end('{"v":1}}');
    expect(await response).toBe(409);
    expect(await (await call(id, '/keyslot')).json()).toEqual({ v: 2 });

    const aborted = httpRequest(`${url}/docs/${newId()}/keyslot`, { method: 'PUT' });
    aborted.on('error', () => {});
    aborted.write('{');
    await vi.waitFor(() => expect(openDocuments()).toBe(before + 2));
    aborted.destroy();
    await vi.waitFor(() => expect(openDocuments()).toBe(before + 1));
  });

  it('a probe of a random id leaves nothing in memory, and two creations of one id at once: the first wins', async () => {
    vi.resetModules();
    const mod = (await import('../server/index.js')) as { createListikServer(): Server; warmUp(): Promise<void>; openDocuments(): number };
    await mod.warmUp();
    server = mod.createListikServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const before = mod.openDocuments();
    for (let k = 0; k < 5; k++) expect((await call(newId(), '/ops?after=0')).status).toBe(404);
    expect(mod.openDocuments()).toBe(before);
    const id = newId();
    const put = (token: string) => fetch(`${url}/docs/${id}/keyslot`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keyslot: { v: 1 }, token }) });
    const statuses = (await Promise.all([put('first-token-0123456789'), put('second-token-0123456789')])).map((r) => r.status).sort();
    expect(statuses[0]).toBe(201);
    // If the first creation finished before the second load, it takes the unauthorized-update path.
    expect([401, 409]).toContain(statuses[1]);
    const access = await Promise.all(['first-token-0123456789', 'second-token-0123456789'].map(async (token) =>
      (await fetch(`${url}/docs/${id}/keyslot`, { headers: { Authorization: `Bearer ${token}` } })).status,
    ));
    expect(access.sort()).toEqual([200, 401]);
    expect(mod.openDocuments()).toBe(before + 1);
  });
});

describe('deleting a document', () => {
  it('is off unless LISTIK_ALLOW_DELETE=1: the token alone does not wipe it', async () => {
    await start();
    const id = newId();
    await create(id, 1);
    expect((await call(id, '', { method: 'DELETE' })).status).toBe(403);
    expect((await ops(id)).batches.map((b) => b.body)).toEqual(['batch-1']);
    process.env.LISTIK_ALLOW_DELETE = '1';
    try {
      expect((await call(id, '', { method: 'DELETE' })).status).toBe(200);
      expect((await call(id, '/ops?after=0')).status).toBe(404);
    } finally {
      delete process.env.LISTIK_ALLOW_DELETE;
    }
  });
});

describe('encrypted weekly notebooks', () => {
  it('retains the committed notebook when publishing updated metadata fails', async () => {
    await start();
    const id = newId();
    await create(id, 0);
    const path = '/notebooks/root~calendar~y2026~0.11.0';
    const initial = await call(id, path, { method: 'PUT', body: 'first' });
    expect(initial.status).toBe(200);
    const etag = initial.headers.get('etag')!;
    const dir = join(dataDir, 'docs', id);
    await mkdir(join(dir, 'meta.json.tmp'));
    expect((await call(id, path, { method: 'PUT', headers: { 'If-Match': etag }, body: 'second' })).status).toBe(500);
    await stop();
    await start();
    const restored = await call(id, path);
    expect(restored.headers.get('etag')).toBe(etag);
    expect(await restored.text()).toBe('first');
    expect((await readdir(dir)).filter(name => name.startsWith('notebook-'))).toHaveLength(1);
  });

  it('publishes the blob independently of the tree and serializes conflicting updates', async () => {
    await start();
    const id = newId();
    await create(id, 0);
    const path = '/notebooks/root~calendar~y2026~0.11.0';
    expect((await call(id, path)).status).toBe(404);
    expect((await call(id, path, { method: 'PUT', body: 'x', headers: { Authorization: 'Bearer incorrect' } })).status).toBe(401);
    const events = await call(id, '/events');
    const reader = events.body!.getReader();
    const decode = new TextDecoder();
    expect(decode.decode((await reader.read()).value)).toContain('head: 0');
    try {
      const first = await call(id, path, { method: 'PUT', body: 'encrypted', headers: { 'If-None-Match': '*' } });
      expect(first.status).toBe(200);
      expect(decode.decode((await reader.read()).value)).toContain('notebook: root~calendar~y2026~0.11.0');
      const entry = await first.json();
      const unchanged = await call(id, path, { headers: { 'If-None-Match': entry.etag } });
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe('');
      expect(entry).toMatchObject({ weekId: 'root~calendar~y2026~0.11.0', bytes: 9, etag: first.headers.get('etag') });
      expect(await (await call(id, '/notebooks')).json()).toEqual({ notebooks: [entry] });
      expect((await call(id, path, { method: 'PUT', body: 'late', headers: { 'If-None-Match': '*' } })).status).toBe(412);
      const writes = await Promise.all(['one', 'two'].map(body => call(id, path, { method: 'PUT', headers: { 'If-Match': entry.etag }, body })));
      expect(writes.map(r => r.status).sort()).toEqual([200, 412]);
      expect((await ops(id)).head).toBe(0);
      await reader.cancel();
      await stop();
      await start();
      const blob = await call(id, path);
      expect(await blob.text()).toBe(writes[0].ok ? 'one' : 'two');
      expect((await call(id, path, { method: 'DELETE', headers: { 'If-Match': entry.etag } })).status).toBe(412);
      expect((await call(id, path, { method: 'DELETE', headers: { 'If-Match': blob.headers.get('etag')! } })).status).toBe(200);
      expect(await (await call(id, '/notebooks')).json()).toEqual({ notebooks: [] });
    } finally {
      await reader.cancel();
    }
  });
});
