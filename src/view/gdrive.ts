import { createSignal } from 'solid-js';

/**
 * Browser-only Google Drive uploader for minimal UI (`drive.file` scope).
 * Files are uploaded privately to the user's own `Listik` folder on Google Drive;
 * only a standard Markdown link `[filename](url)` is stored in the outline.
 */

const CLIENT_ID_KEY = 'listik-gdrive-client-id';
const FOLDER_ID_KEY = 'listik-gdrive-folder-id';
const BACKUPS_FOLDER_ID_KEY = 'listik-gdrive-backups-folder-id';
const TOKEN_CACHE_KEY = 'listik-gdrive-token';
const LAST_BACKUP_KEY = 'listik-gdrive-last-backup';
const EVER_AUTHORIZED_KEY = 'listik-gdrive-ever-authorized';
const FOLDER_NAME = 'Listik';
const BACKUPS_FOLDER_NAME = 'Backups';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

export type AutoBackupIssue = 'auth' | 'error' | null;

const [backupIssue, setBackupIssue] = createSignal<AutoBackupIssue>(null);
export { backupIssue };

export function resetBackupIssue(): void {
  setBackupIssue(null);
}

export interface UploadedFile {
  id: string;
  name: string;
  url: string;
}

export interface DriveBackupFile {
  id: string;
  name: string;
  modifiedTime: string;
  size: number;
}

export interface LastBackupInfo {
  date: string;
  at: string;
  name?: string;
}

export interface DriveBackupAdapter {
  uploadBackup(name: string, content: string): Promise<DriveBackupFile>;
  listBackups(): Promise<DriveBackupFile[]>;
  downloadBackup(id: string): Promise<string>;
}

export type DriveUploader = (file: File) => Promise<UploadedFile>;

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; expires_in?: number; error?: string; error_description?: string }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }): { requestAccessToken(opts?: { prompt?: string }): void };
        };
      };
    };
    __listikDriveUpload?: DriveUploader;
    __listikDriveBackups?: DriveBackupAdapter;
    webkit?: {
      messageHandlers?: {
        listikGoogleAuth?: { postMessage(body: unknown): void };
      };
    };
    __listikGoogleAuthResolve?: (resp: { requestId: string; token?: string; expiresIn?: number; error?: string }) => void;
  }
}

let nativeAuthSeq = 0;
const nativeAuthPending = new Map<string, { resolve: (r: { token: string; expiresIn: number }) => void; reject: (e: Error) => void }>();

export function requestNativeGoogleToken(scope: string, silent: boolean): Promise<{ token: string; expiresIn: number }> | null {
  if (typeof window === 'undefined') return null;
  const handler = window.webkit?.messageHandlers?.listikGoogleAuth;
  if (!handler) return null;
  window.__listikGoogleAuthResolve = (resp) => {
    const entry = nativeAuthPending.get(resp.requestId);
    if (!entry) return;
    nativeAuthPending.delete(resp.requestId);
    if (resp.token) {
      entry.resolve({ token: resp.token, expiresIn: resp.expiresIn ?? 3500 });
    } else {
      entry.reject(new Error(resp.error || 'Вход в Google отменён'));
    }
  };
  const requestId = `ga-${++nativeAuthSeq}`;
  return new Promise((resolve, reject) => {
    nativeAuthPending.set(requestId, { resolve, reject });
    handler.postMessage(JSON.stringify({ requestId, scope, silent }));
  });
}

let cachedToken: { value: string; expiresAt: number } | null = null;
let gisPromise: Promise<void> | null = null;
let autoBackupInFlight: Promise<DriveBackupFile | null> | null = null;

function readSessionToken(): { value: string; expiresAt: number } | null {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) return cachedToken;
  try {
    const raw = sessionStorage.getItem(TOKEN_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { value?: string; expiresAt?: number };
    if (typeof parsed.value === 'string' && typeof parsed.expiresAt === 'number' && Date.now() < parsed.expiresAt - 60_000) {
      cachedToken = { value: parsed.value, expiresAt: parsed.expiresAt };
      return cachedToken;
    }
  } catch {
    // Ignore storage errors.
  }
  return null;
}

