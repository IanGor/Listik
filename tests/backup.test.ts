// @vitest-environment happy-dom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { Doc, TRASH } from '../src/model/doc';
import { checkInvariants } from '../src/model/invariants';
import { serialize } from '../src/persist/serialize';
import { Outliner } from '../src/view/outliner';
import * as cmd from '../src/model/commands';
import {
  backupIssue,
  hasCachedDriveToken,
  listGoogleDriveBackups,
  localDateKey,
  maybeAutoBackup,
  resetBackupIssue,
  uploadBackupToGoogleDrive,
} from '../src/view/gdrive';

afterEach(() => {
  vi.unstubAllGlobals();
  resetBackupIssue();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Outliner.restoreFromSnapshot', () => {
  it('restores outline, trash, tasks, favorites, and mirrors while preserving invariants and undo', () => {
    const doc = Doc.withEmptyBullet();
    const o = new Outliner(doc);
    const first = doc.get(doc.root).children[0];
    o.run((ctx) => {
      cmd.setText(ctx, first, 'Проект');
      cmd.toggleTask(ctx, [first]);
      cmd.toggleDone(ctx, [first]);
    });
    doc.apply({ t: 'setFavorite', id: first, from: false, to: true });
    let childId = '';
    let mirrorId = '';
    let trashedId = '';
    o.run((ctx) => {
      const c = cmd.appendChild(ctx, first);
      childId = c.id;
      cmd.setText(ctx, childId, 'Задача');
      const m = cmd.appendChild(ctx, doc.root);
      mirrorId = m.id;
      cmd.makeMirror(ctx, mirrorId, childId, 0, 0);
      const t = cmd.appendChild(ctx, doc.root);
      trashedId = t.id;
      cmd.setText(ctx, trashedId, 'В корзине');
    });
    o.deleteRows([trashedId], true);
    const snapshot = serialize(doc);

    // Mutate document after taking snapshot.
    o.run((ctx) => {
      cmd.setText(ctx, first, 'Изменённый проект');
      const extra = cmd.appendChild(ctx, doc.root);
      cmd.setText(ctx, extra.id, 'Лишнее');
    });
    expect(doc.get(first).text).toBe('Изменённый проект');

    o.restoreFromSnapshot(snapshot);
    checkInvariants(doc);
    expect(doc.get(first).text).toBe('Проект');
    expect(doc.get(first).todo).toBe(true);
    expect(doc.get(first).done).toBe(true);
    expect(doc.get(first).favorite).toBe(true);
    expect(doc.get(childId).text).toBe('Задача');
    expect(doc.get(mirrorId).mirrorOf).toBe(childId);
    expect(doc.get(TRASH).children).toContain(trashedId);
    expect(doc.get(doc.root).children).toHaveLength(2);

    // Undo restores the pre-rollback state.
    o.undo();
    checkInvariants(doc);
    expect(doc.get(first).text).toBe('Изменённый проект');
  });

  it('rejects corrupt snapshot JSON without modifying the document', () => {
    const doc = Doc.withEmptyBullet();
    const o = new Outliner(doc);
    const first = doc.get(doc.root).children[0];
    o.run((ctx) => cmd.setText(ctx, first, 'Целый'));

    expect(() => o.restoreFromSnapshot('{broken')).toThrow();
    expect(doc.get(first).text).toBe('Целый');
    checkInvariants(doc);
  });
});

describe('Google Drive backup auth handling', () => {
  const seedToken = () => {
    localStorage.setItem('listik-gdrive-client-id', 'test-client.apps.googleusercontent.com');
    sessionStorage.setItem('listik-gdrive-token', JSON.stringify({
      value: 'expired-token',
      expiresAt: Date.now() + 60 * 60_000,
    }));
  };

  it('clears cached token on 401 while checking a saved folder', async () => {
    seedToken();
    localStorage.setItem('listik-gdrive-backups-folder-id', 'saved-folder');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));

    await expect(listGoogleDriveBackups()).rejects.toThrow('Сессия Google истекла');
    expect(hasCachedDriveToken()).toBe(false);
    expect(sessionStorage.getItem('listik-gdrive-token')).toBeNull();
  });

  it('clears cached token on 401 while searching or creating backup folders', async () => {
    seedToken();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));

    await expect(listGoogleDriveBackups()).rejects.toThrow('Сессия Google истекла');
    expect(hasCachedDriveToken()).toBe(false);

    // 401 on folder creation during upload also clears the token.
    seedToken();
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response('{}', { status: 401 });
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(uploadBackupToGoogleDrive('{}', { manual: true })).rejects.toThrow('Сессия Google истекла');
    expect(hasCachedDriveToken()).toBe(false);
    expect(backupIssue()).toBe('auth');
  });

  it('sets backupIssue to auth when auto-backup has no cached token', async () => {
    localStorage.setItem('listik-gdrive-client-id', 'test-client.apps.googleusercontent.com');
    const result = await maybeAutoBackup(() => '{}');
    expect(result).toBeNull();
    expect(backupIssue()).toBe('auth');
  });

  it('sets backupIssue to error on non-auth failure and clears it on success', async () => {
    seedToken();
    localStorage.setItem('listik-gdrive-backups-folder-id', 'saved-folder');
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/upload/')) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify({ id: 'saved-folder', trashed: false }), { status: 200 });
    }));

    expect(await maybeAutoBackup(() => '{}')).toBeNull();
    expect(backupIssue()).toBe('error');

    // Now succeed.
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/upload/')) {
        return new Response(JSON.stringify({
          id: 'file-1',
          name: `listik-backup-${localDateKey()}.json`,
          modifiedTime: new Date().toISOString(),
          size: 2,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'saved-folder', trashed: false }), { status: 200 });
    }));

    const uploaded = await maybeAutoBackup(() => '{}');
    expect(uploaded?.id).toBe('file-1');
    expect(backupIssue()).toBeNull();
  });

  it('sets backupIssue to auth on 401 during auto-backup', async () => {
    seedToken();
    localStorage.setItem('listik-gdrive-backups-folder-id', 'saved-folder');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));

    expect(await maybeAutoBackup(() => '{}')).toBeNull();
    expect(hasCachedDriveToken()).toBe(false);
    expect(backupIssue()).toBe('auth');
  });

  it('clears backupIssue when today backup already exists in localStorage', async () => {
    localStorage.setItem('listik-gdrive-client-id', 'test-client.apps.googleusercontent.com');
    expect(await maybeAutoBackup(() => '{}')).toBeNull();
    expect(backupIssue()).toBe('auth');

    localStorage.setItem('listik-gdrive-last-backup', JSON.stringify({
      date: localDateKey(),
      at: new Date().toISOString(),
      name: `listik-backup-${localDateKey()}.json`,
    }));
    expect(await maybeAutoBackup(() => '{}')).toBeNull();
    expect(backupIssue()).toBeNull();
  });
});
