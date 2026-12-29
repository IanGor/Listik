import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
import { chooseTheme, theme, themes } from './appearance';
import { version } from '../../package.json';
import type { Outliner } from './outliner';
import { MOD, phone, touchCapable } from './screen';
import { describeSync } from './SyncDialog';
import { downloadBranchHtml } from './export-html';
import { backupIssue } from './gdrive';
import { TEXT_SCALE_DEFAULT, TEXT_SCALE_MAX, TEXT_SCALE_MIN, resetTextScale, stepTextScale, textScalePercent } from './textsize';

/**
 * A menu item's symbol, at the end of its line as in Apple's menus: thin
 * line drawings in the manner of SF Symbols, the text's colour.
 */
export function Symbol(props: { children: JSX.Element }) {
  return (
    <svg class="menu-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {props.children}
    </svg>
  );
}

// A note being written (square.and.pencil): the tray is the header's Inbox, a place, not this action.
export const WriteIcon = () => <Symbol><path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" /><path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z" /></Symbol>;
const OPEN = () => <Symbol><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M12 17v-6M9 14l3-3 3 3" /></Symbol>;
const CHECK = () => <Symbol><path d="M5 12.5l4.5 4.5L19 7.5" /></Symbol>;
const TRASH = () => <Symbol><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></Symbol>;
const CLOUD = () => <Symbol><path d="M17.5 19a4.5 4.5 0 1 0-1.4-8.78A6 6 0 0 0 4.6 12.6 3.5 3.5 0 0 0 6.5 19z" /></Symbol>;
const REPLACE = () => <Symbol><path d="m17 3 4 4-4 4" /><path d="M3 11V9a2 2 0 0 1 2-2h16" /><path d="m7 21-4-4 4-4" /><path d="M21 13v2a2 2 0 0 1-2 2H3" /></Symbol>;

/**
 * The document menu: quick capture, Google Drive attachments, completed tasks
 * visibility, trash, and sync settings. Sync status appears inside the menu.
 */