function saveSessionToken(token: { value: string; expiresAt: number } | null): void {
  cachedToken = token;
  try {
    if (token) sessionStorage.setItem(TOKEN_CACHE_KEY, JSON.stringify(token));
    else sessionStorage.removeItem(TOKEN_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function hasCachedDriveToken(): boolean {
  return readSessionToken() !== null;
}

export function needsDriveAuthForBackup(): boolean {
  return !window.__listikDriveBackups && !hasCachedDriveToken();
}

export function preloadGoogleAuth(): void {
  if (!window.__listikDriveBackups && !window.webkit?.messageHandlers?.listikGoogleAuth && readDriveClientId()) {
    void loadGis().catch(() => { /* retry on click */ });
  }
}

export async function authorizeGoogleDrive(): Promise<void> {
  if (window.__listikDriveBackups) return;
  const clientId = readDriveClientId();
  if (!clientId) throw new Error('NO_CLIENT_ID');
  await requestAccessToken(clientId, false);
}

function hasEverAuthorizedDrive(): boolean {
  try {
    return !!(
      localStorage.getItem(EVER_AUTHORIZED_KEY)
      || localStorage.getItem(FOLDER_ID_KEY)
      || localStorage.getItem(LAST_BACKUP_KEY)
    );
  } catch {
    return false;
  }
}

export function localDateKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function backupFileName(manual: boolean, d = new Date()): string {
  const date = localDateKey(d);
  if (!manual) return `listik-backup-${date}.json`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `listik-backup-${date}_${hh}-${mm}-${ss}.json`;
}

export function readLastBackupInfo(): LastBackupInfo | null {
  try {
    const raw = localStorage.getItem(LAST_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastBackupInfo>;
    if (typeof parsed.date === 'string' && typeof parsed.at === 'string') {
      return { date: parsed.date, at: parsed.at, ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}) };
    }
  } catch {
    // Ignore storage errors.
  }
  return null;
}

function writeLastBackupInfo(info: LastBackupInfo): void {
  try {
    localStorage.setItem(LAST_BACKUP_KEY, JSON.stringify(info));
  } catch {
    // Ignore storage errors.
  }
}

const DEFAULT_CLIENT_ID = '788257603277-ahcnkaccnjjj3uqapreo0576bhpvji29.apps.googleusercontent.com';

function defaultClientId(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return (env?.VITE_GOOGLE_CLIENT_ID ?? DEFAULT_CLIENT_ID).trim();
}

export function readDriveClientId(): string {
  try {
    const saved = localStorage.getItem(CLIENT_ID_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  return defaultClientId();
}

export function writeDriveClientId(clientId: string): void {
  const clean = clientId.trim();
  saveSessionToken(null);
  setBackupIssue(null);
  try {
    if (clean) localStorage.setItem(CLIENT_ID_KEY, clean);
    else localStorage.removeItem(CLIENT_ID_KEY);
    localStorage.removeItem(FOLDER_ID_KEY);
    localStorage.removeItem(BACKUPS_FOLDER_ID_KEY);
    localStorage.removeItem(EVER_AUTHORIZED_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/** Formats an uploaded file as a safe Markdown link `[name](url)`. */
export function formatDriveLink(name: string, url: string): string {
  const safeName = (name.trim() || 'file').replace(/[[\]\r\n]/g, '_');
  const safeUrl = url.trim().replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `[${safeName}](${safeUrl})`;
}

function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  gisPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisPromise = null;
      reject(new Error('Не удалось загрузить Google Identity Services (проверьте сеть)'));
    };
    document.head.appendChild(script);
  });
  return gisPromise;
}

async function requestAccessToken(clientId: string, silent = false): Promise<string> {
  const existing = readSessionToken();
  if (existing) return existing.value;
  const nativeToken = requestNativeGoogleToken(SCOPE, silent);
  if (nativeToken) {
    const { token, expiresIn } = await nativeToken;
    const ttl = Math.max(60, Number(expiresIn) || 3500) * 1000;
    saveSessionToken({ value: token, expiresAt: Date.now() + ttl });
    try { localStorage.setItem(EVER_AUTHORIZED_KEY, '1'); } catch { /* noop */ }
    return token;
  }
  if (silent) throw new Error('NO_SILENT_TOKEN');
  await loadGis();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) throw new Error('Google OAuth недоступен в этом браузере');
  return new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Вход в Google отменён'));
          return;
        }
        const ttl = Math.max(60, Number(resp.expires_in) || 3500) * 1000;
        saveSessionToken({ value: resp.access_token, expiresAt: Date.now() + ttl });
        try { localStorage.setItem(EVER_AUTHORIZED_KEY, '1'); } catch { /* noop */ }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Не удалось открыть окно входа Google'));
      },
    });
    client.requestAccessToken({ prompt: cachedToken || hasEverAuthorizedDrive() ? '' : 'consent' });
  });
}

