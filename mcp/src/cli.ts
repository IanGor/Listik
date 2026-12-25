import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { defaultConfigPath, loadConfig, saveConfig } from './config';
import {
  addNodes, deleteNode, getDay, getInbox, getStatus, listTags, listTrash, moveNode, readBranch, restoreNode, searchNodes,
  updateNode,
} from './operations';
import { ListikStore } from './sync-store';

const HELP = `listik-cli — CLI client for Listik E2EE outliner

Usage:
  listik-cli login [--server URL] [--doc-id ID] [--passphrase PASS]
  listik-cli status [--json]
  listik-cli read [nodeId] [--depth N] [--hide-done] [--json]
  listik-cli search <query> [--scope ID] [--todo] [--hide-done] [--limit N] [--offset N] [--json]
  listik-cli inbox [--depth N] [--hide-done] [--json]
  listik-cli today [--date YYYY-MM-DD] [--depth N] [--hide-done] [--json]
  listik-cli tags [--prefix STR] [--limit N] [--json]
  listik-cli add [text] [--parent ID | --inbox | --today | --date YYYY-MM-DD] [--section STR]
                 [--todo] [--done] [--start | --end | --after ID | --before ID]
                 [--markdown] [--stdin] [--json]
  listik-cli update <nodeId> [--text STR] [--note STR] [--todo true|false] [--done true|false]
                    [--favorite true|false] [--expected-text STR] [--json]
  listik-cli move <nodeId> --parent <parentId> [--start | --end | --after ID | --before ID] [--json]
  listik-cli delete <nodeId> [--json]
  listik-cli trash [--limit N] [--json]
  listik-cli restore <nodeId> [--json]

Environment variables (override config file):
  LISTIK_SERVER, LISTIK_DOC_ID, LISTIK_PASSPHRASE, LISTIK_CONFIG, LISTIK_CACHE_DIR
`;

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function parseBool(raw: string | undefined, flag: string): boolean | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw new Error(`Invalid value "${raw}" for ${flag}. Expected true or false.`);
}

function parseIntOpt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`Invalid integer "${raw}" for ${flag}.`);
  return n;
}

