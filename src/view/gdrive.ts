/**
 * Browser-only Google Drive uploader for minimal UI (`drive.file` scope).
 * Files are uploaded privately to the user's own `Listik` folder on Google Drive;
 * only a standard Markdown link `[filename](url)` is stored in the outline.
 */

const CLIENT_ID_KEY = 'listik-gdrive-client-id';
const FOLDER_ID_KEY = 'listik-gdrive-folder-id';
const FOLDER_NAME = 'Listik';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

export interface UploadedFile {
  id: string;
  name: string;
  url: string;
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
  }
}

let cachedToken: { value: string; expiresAt: number } | null = null;
let gisPromise: Promise<void> | null = null;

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
  cachedToken = null;
  try {
    if (clean) localStorage.setItem(CLIENT_ID_KEY, clean);
    else localStorage.removeItem(CLIENT_ID_KEY);
    localStorage.removeItem(FOLDER_ID_KEY);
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

async function requestAccessToken(clientId: string): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.value;
  }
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
        cachedToken = { value: resp.access_token, expiresAt: Date.now() + ttl };
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Не удалось открыть окно входа Google'));
      },
    });
    client.requestAccessToken({ prompt: cachedToken ? '' : 'consent' });
  });
}

async function ensureListikFolder(token: string): Promise<string> {
  try {
    const saved = localStorage.getItem(FOLDER_ID_KEY);
    if (saved) {
      const check = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(saved)}?fields=id,trashed`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (check.ok) {
        const meta = await check.json() as { id?: string; trashed?: boolean };
        if (meta.id && !meta.trashed) return meta.id;
      }
    }
  } catch {
    // Fall through to search/create.
  }

  const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const search = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=1`, {
    headers: { Authorization: `Bearer ${token}` },
  });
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
    cachedToken = null;
    throw new Error('Сессия Google истекла — попробуйте загрузить ещё раз');
  }
  if (!res.ok) throw new Error(`Ошибка загрузки на Google Диск (${res.status})`);
  const data = await res.json() as { id: string; name?: string; webViewLink?: string };
  const url = data.webViewLink || `https://drive.google.com/file/d/${encodeURIComponent(data.id)}/view`;
  return { id: data.id, name: data.name || metadata.name, url };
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