function assertDriveAuth(res: Response): void {
  if (res.status === 401) {
    saveSessionToken(null);
    setBackupIssue('auth');
    throw new Error('Сессия Google истекла — повторите вход');
  }
}

async function ensureListikFolder(token: string): Promise<string> {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(FOLDER_ID_KEY);
  } catch {
    // Ignore storage errors.
  }
  if (saved) {
    let check: Response | null = null;
    try {
      check = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(saved)}?fields=id,trashed`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // Fall through to search/create.
    }
    if (check) {
      assertDriveAuth(check);
      if (check.ok) {
        const meta = await check.json() as { id?: string; trashed?: boolean };
        if (meta.id && !meta.trashed) return meta.id;
      }
    }
  }

  const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const search = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assertDriveAuth(search);
  if (search.ok) {
    const data = await search.json() as { files?: { id: string }[] };
    if (data.files?.[0]?.id) {
      try { localStorage.setItem(FOLDER_ID_KEY, data.files[0].id); } catch { /* noop */ }
      return data.files[0].id;
    }
  }

  const create = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  assertDriveAuth(create);
  if (!create.ok) throw new Error(`Не удалось создать папку ${FOLDER_NAME} на Google Диске (${create.status})`);
  const created = await create.json() as { id: string };
  try { localStorage.setItem(FOLDER_ID_KEY, created.id); } catch { /* noop */ }
  return created.id;
}

/** Uploads `file` privately into the user's `Listik` folder on Google Drive. */
export async function uploadToGoogleDrive(file: File): Promise<UploadedFile> {
  if (window.__listikDriveUpload) return window.__listikDriveUpload(file);
  const clientId = readDriveClientId();
  if (!clientId) {
    throw new Error('NO_CLIENT_ID');
  }
  const token = await requestAccessToken(clientId);
  const folderId = await ensureListikFolder(token);
  const metadata = {
    name: file.name || `file-${Date.now()}`,
    parents: [folderId],
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', file);

  const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (res.status === 401) {
    saveSessionToken(null);
    throw new Error('Сессия Google истекла — попробуйте загрузить ещё раз');
  }
  if (!res.ok) throw new Error(`Ошибка загрузки на Google Диск (${res.status})`);
  const data = await res.json() as { id: string; name?: string; webViewLink?: string };
  const url = data.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(data.id)}/view`;
  return { id: data.id, name: data.name || metadata.name, url };
}

async function ensureBackupsFolder(token: string): Promise<string> {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(BACKUPS_FOLDER_ID_KEY);
  } catch {
    // Ignore storage errors.
  }
  if (saved) {
    let check: Response | null = null;
    try {
      check = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(saved)}?fields=id,trashed`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // Fall through to search/create.
    }
    if (check) {
      assertDriveAuth(check);
      if (check.ok) {
        const meta = await check.json() as { id?: string; trashed?: boolean };
        if (meta.id && !meta.trashed) return meta.id;
      }
    }
  }

  const parentId = await ensureListikFolder(token);
  const q = encodeURIComponent(`'${parentId}' in parents and name='${BACKUPS_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const search = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assertDriveAuth(search);
  if (search.ok) {
    const data = await search.json() as { files?: { id: string }[] };
    if (data.files?.[0]?.id) {
      try { localStorage.setItem(BACKUPS_FOLDER_ID_KEY, data.files[0].id); } catch { /* noop */ }
      return data.files[0].id;
    }
  }

  const create = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: BACKUPS_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    }),
  });
  assertDriveAuth(create);
  if (!create.ok) throw new Error(`Не удалось создать папку ${BACKUPS_FOLDER_NAME} на Google Диске (${create.status})`);
  const created = await create.json() as { id: string };
  try { localStorage.setItem(BACKUPS_FOLDER_ID_KEY, created.id); } catch { /* noop */ }
  return created.id;
}

