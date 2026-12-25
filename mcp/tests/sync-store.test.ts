import { statSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cachePathFor } from '../src/config';
import {
  addNodes, deleteNode, getDay, getInbox, getStatus, listTags, listTrash, moveNode, readBranch, restoreNode, searchNodes,
  updateNode,
} from '../src/operations';
import { ListikStore } from '../src/sync-store';
import { startTestServer, type TestServer } from './helpers';

let srv: TestServer;

beforeAll(async () => {
  srv = await startTestServer();
});

afterAll(async () => {
  await srv.close();
});

describe('ListikStore and operations', () => {
  it('connects, caches securely, handles #secret, inbox, today, markdown, update, move, trash/restore', async () => {
    const config = { server: srv.url, docId: srv.docId, passphrase: srv.passphrase };
    const store = new ListikStore(config, { cacheDir: srv.cacheDir });

    const meta = await store.connect();
    expect(meta.head).toBe(0);

    const cacheFile = cachePathFor(config, srv.cacheDir);
    const mode = statSync(cacheFile).mode & 0o777;
    expect(mode).toBe(0o600);

    // Initially no Inbox.
    const emptyInbox = await store.read((doc) => getInbox(doc));
    expect(emptyInbox.exists).toBe(false);

    // Add to inbox (auto-creates Inbox and prepends).
    const inboxAdd = await store.mutate((doc) =>
      addNodes(doc, { target: 'inbox', text: 'First inbox task #work', todo: true }),
    );
    expect(inboxAdd.opsCount).toBeGreaterThan(0);
    const inboxItemId = inboxAdd.result.inserted[0].id;

    // Add nested markdown under a #secret branch.
    const secretAdd = await store.mutate((doc) =>
      addNodes(doc, {
        target: 'inbox',
        markdown: '- Secret parent #secret\n  - Hidden token note #api\n  - [ ] Check backup',
      }),
    );
    const secretParentId = secretAdd.result.inserted[0].id;

    // Search MUST find nodes inside #secret branches.
    const secretSearch = await store.read((doc) => searchNodes(doc, { query: 'Hidden token' }));
    expect(secretSearch.total).toBe(1);
    expect(secretSearch.matches[0].text).toContain('#api');

    const tagSearch = await store.read((doc) => listTags(doc));
    expect(tagSearch.tags.some((t) => t.tag === '#secret')).toBe(true);
    expect(tagSearch.tags.some((t) => t.tag === '#api')).toBe(true);

    // Add to today's #notes section (creates calendar + template automatically).
    const todayAdd = await store.mutate((doc) =>
      addNodes(doc, { target: 'today', section: '#notes', text: 'Meeting summary #sync' }),
    );
    expect(todayAdd.result.inserted.length).toBe(1);
    const todayView = await store.read((doc) => getDay(doc));
    expect(todayView.exists).toBe(true);
    if (todayView.exists) {
      expect(todayView.markdown).toContain('#notes');
      expect(todayView.markdown).toContain('Meeting summary #sync');
    }

    // Update with expectedText mismatch fails without mutating.
    await expect(
      store.mutate((doc) =>
        updateNode(doc, { nodeId: inboxItemId, text: 'Changed', expectedText: 'Wrong expected' }),
      ),
    ).rejects.toThrow(/Conflict/);

    // Valid update (text, note, done, favorite).
    const updated = await store.mutate((doc) =>
      updateNode(doc, { nodeId: inboxItemId, text: 'Updated inbox task #work', note: 'Extra note', done: true, favorite: true }),
    );
    expect(updated.result.text).toBe('Updated inbox task #work');
    expect(updated.result.done).toBe(true);
    expect(updated.result.todo).toBe(true);
    expect(updated.result.favorite).toBe(true);

    // Move cycle guard.
    await expect(
      store.mutate((doc) => moveNode(doc, { nodeId: secretParentId, parentId: secretParentId })),
    ).rejects.toThrow(/into itself/);

    // Soft-delete moves to trash (not permanent).
    const del = await store.mutate((doc) => deleteNode(doc, inboxItemId));
    expect(del.result.movedToTrash).toBe(true);
    expect(del.result.affectedNodes).toBe(1);

    const trash = await store.read((doc) => listTrash(doc));
    expect(trash.items.some((i) => i.id === inboxItemId)).toBe(true);

    // Restore from trash brings it back.
    const restored = await store.mutate((doc) => restoreNode(doc, inboxItemId));
    expect(restored.result.restored).toBe(true);
    expect(restored.result.home).toBe(true);

    const status = await store.read((doc, m) => getStatus(doc, m));
    expect(status.trashCount).toBe(0);
    expect(status.inboxId).toBeTruthy();
    expect(status.todayId).toBeTruthy();

    // Verify markdown branch reading and JSON tree reading.
    const branchMd = await store.read((doc) => readBranch(doc, { nodeId: secretParentId, depth: 3 }));
    expect(branchMd.markdown).toContain('Secret parent #secret');
    expect(branchMd.markdown).toContain('Hidden token note #api');

    // Reload from disk cache without getSnapshot call.
    let snapshotCalls = 0;
    const countingFetch: typeof fetch = (input, init) => {
      if (String(input).includes('/snapshot')) snapshotCalls++;
      return fetch(input, init);
    };
    const cachedStore = new ListikStore(config, { cacheDir: srv.cacheDir, fetchFn: countingFetch });
    const cachedSearch = await cachedStore.read((doc) => searchNodes(doc, { query: 'Updated inbox task' }));
    expect(cachedSearch.total).toBe(1);
    expect(snapshotCalls).toBe(0);
  });

  it('rebases and retries cleanly on concurrent 409 conflict', async () => {
    const config = { server: srv.url, docId: srv.docId, passphrase: srv.passphrase };
    const storeA = new ListikStore(config, { cacheDir: null });
    const storeB = new ListikStore(config, { cacheDir: null });

    await storeA.connect();
    await storeB.connect();

    // Intercept storeB's first POST /ops so storeA commits first and forces a 409 on storeB.
    let injected = false;
    const racerFetch: typeof fetch = async (input, init) => {
      if (!injected && init?.method === 'POST' && String(input).endsWith('/ops')) {
        injected = true;
        await storeA.mutate((doc) => addNodes(doc, { target: 'inbox', text: 'From client A #race' }));
      }
      return fetch(input, init);
    };
    const storeBRacer = new ListikStore(config, { cacheDir: null, fetchFn: racerFetch });
    await storeBRacer.connect();

    await storeBRacer.mutate((doc) => addNodes(doc, { target: 'inbox', text: 'From client B #race' }));
    expect(injected).toBe(true);

    // Verify both clients converge with both nodes.
    const fromA = await storeA.read((doc) => searchNodes(doc, { query: '#race' }));
    const fromB = await storeBRacer.read((doc) => searchNodes(doc, { query: '#race' }));
    expect(fromA.total).toBe(2);
    expect(fromB.total).toBe(2);
    expect(fromA.matches.map((m) => m.text).sort()).toEqual(fromB.matches.map((m) => m.text).sort());
  });

  it('returns favorites in status and ranks calendar-near and fuzzy matches ahead of old notes', async () => {
    const config = { server: srv.url, docId: srv.docId, passphrase: srv.passphrase };
    const store = new ListikStore(config, { cacheDir: null });
    await store.connect();

    // Add a long non-calendar note containing exact "at work"
    const oldNoteAdd = await store.mutate((doc) =>
      addNodes(doc, {
        target: 'inbox',
        text: 'A very long archival note explaining how things worked at work back in the day without any structure',
      }),
    );
    const oldNoteId = oldNoteAdd.result.inserted[0].id;

    // Add a starred "*at wok*" branch inside today with a child
    const wokAdd = await store.mutate((doc) =>
      addNodes(doc, {
        target: 'today',
        markdown: '- *at wok*\n  - Finish report',
      }),
    );
    const wokId = wokAdd.result.inserted[0].id;
    await store.mutate((doc) => updateNode(doc, { nodeId: wokId, favorite: true }));

    // Add a non-calendar match vs today match
    const nonCal = await store.mutate((doc) =>
      addNodes(doc, { target: 'inbox', text: 'Alpha beta gamma' }),
    );
    const todayMatch = await store.mutate((doc) =>
      addNodes(doc, { target: 'today', text: 'Alpha beta gamma' }),
    );

    const status = await store.read((doc, meta) => getStatus(doc, meta));
    const fav = status.favorites.find((f) => f.id === wokId);
    expect(fav).toBeTruthy();
    expect(fav?.text).toBe('*at wok*');
    expect(fav?.childCount).toBe(1);
    expect(fav?.path.length).toBeGreaterThan(0);

    const fuzzyRes = await store.read((doc) => searchNodes(doc, { query: 'at work', limit: 5 }));
    expect(fuzzyRes.matches[0].id).toBe(wokId);
    expect(fuzzyRes.matches[0].fuzzy).toBe(true);
    expect(fuzzyRes.matches.some((m) => m.id === oldNoteId)).toBe(true);

    const proxRes = await store.read((doc) => searchNodes(doc, { query: 'Alpha beta gamma', limit: 5 }));
    expect(proxRes.matches[0].id).toBe(todayMatch.result.inserted[0].id);
    expect(proxRes.matches[1].id).toBe(nonCal.result.inserted[0].id);
  });
});
