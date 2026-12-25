import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers';

let srv: TestServer;
let client: Client;

function parseText(res: Awaited<ReturnType<Client['callTool']>>): string {
  const first = (res.content as Array<{ type: string; text?: string }>)[0];
  return first?.text ?? '';
}

beforeAll(async () => {
  srv = await startTestServer();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(import.meta.dirname, '../dist/mcp.js')],
    env: {
      ...process.env,
      LISTIK_SERVER: srv.url,
      LISTIK_DOC_ID: srv.docId,
      LISTIK_PASSPHRASE: srv.passphrase,
      LISTIK_CACHE_DIR: srv.cacheDir,
    },
  });
  client = new Client({ name: 'listik-mcp-test', version: '1.0.0' });
  await client.connect(transport);
});

afterAll(async () => {
  await client.close();
  await srv.close();
});

describe('MCP stdio server', () => {
  it('exposes all 12 tools and completes full CRUD + #secret + trash/restore cycle', async () => {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'listik_add_nodes',
      'listik_delete_node',
      'listik_get_day',
      'listik_get_inbox',
      'listik_list_tags',
      'listik_list_trash',
      'listik_move_node',
      'listik_read_branch',
      'listik_restore_node',
      'listik_search',
      'listik_status',
      'listik_update_node',
    ]);

    const status = JSON.parse(parseText(await client.callTool({ name: 'listik_status', arguments: {} })));
    expect(status.docId).toBe(srv.docId);

    const added = JSON.parse(
      parseText(
        await client.callTool({
          name: 'listik_add_nodes',
          arguments: { target: 'inbox', text: 'Agent secret note #secret #mcp', todo: true },
        }),
      ),
    );
    const id = added.inserted[0].id;

    const search = JSON.parse(
      parseText(await client.callTool({ name: 'listik_search', arguments: { query: '#secret #mcp' } })),
    );
    expect(search.total).toBe(1);
    expect(search.matches[0].id).toBe(id);

    const branch = parseText(await client.callTool({ name: 'listik_read_branch', arguments: { nodeId: id, depth: 2 } }));
    expect(branch).toContain('Agent secret note #secret #mcp');

    const updated = JSON.parse(
      parseText(await client.callTool({ name: 'listik_update_node', arguments: { nodeId: id, done: true } })),
    );
    expect(updated.node.done).toBe(true);

    const deleted = JSON.parse(
      parseText(await client.callTool({ name: 'listik_delete_node', arguments: { nodeId: id } })),
    );
    expect(deleted.movedToTrash).toBe(true);

    const trash = JSON.parse(parseText(await client.callTool({ name: 'listik_list_trash', arguments: {} })));
    expect(trash.items.some((i: { id: string }) => i.id === id)).toBe(true);

    const restored = JSON.parse(
      parseText(await client.callTool({ name: 'listik_restore_node', arguments: { nodeId: id } })),
    );
    expect(restored.restored).toBe(true);
  });
});