/** Uploads a JSON database snapshot into `Listik/Backups` on Google Drive. */
export async function uploadBackupToGoogleDrive(
  json: string,
  opts: { manual?: boolean; silent?: boolean } = {},
): Promise<DriveBackupFile> {
  const now = new Date();
  const name = backupFileName(!!opts.manual, now);
  if (window.__listikDriveBackups) {
    const file = await window.__listikDriveBackups.uploadBackup(name, json);
    writeLastBackupInfo({ date: localDateKey(now), at: file.modifiedTime || now.toISOString(), name: file.name });
    setBackupIssue(null);
    return file;
  }
  const clientId = readDriveClientId();
  if (!clientId) throw new Error('NO_CLIENT_ID');
  const token = await requestAccessToken(clientId, !!opts.silent);
  const folderId = await ensureBackupsFolder(token);
  const metadata = { name, mimeType: 'application/json', parents: [folderId] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', new Blob([json], { type: 'application/json' }), name);

  const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (res.status === 401) {
    saveSessionToken(null);
    setBackupIssue('auth');
    throw new Error('Сессия Google истекла — повторите вход');
  }
  if (!res.ok) throw new Error(`Ошибка сохранения бэкапа на Google Диск (${res.status})`);
  const data = await res.json() as { id: string; name?: string; modifiedTime?: string; size?: string | number };
  const file: DriveBackupFile = {
    id: data.id,
    name: data.name || name,
    modifiedTime: data.modifiedTime || now.toISOString(),
    size: Number(data.size) || json.length,
  };
  writeLastBackupInfo({ date: localDateKey(now), at: file.modifiedTime, name: file.name });
  setBackupIssue(null);
  return file;
}

/** Lists backup files stored in `Listik/Backups`, newest first. */
export async function listGoogleDriveBackups(): Promise<DriveBackupFile[]> {
  if (window.__listikDriveBackups) return window.__listikDriveBackups.listBackups();
  const clientId = readDriveClientId();
  if (!clientId) throw new Error('NO_CLIENT_ID');
  const token = await requestAccessToken(clientId);
  const folderId = await ensureBackupsFolder(token);
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime%20desc&pageSize=50&fields=files(id,name,modifiedTime,size)`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (res.status === 401) {
    saveSessionToken(null);
    setBackupIssue('auth');
    throw new Error('Сессия Google истекла — повторите вход');
  }
  if (!res.ok) throw new Error(`Не удалось получить список бэкапов (${res.status})`);
  const data = await res.json() as { files?: { id: string; name?: string; modifiedTime?: string; size?: string | number }[] };
  return (data.files ?? []).map((f) => ({
    id: f.id,
    name: f.name || f.id,
    modifiedTime: f.modifiedTime || '',
    size: Number(f.size) || 0,
  }));
}

/** Downloads a backup JSON snapshot from Google Drive by file id. */
export async function downloadGoogleDriveBackup(fileId: string): Promise<string> {
  if (window.__listikDriveBackups) return window.__listikDriveBackups.downloadBackup(fileId);
  const clientId = readDriveClientId();
  if (!clientId) throw new Error('NO_CLIENT_ID');
  const token = await requestAccessToken(clientId);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    saveSessionToken(null);
    setBackupIssue('auth');
    throw new Error('Сессия Google истекла — повторите вход');
  }
  if (!res.ok) throw new Error(`Не удалось скачать бэкап (${res.status})`);
  return res.text();
}

/** Performs at most one automatic backup per local calendar day when a cached token (or test adapter) is available. */
export function maybeAutoBackup(getSnapshotJson: () => string): Promise<DriveBackupFile | null> {
  if (autoBackupInFlight) return autoBackupInFlight;
  if (readLastBackupInfo()?.date === localDateKey()) {
    setBackupIssue(null);
    return Promise.resolve(null);
  }
  if (!window.__listikDriveBackups) {
    if (!readDriveClientId()) {
      setBackupIssue('error');
      return Promise.resolve(null);
    }
    if (!hasCachedDriveToken()) {
      setBackupIssue('auth');
      return Promise.resolve(null);
    }
  }
  autoBackupInFlight = uploadBackupToGoogleDrive(getSnapshotJson(), { manual: false, silent: true })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      setBackupIssue(msg === 'NO_SILENT_TOKEN' || msg.includes('Сессия Google истекла') ? 'auth' : 'error');
      return null;
    })
    .finally(() => { autoBackupInFlight = null; });
  return autoBackupInFlight;
}

/** Opens the system file picker and returns chosen files (empty array if cancelled). */
export function pickAnyFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}
