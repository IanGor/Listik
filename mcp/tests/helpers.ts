import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Doc } from '../../src/model/doc';
import { serialize } from '../../src/persist/serialize';
import { httpTransport } from '../../src/sync/client';
import { createKeyslot, dataKey } from '../../src/sync/crypto';
import { sealSnapshot } from '../../src/sync/engine';

export interface TestServer {
  url: string;
  docId: string;
  passphrase: string;
  dataDir: string;
  cacheDir: string;
  close(): Promise<void>;
}

export async function startTestServer(): Promise<TestServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'listik-mcp-data-'));
  const cacheDir = mkdtempSync(join(tmpdir(), 'listik-mcp-cache-'));
  process.env.LISTIK_DATA = dataDir;
  process.env.LISTIK_ALLOW_CREATE = '1';

  const { createListikServer } = await import('../../server/index.js');
  const httpServer = createListikServer();
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  const docId = `test_${Math.random().toString(36).slice(2, 12)}`;
  const passphrase = 'test-passphrase-for-listik-mcp';

  const { keyslot, dek, token } = await createKeyslot(passphrase, docId);
  const key = await dataKey(dek);
  const transport = httpTransport(url, docId, token);
  await transport.putKeyslot(keyslot);

  const doc = Doc.withEmptyBullet();
  const snapBytes = await sealSnapshot(key, docId, 0, '', serialize(doc));
  await transport.putSnapshot(0, snapBytes);

  return {
    url,
    docId,
    passphrase,
    dataDir,
    cacheDir,
    async close() {
      await new Promise<void>((resolve, reject) => httpServer.close((e) => (e ? reject(e) : resolve())));
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}