export function DocumentMenu(props: {
  o: Outliner;
  onAttachFile?: () => void;
  onConfigureDrive?: () => void;
  onOpenBackups?: () => void;
  onOpenAutoReplace?: () => void;
}) {
  const o = props.o;
  const [open, setOpen] = createSignal(false);
  const backupAttention = () => !o.readOnly && !!props.onOpenBackups && backupIssue() !== null;
  const backupIssueTitle = () => (backupIssue() === 'auth'
    ? 'Требуется вход в Google Диск для резервной копии'
    : 'Не удалось создать резервную копию');
  const menuTitle = () => {
    const parts: string[] = [];
    if (o.syncing()) parts.push(`Документ. ${describeSync(o.syncStatus())}`);
    if (backupAttention()) parts.push(backupIssueTitle());
    return parts.length ? parts.join(' · ') : 'Меню документа';
  };
  let root!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const items = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.menu button:not(:disabled)')).filter((item) => item.getClientRects().length > 0);
  const focusEdge = (last = false) => queueMicrotask(() => { const list = items(); (last ? list.at(-1) : list[0])?.focus(); });

  const close = () => setOpen(false);
  const onPointerDown = (e: PointerEvent) => {
    if (!root.contains(e.target as Node)) close();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !open() || !root.contains(e.target as Node)) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); close(); trigger.focus();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      const list = items(); const index = list.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    } else if (e.key === 'Tab') {
      // Resolve the next outside stop before unmounting the focused menu item.
      const stops = Array.from(document.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"], a[href]')).filter((el) => el.getClientRects().length && !el.closest('.menu'));
      const index = stops.indexOf(trigger);
      const next = e.shiftKey ? trigger : stops[index + 1];
      if (next) { e.preventDefault(); close(); next.focus(); }
      else close();
    }
  };
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  onCleanup(() => {
    document.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div class="menu-anchor" ref={root}>
      <button ref={trigger} data-action="Menu.1"
        type="button"
        class="icon-button menu-button"
        classList={{ 'has-attention': backupAttention() }}
        title={menuTitle()}
        aria-label="Меню документа"
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={(e) => { const show = !open(); setOpen(show); if (show && e.detail === 0) focusEdge(); }}
        onKeyDown={(e) => { if (!open() && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); e.stopPropagation(); setOpen(true); focusEdge(e.key === 'ArrowUp'); } }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.7" />
          <circle cx="12" cy="12" r="1.7" />
          <circle cx="19" cy="12" r="1.7" />
        </svg>
        <Show when={backupAttention()}>
          <span class="menu-badge" data-backup-issue={backupIssue() ?? undefined} aria-hidden="true" />
        </Show>
      </button>
      <Show when={open()}>
        <div class="menu" role="menu">
          <Show when={!o.readOnly && !touchCapable()}>
            <button
              type="button"
              role="menuitem"
              data-action="minimal.capture"
              onClick={() => {
                close();
                o.openCapture();
              }}
            >
              Записать в Inbox
              <span class="hint">{MOD}+Shift+Space</span>
              <WriteIcon />
            </button>
          </Show>
          <Show when={!o.readOnly && props.onAttachFile}>
            <button
              type="button"
              role="menuitem"
              data-action="minimal.attach-file"
              onClick={() => {
                close();
                props.onAttachFile?.();
              }}
            >
              Прикрепить файл…
              <OPEN />
            </button>
          </Show>
          <Show when={!o.readOnly && props.onConfigureDrive}>
            <button
              type="button"
              role="menuitem"
              data-action="minimal.gdrive"
              onClick={() => {
                close();
                props.onConfigureDrive?.();
              }}
            >
              Google Диск…
              <CLOUD />
            </button>
          </Show>
          <Show when={!o.readOnly && props.onOpenBackups}>
            <button
              type="button"
              role="menuitem"
              classList={{ attention: backupAttention() }}
              data-action="minimal.backups"
              onClick={() => {
                close();
                props.onOpenBackups?.();
              }}
            >
              Резервные копии…
              <Show when={backupAttention()}>
                <span class="hint attention">
                  {backupIssue() === 'auth' ? 'Нужен вход' : 'Ошибка бэкапа'}
                </span>
              </Show>
              <CLOUD />
            </button>
          </Show>
          <Show when={!o.readOnly && props.onOpenAutoReplace}>
            <button
              type="button"
              role="menuitem"
              data-action="minimal.autoreplace"
              onClick={() => {
                close();
                props.onOpenAutoReplace?.();
              }}
            >
              Автозамены…
              <REPLACE />
            </button>
          </Show>
          <button
            type="button"
            role="menuitem"
            data-action="minimal.export-html"
            onClick={() => {
              close();
              try { downloadBranchHtml(o); }
              catch { o.notify('Не удалось экспортировать ветку'); }
            }}
          >
            Экспорт ветки в HTML
            <OPEN />
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={o.hideCompleted()}
            data-action="minimal.hide-completed"
            onClick={() => {
              o.toggleHideCompleted();
              close();
              trigger.focus();
            }}
          >
            Скрыть выполненные
            <Show when={!phone()}><span class="hint">{MOD}+Shift+O</span></Show>
            <Show when={o.hideCompleted()}><CHECK /></Show>
          </button>
          <div class="theme-picker" role="group" aria-label="Тема">
            <For each={Object.keys(themes) as (keyof typeof themes)[]}>
              {(value) => (
                <button type="button" role="menuitemradio" aria-checked={theme() === value}
                  onClick={() => chooseTheme(value)}>{themes[value]}</button>
              )}
            </For>
          </div>
          <div class="menu-stepper" role="group" aria-label="Размер текста">
            <span class="menu-stepper-label">Размер текста</span>
            <button
              type="button"
              class="step"
              data-action="minimal.text-smaller"
              aria-label="Уменьшить текст"
              disabled={textScalePercent() <= TEXT_SCALE_MIN}
              onClick={() => stepTextScale(-1)}
            >
              −
            </button>
            <button
              type="button"
              class="step step-value"
              classList={{ custom: textScalePercent() !== TEXT_SCALE_DEFAULT }}
              data-action="minimal.text-reset"
              aria-label="Сбросить размер текста на 100%"
              title="Сбросить на 100%"
              onClick={() => resetTextScale()}
            >
              {textScalePercent()}%
            </button>
            <button
              type="button"
              class="step"
              data-action="minimal.text-larger"
              aria-label="Увеличить текст"
              disabled={textScalePercent() >= TEXT_SCALE_MAX}
              onClick={() => stepTextScale(1)}
            >
              +
            </button>
          </div>
          <button
            type="button"
            role="menuitem"
            data-action="minimal.trash"
            onClick={() => {
              close();
              o.showTrash();
            }}
          >
            {o.trashOpen() ? 'Скрыть корзину' : 'Корзина'}
            <Show when={!o.trashOpen() && o.deleted().length}>
              <span class="hint">{o.deleted().length}</span>
            </Show>
            <TRASH />
          </button>
          <Show when={o.opened && !o.readOnly}>
            <div class="menu-sep" role="separator" />
            <Show when={o.syncing()}>
              <p class="menu-note">{describeSync(o.syncStatus())}</p>
            </Show>
            <button
              data-action="Menu.12"
              type="button"
              role="menuitem"
              onClick={() => {
                close();
                o.showSync();
              }}
            >
              Синхронизация…
              <CLOUD />
            </button>
          </Show>
          <div class="menu-sep" role="separator" />
          <p class="menu-note">Версия {version}</p>
        </div>
      </Show>
    </div>
  );
}
