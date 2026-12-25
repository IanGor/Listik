import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { loadConfig } from './config';
import {
  addNodes, deleteNode, getDay, getInbox, getStatus, listTags, listTrash, moveNode, readBranch, restoreNode, searchNodes,
  updateNode,
} from './operations';
import { ListikStore } from './sync-store';

let sharedStore: ListikStore | null = null;

function getStore(): ListikStore {
  if (!sharedStore) {
    sharedStore = new ListikStore(loadConfig());
  }
  return sharedStore;
}

const jsonResult = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

const textResult = (text: string) => ({
  content: [{ type: 'text' as const, text }],
});

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const WRITE_ADD_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const WRITE_UPDATE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const DELETE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

export function createServer(storeProvider: () => ListikStore = getStore): McpServer {
  const server = new McpServer({
    name: 'listik-mcp-server',
    version: '1.0.0',
  });

  server.registerTool(
    'listik_status',
    {
      title: 'Listik Status',
      description:
        'Connect to the synced Listik document and return summary metadata: sync head, total node count, favorites count, trash count, Inbox/today IDs, and top-level root nodes.',
      inputSchema: z.object({}),
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      const status = await storeProvider().read((doc, meta) => getStatus(doc, meta));
      return jsonResult(status);
    },
  );

  server.registerTool(
    'listik_read_branch',
    {
      title: 'Read Listik Branch',
      description:
        'Read the document root or a specific branch by nodeId. Returns a compact Markdown outline with node IDs (default) or structured JSON. #secret branches are visible and included.',
      inputSchema: z.object({
        nodeId: z.string().optional().describe('Node ID to read. Omit to read from the document root.'),
        depth: z.number().int().min(0).max(20).optional().describe('Maximum depth to expand (default: 2).'),
        includeDone: z.boolean().optional().describe('Include completed tasks (default: true).'),
        format: z.enum(['markdown', 'json']).optional().describe('Output format: "markdown" (default, compact) or "json".'),
        maxNodes: z.number().int().min(1).max(2000).optional().describe('Maximum nodes to emit before truncating (default: 500).'),
      }),
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      const branch = await storeProvider().read((doc) => readBranch(doc, args));
      return args.format === 'json' ? jsonResult(branch) : textResult(branch.markdown ?? '');
    },
  );

  server.registerTool(
    'listik_search',
    {
      title: 'Search Listik Nodes',
      description:
        'Search across the entire Listik outline (excluding trash; #secret branches ARE included). Supports words, "quoted phrases", #tags, @tags, exclusions (-word, -#tag), is:task / is:todo / is:done, and OR. Returns matching nodes sorted by most recently updated.',
      inputSchema: z.object({
        query: z.string().describe('Search query (e.g. "report #work is:todo" or "#secret").'),
        scopeId: z.string().optional().describe('Optional node ID to restrict search to a subtree.'),
        todoOnly: z.boolean().optional().describe('Return only task nodes with checkboxes (default: false).'),
        includeDone: z.boolean().optional().describe('Include completed tasks (default: true).'),
        limit: z.number().int().min(1).max(200).optional().describe('Max matches per page (default: 30).'),
        offset: z.number().int().min(0).optional().describe('Pagination offset (default: 0).'),
      }),
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().read((doc) => searchNodes(doc, args));
      return jsonResult(res);
    },
  );

  server.registerTool(
    'listik_get_inbox',
    {
      title: 'Get Listik Inbox',
      description:
        'Read the Inbox branch (root container containing the word "Inbox"). Returns exists=false if Inbox has not been created yet.',
      inputSchema: z.object({
        depth: z.number().int().min(0).max(20).optional().describe('Maximum depth to expand (default: 2).'),
        includeDone: z.boolean().optional().describe('Include completed tasks (default: true).'),
        format: z.enum(['markdown', 'json']).optional().describe('Output format: "markdown" (default) or "json".'),
      }),
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().read((doc) => getInbox(doc, args));
      if (!res.exists) return jsonResult(res);
      return args.format === 'json' ? jsonResult(res) : textResult(res.markdown ?? '');
    },
  );

  server.registerTool(
    'listik_get_day',
    {
      title: 'Get Listik Calendar Day',
      description:
        'Read a calendar day node (today by default, or YYYY-MM-DD). Returns exists=false with expectedText if that day does not exist in the calendar yet.',
      inputSchema: z.object({
        date: z.string().optional().describe('Calendar date in YYYY-MM-DD format. Defaults to today (local clock).'),
        depth: z.number().int().min(0).max(20).optional().describe('Maximum depth to expand (default: 3).'),
        includeDone: z.boolean().optional().describe('Include completed tasks (default: true).'),
        format: z.enum(['markdown', 'json']).optional().describe('Output format: "markdown" (default) or "json".'),
      }),
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().read((doc) => getDay(doc, args));
      if (!res.exists) return jsonResult(res);
      return args.format === 'json' ? jsonResult(res) : textResult(res.markdown ?? '');
    },
  );

  server.registerTool(
    'listik_list_tags',
    {
      title: 'List Listik Tags',
      description:
        'List all # and @ tags in the document (including #secret branches, excluding trash) with node counts, sorted by frequency.',
      inputSchema: z.object({
        prefix: z.string().optional().describe('Optional prefix filter (e.g. "#w", "@y", "work").'),
        limit: z.number().int().min(1).max(500).optional().describe('Max tags to return (default: 100).'),
      }),
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().read((doc) => listTags(doc, args));
      return jsonResult(res);
    },
  );

  server.registerTool(
    'listik_list_trash',
    {
      title: 'List Listik Trash',
      description: 'List deleted items currently in the Listik trash (kept for 30 days, restorable via listik_restore_node).',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(200).optional().describe('Max trash items to return (default: 50).'),
      }),
      annotations: READ_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().read((doc) => listTrash(doc, args));
      return jsonResult(res);
    },
  );

  server.registerTool(
    'listik_add_nodes',
    {
      title: 'Add Listik Nodes',
      description:
        'Insert one node (via "text") or an indented multi-level Markdown outline (via "markdown") into a parentId, "inbox" (prepended by default, created if missing), "today", or "YYYY-MM-DD" (calendar day created with #daynote/#notes/📅 template if missing). Provide exactly one of "text" or "markdown", and at most one of "parentId" or "target".',
      inputSchema: z.object({
        parentId: z.string().optional().describe('Target parent node ID. Omit when using "target".'),
        target: z.string().optional().describe('Shortcut target: "inbox", "today", or "YYYY-MM-DD".'),
        section: z.string().optional().describe('When target is a calendar day, child section to insert under (e.g. "#notes", "#daynote", "📅").'),
        text: z.string().optional().describe('Single bullet text to insert.'),
        markdown: z.string().optional().describe('Indented Markdown list to insert as a subtree (supports "- [ ] task", "- [x] done", nesting).'),
        todo: z.boolean().optional().describe('When using "text", mark the node as a task checkbox.'),
        done: z.boolean().optional().describe('When using "text", mark the task as completed (implies todo=true).'),
        position: z.enum(['start', 'end']).optional().describe('Insert at start or end of parent (default: "start" for inbox, "end" otherwise).'),
        afterId: z.string().optional().describe('Insert immediately after this sibling node ID.'),
        beforeId: z.string().optional().describe('Insert immediately before this sibling node ID.'),
      }),
      annotations: WRITE_ADD_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().mutate((doc) => addNodes(doc, args));
      return jsonResult({ ...res.result, head: res.head, opsCount: res.opsCount });
    },
  );

  server.registerTool(
    'listik_update_node',
    {
      title: 'Update Listik Node',
      description:
        'Update an existing node text, note, todo flag, done flag, or favorite flag. Follows mirrors to their shared content. Optionally pass expectedText for optimistic concurrency checking.',
      inputSchema: z.object({
        nodeId: z.string().describe('Node ID to update.'),
        text: z.string().optional().describe('New node text.'),
        note: z.string().optional().describe('New hidden note text (legacy compatibility field).'),
        todo: z.boolean().optional().describe('Enable or remove the task checkbox.'),
        done: z.boolean().optional().describe('Mark task completed or open (done=true implies todo=true).'),
        favorite: z.boolean().optional().describe('Star or unstar the node.'),
        expectedText: z.string().optional().describe('If set, abort with a conflict error unless the current node text matches exactly.'),
      }),
      annotations: WRITE_UPDATE_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().mutate((doc) => updateNode(doc, args));
      return jsonResult({ node: res.result, head: res.head, opsCount: res.opsCount });
    },
  );

  server.registerTool(
    'listik_move_node',
    {
      title: 'Move Listik Node',
      description:
        'Move a node (with its subtree) under another parent node. Refuses cycles (moving a node into itself or a descendant).',
      inputSchema: z.object({
        nodeId: z.string().describe('Node ID to move.'),
        parentId: z.string().describe('Destination parent node ID (use "root" for document top level).'),
        position: z.enum(['start', 'end']).optional().describe('Insert at start or end of destination parent (default: "end").'),
        afterId: z.string().optional().describe('Place immediately after this sibling node ID.'),
        beforeId: z.string().optional().describe('Place immediately before this sibling node ID.'),
      }),
      annotations: WRITE_UPDATE_ANNOTATIONS,
    },
    async (args) => {
      const res = await storeProvider().mutate((doc) => moveNode(doc, args));
      return jsonResult({ node: res.result, head: res.head, opsCount: res.opsCount });
    },
  );

  server.registerTool(
    'listik_delete_node',
    {
      title: 'Move Listik Node to Trash',
      description:
        'Soft-delete a node (and its subtree) by moving it to the Listik trash. Permanent deletion is intentionally disabled; items stay in trash for 30 days and can be restored with listik_restore_node.',
      inputSchema: z.object({
        nodeId: z.string().describe('Node ID to move to the trash.'),
      }),
      annotations: DELETE_ANNOTATIONS,
    },
    async ({ nodeId }) => {
      const res = await storeProvider().mutate((doc) => deleteNode(doc, nodeId));
      return jsonResult({ ...res.result, head: res.head, opsCount: res.opsCount });
    },
  );

  server.registerTool(
    'listik_restore_node',
    {
      title: 'Restore Listik Node from Trash',
      description: 'Restore a previously deleted node from the trash back to its original parent (or top level if the parent is gone).',
      inputSchema: z.object({
        nodeId: z.string().describe('Node ID currently in the trash.'),
      }),
      annotations: WRITE_UPDATE_ANNOTATIONS,
    },
    async ({ nodeId }) => {
      const res = await storeProvider().mutate((doc) => restoreNode(doc, nodeId));
      return jsonResult({ ...res.result, head: res.head, opsCount: res.opsCount });
    },
  );

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  serveStdio(() => createServer());
  console.error('listik-mcp-server running on stdio');
}
