import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers';

const execFileAsync = promisify(execFile);
const CLI = resolve(import.meta.dirname, '../dist/cli.js');

let srv: TestServer;

async function runCli(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, [CLI, ...args], {
    env: {
      ...process.env,
      LISTIK_SERVER: srv.url,
      LISTIK_DOC_ID: srv.docId,
      LISTIK_PASSPHRASE: srv.passphrase,
      LISTIK_CACHE_DIR: srv.cacheDir,
    },
  });
  return stdout;
}

beforeAll(async () => {
  srv = await startTestServer();
});

afterAll(async () => {
  await srv.close();
});

describe('listik-cli', () => {
  it('supports status, add, search, read, update, delete, trash, and restore', async () => {
    const status = JSON.parse(await runCli(['status', '--json']));
    expect(status.docId).toBe(srv.docId);

    const added = JSON.parse(await runCli(['add', 'CLI task #cli #secret', '--inbox', '--todo', '--json']));
    const id = added.inserted[0].id as string;

    const found = JSON.parse(await runCli(['search', '#cli', '--json']));
    expect(found.total).toBe(1);
    expect(found.matches[0].id).toBe(id);

    const branchMd = await runCli(['read', id, '--depth', '1']);
    expect(branchMd).toContain('CLI task #cli #secret');

    const updated = JSON.parse(await runCli(['update', id, '--done', 'true', '--json']));
    expect(updated.node.done).toBe(true);

    const del = JSON.parse(await runCli(['delete', id, '--json']));
    expect(del.movedToTrash).toBe(true);

    const trash = JSON.parse(await runCli(['trash', '--json']));
    expect(trash.items.some((i: { id: string }) => i.id === id)).toBe(true);

    const restored = JSON.parse(await runCli(['restore', id, '--json']));
    expect(restored.restored).toBe(true);
  });
});
