import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { serialize } from '../persist/serialize';
import {
  authorizeGoogleDrive,
  downloadGoogleDriveBackup,
  listGoogleDriveBackups,
  localDateKey,
  maybeAutoBackup,
  needsDriveAuthForBackup,
  preloadGoogleAuth,
  readLastBackupInfo,
  uploadBackupToGoogleDrive,
  type DriveBackupFile,
  type LastBackupInfo,
} from './gdrive';
import type { Outliner } from './outliner';

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
}

function formatTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BackupDialog(props: {
  o: Outliner;
  open: boolean;
  onClose: () => void;
  onConfigureDrive: () => void;
}) {
  const [backups, setBackups] = createSignal<DriveBackupFile[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [needsClientId, setNeedsClientId] = createSignal(false);
  const [needsAuth, setNeedsAuth] = createSignal(false);
  const [lastBackup, setLastBackup] = createSignal<LastBackupInfo | null>(null);
  const [confirming, setConfirming] = createSignal<DriveBackupFile | null>(null);

  const handleErr = (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'NO_CLIENT_ID') {
      setNeedsClientId(true);
      setNeedsAuth(false);
      setError('Укажите Google Client ID в настройках Google Диска.');
    } else {
      setNeedsClientId(false);
      setNeedsAuth(needsDriveAuthForBackup());
      setError(msg);
    }
  };

  const refresh = async () => {
    setLoading(true);
    setError(null);
    setNeedsClientId(false);
    try {
      let created: DriveBackupFile | null = null;
      if (!props.o.readOnly && readLastBackupInfo()?.date !== localDateKey()) {
        created = await maybeAutoBackup(() => serialize(props.o.doc));
        if (created) props.o.notify(`Резервная копия «${created.name}» сохранена`);
      }
      const list = await listGoogleDriveBackups();
      setNeedsAuth(false);
      setBackups(created ? [created, ...list.filter((b) => b.id !== created!.id)] : list);
      setLastBackup(readLastBackupInfo());
    } catch (err) {
      handleErr(err);
    } finally {
      setLoading(false);
    }
  };

  const authorizeAndBackup = async () => {
    setBusy(true);
    setError(null);
    setNeedsClientId(false);
    try {
      await authorizeGoogleDrive();
      setNeedsAuth(false);
      const created = !props.o.readOnly ? await maybeAutoBackup(() => serialize(props.o.doc)) : null;
      if (created) props.o.notify(`Резервная копия «${created.name}» сохранена`);
      setLastBackup(readLastBackupInfo());
      const list = await listGoogleDriveBackups();
      setBackups(created ? [created, ...list.filter((b) => b.id !== created.id)] : list);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const createBackupNow = async () => {
    setBusy(true);
    setError(null);
    setNeedsClientId(false);
    try {
      const created = await uploadBackupToGoogleDrive(serialize(props.o.doc), { manual: true });
      setNeedsAuth(false);
      setLastBackup(readLastBackupInfo());
      setBackups((prev) => [created, ...prev.filter((b) => b.id !== created.id)]);
      props.o.notify(`Резервная копия «${created.name}» сохранена`);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  const confirmRestore = async (file: DriveBackupFile) => {
    if (props.o.readOnly) return;
    setBusy(true);
    setError(null);
    setNeedsClientId(false);
    try {
      const json = await downloadGoogleDriveBackup(file.id);
      props.o.restoreFromSnapshot(json);
      setConfirming(null);
      props.onClose();
      props.o.notify('База восстановлена из резервной копии');
    } catch (err) {
      handleErr(err);
    } finally {
      setBusy(false);
    }
  };

  createEffect(() => {
    if (!props.open) return;
    preloadGoogleAuth();
    setConfirming(null);
    setError(null);
    setNeedsClientId(false);
    setLastBackup(readLastBackupInfo());
    if (needsDriveAuthForBackup()) {
      setNeedsAuth(true);
      setBackups([]);
    } else {
      setNeedsAuth(false);
      void refresh();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (confirming()) setConfirming(null);
        else props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  return (
    <Show when={props.open}>
      <div class="omnibox-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
        <div
          class="minimal-drive-dialog minimal-backup-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Резервные копии"
        >
          <div class="minimal-drive-title">Резервные копии</div>
          <p class="minimal-drive-desc">
            Автоматический бэкап выполняется раз в день в папку <code>Listik/Backups</code> на Google Диске.
          </p>
          <div class="minimal-backup-status">
            <Show when={lastBackup()} fallback="Последний бэкап: ещё не создавался">
              {(info) => <>Последний бэкап: {formatTime(info().at)}</>}
            </Show>
          </div>
          <div class="minimal-backup-toolbar">
            <button
              type="button"
              class="minimal-drive-btn primary"
              data-action="minimal.backups.create"
              disabled={busy() || loading()}
              onClick={() => void createBackupNow()}
            >
              {busy() ? 'Сохраняю…' : 'Создать бэкап сейчас'}
            </button>
            <button
              type="button"
              class="minimal-drive-btn"
              data-action="minimal.backups.refresh"
              disabled={busy() || loading()}
              onClick={() => void refresh()}
            >
              Обновить
            </button>
          </div>
          <Show when={needsAuth() && !needsClientId()}>
            <div class="minimal-backup-auth" role="status">
              <p>
                Сессия Google Диска не активна — авторизуйтесь, чтобы сразу создать сегодняшнюю резервную копию и увидеть список.
              </p>
              <button
                type="button"
                class="minimal-drive-btn primary"
                data-action="minimal.backups.authorize"
                disabled={busy() || loading()}
                onClick={() => void authorizeAndBackup()}
              >
                {busy() ? 'Подключаюсь…' : 'Войти в Google Диск'}
              </button>
            </div>
          </Show>
          <Show when={error()}>
            {(msg) => (
              <div class="minimal-backup-error" role="alert">
                <span>{msg()}</span>
                <Show when={needsClientId()}>
                  <button
                    type="button"
                    class="minimal-drive-btn"
                    onClick={props.onConfigureDrive}
                  >
                    Настроить Google Диск
                  </button>
                </Show>
              </div>
            )}
          </Show>
          <Show when={confirming()}>
            {(file) => (
              <div class="minimal-backup-confirm" role="alertdialog" aria-label="Подтверждение отката">
                <p>
                  Откатить базу к копии «{file().name}»? Текущее состояние можно будет вернуть отменой (Ctrl/Cmd+Z).
                </p>
                <div class="minimal-drive-actions">
                  <button type="button" class="minimal-drive-btn" disabled={busy()} onClick={() => setConfirming(null)}>
                    Отмена
                  </button>
                  <button
                    type="button"
                    class="minimal-drive-btn minimal-backup-danger"
                    data-action="minimal.backups.confirm-restore"
                    disabled={busy() || props.o.readOnly}
                    onClick={() => void confirmRestore(file())}
                  >
                    {busy() ? 'Восстанавливаю…' : 'Подтвердить откат'}
                  </button>
                </div>
              </div>
            )}
          </Show>
          <div class="minimal-backup-list">
            <Show when={loading()}>
              <p class="minimal-drive-desc">Загружаю список копий…</p>
            </Show>
            <Show when={!loading() && !needsAuth() && backups().length === 0 && !error()}>
              <p class="minimal-drive-desc">В папке <code>Listik/Backups</code> пока нет копий.</p>
            </Show>
            <For each={backups()}>
              {(file) => (
                <div class="minimal-backup-item">
                  <div class="minimal-backup-meta">
                    <div class="minimal-backup-name">{file.name}</div>
                    <div class="minimal-backup-sub">{formatTime(file.modifiedTime)} · {formatBytes(file.size)}</div>
                  </div>
                  <button
                    type="button"
                    class="minimal-drive-btn"
                    data-action="minimal.backups.restore"
                    disabled={busy() || props.o.readOnly}
                    onClick={() => setConfirming(file)}
                  >
                    Откатиться
                  </button>
                </div>
              )}
            </For>
          </div>
          <div class="minimal-drive-actions">
            <button type="button" class="minimal-drive-btn" onClick={props.onClose}>Закрыть</button>
          </div>
        </div>
      </div>
    </Show>
  );
}