function promptText(question: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY) {
    return Promise.reject(new Error(`Cannot prompt for ${question} without a TTY. Pass it via flag or env var.`));
  }
  return new Promise((resolve) => {
    let muted = false;
    const output = new Writable({
      write(chunk, _encoding, callback) {
        if (!muted) process.stderr.write(chunk);
        callback();
      },
    });
    const rl = createInterface({ input: process.stdin, output, terminal: true });
    process.stderr.write(question);
    muted = hidden;
    rl.question('', (answer) => {
      muted = false;
      rl.close();
      if (hidden) process.stderr.write('\n');
      resolve(answer);
    });
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function makeStore(): ListikStore {
  return new ListikStore(loadConfig());
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '-h' || command === '--help' || command === 'help') {
    process.stdout.write(HELP);
    return;
  }

  switch (command) {
    case 'login': {
      const { values } = parseArgs({
        args: rest,
        options: {
          server: { type: 'string' },
          'doc-id': { type: 'string' },
          passphrase: { type: 'string' },
        },
      });
      const server = (values.server ?? await promptText('Sync server URL (e.g. https://sync.example.com): ')).trim();
      const docId = (values['doc-id'] ?? await promptText('Document code (docId): ')).trim();
      const passphrase = values.passphrase ?? await promptText('Passphrase: ', true);
      if (!server || !docId || !passphrase) {
        throw new Error('server, docId, and passphrase are all required.');
      }
      const config = { server, docId, passphrase };
      const store = new ListikStore(config);
      const meta = await store.connect();
      saveConfig(config);
      process.stdout.write(`Connected to ${meta.server} (docId=${meta.docId}, head=${meta.head}). Saved config to ${defaultConfigPath()}.\n`);
      return;
    }

    case 'status': {
      const { values } = parseArgs({ args: rest, options: { json: { type: 'boolean' } } });
      const status = await makeStore().read((doc, meta) => getStatus(doc, meta));
      if (values.json) return printJson(status);
      process.stdout.write(
        `Server: ${status.server}\n` +
        `Document: ${status.docId} (head=${status.head})\n` +
        `Nodes: ${status.totalNodes}, Favorites: ${status.favoritesCount}, Trash: ${status.trashCount}\n` +
        `Inbox: ${status.inboxId ?? '(none)'}\n` +
        `Today (${status.todayDate}): ${status.todayId ?? '(none)'}\n`,
      );
      if (status.roots.length) {
        process.stdout.write('Roots:\n');
        for (const r of status.roots) {
          process.stdout.write(`  - ${r.text}  [${r.id}] (${r.childCount} children)\n`);
        }
      }
      if (status.favorites.length) {
        process.stdout.write('Favorites:\n');
        for (const f of status.favorites) {
          const path = f.path.length ? `  (${f.path.join(' / ')})` : '';
          process.stdout.write(`  - ★ ${f.text}  [${f.id}]${path} (${f.childCount} children)\n`);
        }
      }
      return;
    }

    case 'read': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          depth: { type: 'string' },
          'hide-done': { type: 'boolean' },
          'max-nodes': { type: 'string' },
          json: { type: 'boolean' },
        },
      });
      const res = await makeStore().read((doc) =>
        readBranch(doc, {
          nodeId: positionals[0],
          depth: parseIntOpt(values.depth, '--depth'),
          includeDone: !values['hide-done'],
          maxNodes: parseIntOpt(values['max-nodes'], '--max-nodes'),
          format: values.json ? 'json' : 'markdown',
        }),
      );
      if (values.json) return printJson(res);
      process.stdout.write(`${res.markdown}\n`);
      return;
    }

    case 'search': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          scope: { type: 'string' },
          todo: { type: 'boolean' },
          'hide-done': { type: 'boolean' },
          limit: { type: 'string' },
          offset: { type: 'string' },
          json: { type: 'boolean' },
        },
      });
      const query = positionals.join(' ');
      if (!query && !values.todo) throw new Error('Usage: listik-cli search <query>');
      const res = await makeStore().read((doc) =>
        searchNodes(doc, {
          query,
          scopeId: values.scope,
          todoOnly: values.todo,
          includeDone: !values['hide-done'],
          limit: parseIntOpt(values.limit, '--limit'),
          offset: parseIntOpt(values.offset, '--offset'),
        }),
      );
      if (values.json) return printJson(res);
      process.stdout.write(`Found ${res.total} match(es) (showing ${res.matches.length} from offset ${res.offset}):\n`);
      for (const m of res.matches) {
        const checkbox = m.todo ? (m.done ? '[x] ' : '[ ] ') : '';
        const path = m.path.length ? `  (${m.path.join(' / ')})` : '';
        process.stdout.write(`- ${checkbox}${m.text}  [${m.id}]${path}\n`);
      }
      return;
    }

    case 'inbox': {
      const { values } = parseArgs({
        args: rest,
        options: {
          depth: { type: 'string' },
          'hide-done': { type: 'boolean' },
          json: { type: 'boolean' },
        },
      });
      const res = await makeStore().read((doc) =>
        getInbox(doc, {
          depth: parseIntOpt(values.depth, '--depth'),
          includeDone: !values['hide-done'],
          format: values.json ? 'json' : 'markdown',
        }),
      );
      if (values.json || !res.exists) return printJson(res);
      process.stdout.write(`${res.markdown}\n`);
      return;
    }

    case 'today': {
      const { values } = parseArgs({
        args: rest,
        options: {
          date: { type: 'string' },
          depth: { type: 'string' },
          'hide-done': { type: 'boolean' },
          json: { type: 'boolean' },
        },
      });
      const res = await makeStore().read((doc) =>
        getDay(doc, {
          date: values.date,
          depth: parseIntOpt(values.depth, '--depth'),
          includeDone: !values['hide-done'],
          format: values.json ? 'json' : 'markdown',
        }),
      );
      if (values.json || !res.exists) return printJson(res);
      process.stdout.write(`${res.markdown}\n`);
      return;
    }

    case 'tags': {
      const { values } = parseArgs({
        args: rest,
        options: {
          prefix: { type: 'string' },
          limit: { type: 'string' },
          json: { type: 'boolean' },
        },
      });
      const res = await makeStore().read((doc) =>
        listTags(doc, {
          prefix: values.prefix,
          limit: parseIntOpt(values.limit, '--limit'),
        }),
      );
      if (values.json) return printJson(res);
      for (const t of res.tags) process.stdout.write(`${t.tag}\t${t.count}\n`);
      return;
    }

    case 'add': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          parent: { type: 'string' },
          inbox: { type: 'boolean' },
          today: { type: 'boolean' },
          date: { type: 'string' },
          section: { type: 'string' },
          todo: { type: 'boolean' },
          done: { type: 'boolean' },
          start: { type: 'boolean' },
          end: { type: 'boolean' },
          after: { type: 'string' },
          before: { type: 'string' },
          markdown: { type: 'boolean' },
          stdin: { type: 'boolean' },
          json: { type: 'boolean' },
        },
      });
      const targets = [values.inbox && 'inbox', values.today && 'today', values.date].filter(Boolean) as string[];
      if (targets.length > 1) throw new Error('Specify only one of --inbox, --today, or --date.');
      if (values.start && values.end) throw new Error('Specify only one of --start or --end.');
      const input = values.stdin ? await readStdin() : positionals.join(' ');
      if (!input.trim()) throw new Error('Provide text as an argument or use --stdin.');
      const res = await makeStore().mutate((doc) =>
        addNodes(doc, {
          parentId: values.parent,
          target: targets[0],
          section: values.section,
          ...(values.markdown ? { markdown: input } : { text: input }),
          todo: values.todo,
          done: values.done,
          position: values.start ? 'start' : values.end ? 'end' : undefined,
          afterId: values.after,
          beforeId: values.before,
        }),
      );
      const out = { ...res.result, head: res.head, opsCount: res.opsCount };
      if (values.json) return printJson(out);
      process.stdout.write(`Added ${out.inserted.length} node(s) under ${out.parentId} (head=${out.head}):\n`);
      for (const n of out.inserted) process.stdout.write(`  - ${n.text}  [${n.id}]\n`);
      return;
    }

    case 'update': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          text: { type: 'string' },
          note: { type: 'string' },
          todo: { type: 'string' },
          done: { type: 'string' },
          favorite: { type: 'string' },
          'expected-text': { type: 'string' },
          json: { type: 'boolean' },
        },
      });
      const nodeId = positionals[0];
      if (!nodeId) throw new Error('Usage: listik-cli update <nodeId> [options]');
      const res = await makeStore().mutate((doc) =>
        updateNode(doc, {
          nodeId,
          text: values.text,
          note: values.note,
          todo: parseBool(values.todo, '--todo'),
          done: parseBool(values.done, '--done'),
          favorite: parseBool(values.favorite, '--favorite'),
          expectedText: values['expected-text'],
        }),
      );
      const out = { node: res.result, head: res.head, opsCount: res.opsCount };
      if (values.json) return printJson(out);
      process.stdout.write(`Updated [${out.node.id}]: ${out.node.text} (head=${out.head})\n`);
      return;
    }

    case 'move': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          parent: { type: 'string' },
          start: { type: 'boolean' },
          end: { type: 'boolean' },
          after: { type: 'string' },
          before: { type: 'string' },
          json: { type: 'boolean' },
        },
      });
      const nodeId = positionals[0];
      if (!nodeId || !values.parent) throw new Error('Usage: listik-cli move <nodeId> --parent <parentId>');
      if (values.start && values.end) throw new Error('Specify only one of --start or --end.');
      const res = await makeStore().mutate((doc) =>
        moveNode(doc, {
          nodeId,
          parentId: values.parent!,
          position: values.start ? 'start' : values.end ? 'end' : undefined,
          afterId: values.after,
          beforeId: values.before,
        }),
      );
      const out = { node: res.result, head: res.head, opsCount: res.opsCount };
      if (values.json) return printJson(out);
      process.stdout.write(`Moved [${out.node.id}] under ${values.parent} (head=${out.head})\n`);
      return;
    }

    case 'delete': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: 'boolean' } },
      });
      const nodeId = positionals[0];
      if (!nodeId) throw new Error('Usage: listik-cli delete <nodeId>');
      const res = await makeStore().mutate((doc) => deleteNode(doc, nodeId));
      const out = { ...res.result, head: res.head, opsCount: res.opsCount };
      if (values.json) return printJson(out);
      process.stdout.write(`Moved [${out.id}] to trash (${out.affectedNodes} node(s), head=${out.head})\n`);
      return;
    }

    case 'trash': {
      const { values } = parseArgs({
        args: rest,
        options: { limit: { type: 'string' }, json: { type: 'boolean' } },
      });
      const res = await makeStore().read((doc) =>
        listTrash(doc, { limit: parseIntOpt(values.limit, '--limit') }),
      );
      if (values.json) return printJson(res);
      process.stdout.write(`Trash contains ${res.total} item(s):\n`);
      for (const item of res.items) {
        process.stdout.write(`- ${item.text}  [${item.id}] (deleted ${item.deletedAt})\n`);
      }
      return;
    }

    case 'restore': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: 'boolean' } },
      });
      const nodeId = positionals[0];
      if (!nodeId) throw new Error('Usage: listik-cli restore <nodeId>');
      const res = await makeStore().mutate((doc) => restoreNode(doc, nodeId));
      const out = { ...res.result, head: res.head, opsCount: res.opsCount };
      if (values.json) return printJson(out);
      process.stdout.write(`Restored [${out.id}]: ${out.text} (home=${out.home}, head=${out.head})\n`);
      return;
    }

    default:
      throw new Error(`Unknown command "${command}". Run "listik-cli --help" for usage.`);
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
