import { For, Show, createSignal, onCleanup } from 'solid-js';
import * as cmd from '../model/commands';
import { markdownOf } from '../model/outline-text';
import { nodeOf } from '../model/rows';
import { serializeSelectedSubtrees } from './outline-clipboard';
import type { Outliner } from './outliner';

function Icon(props: { paths: string[] }) {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <For each={props.paths}>{(d) => <path d={d} />}</For>
    </svg>
  );
}

const SELECT_ALL_ICON = ['M4 6h16', 'M4 12h16', 'M4 18h10', 'M16 17l2 2 4-4'];
const COPY_ICON = ['M9 9h10v10H9z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'];
const CHECK_ICON = ['M5 12.5l4.2 4.2L19 7'];
const CUT_ICON = ['M6 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M6 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M20 4L8.12 15.88', 'M14.47 14.48L20 20', 'M8.12 8.12L12 12'];
const TASK_ICON = ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M8.5 12.2l2.3 2.3 4.7-5'];
const OUTDENT_ICON = ['M4 6v12', 'M20 12H9', 'M13 8l-4 4 4 4'];
const INDENT_ICON = ['M20 6v12', 'M4 12h11', 'M11 8l4 4-4 4'];
const UP_ICON = ['M12 19V5', 'M6 11l6-6 6 6'];
const DOWN_ICON = ['M12 5v14', 'M6 13l6 6 6-6'];
const DELETE_ICON = ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12', 'M9 7V4h6v3'];

/** The same block commands as the keyboard, reachable by touch and buttons. */
export function SelectionBar(props: { o: Outliner; minimal?: boolean }) {
  const o = props.o;
  const roots = () => o.selectionRoots();
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));

  const flashCopied = () => {
    clearTimeout(copiedTimer);
    setCopied(true);
    copiedTimer = setTimeout(() => setCopied(false), 900);
  };

  const copy = () => {
    const text = props.minimal ? serializeSelectedSubtrees(o).plain : markdownOf(o.doc, roots().map(nodeOf));
    return navigator.clipboard?.writeText(text)
      .then(() => { if (props.minimal) flashCopied(); else o.notify('Скопировано'); }, () => { if (!props.minimal) o.notify('Не удалось скопировать'); });
  };
  const cut = () => {
    const targetRoots = roots();
    if (!targetRoots.length) return;
    void copy();
    o.deleteRows(targetRoots);
  };
  const visible = () => (props.minimal ? !!o.selection()?.touch : !!o.selection());

  const scrolling = (el: HTMLElement) => {
    const more = () => el.classList.toggle('more', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    el.addEventListener('scroll', more, { passive: true });
    const observer = new ResizeObserver(more);
    observer.observe(el);
    more();
    onCleanup(() => observer.disconnect());
  };

  const allTasked = () => {
    o.tasksVersion();
    const r = roots();
    return r.length > 0 && r.every((key) => o.contentOf(key).todo);
  };

  return <Show when={visible()}>
    <Show
      when={props.minimal}
      fallback={
        <div class="selectionbar" role="toolbar" aria-label="Выделенные пункты" onMouseDown={(e) => e.preventDefault()}>
          <button type="button" data-action="SelectionBar.1" onClick={() => o.select(null)}>Готово</button>
          <span aria-live="polite">Выбрано: {o.selectedSet().size}</span>
          <button type="button" data-action="SelectionBar.2" onClick={() => {
            if (o.rows.length) o.select({ anchor: o.rows.ids[0], head: o.rows.ids[o.rows.length - 1] });
          }}>Выделить всё</button>
          <button type="button" data-action="SelectionBar.3" onClick={() => void copy()}>Копировать</button>
          <Show when={!o.readOnly}>
            <button type="button" data-action="SelectionBar.4" onClick={() => o.openMove(roots())}>Переместить в…</button>
            <button type="button" data-action="SelectionBar.5" onClick={() => o.run((ctx) => cmd.moveUpMany(ctx, roots()))}>Вверх</button>
            <button type="button" data-action="SelectionBar.6" onClick={() => o.run((ctx) => cmd.moveDownMany(ctx, roots()))}>Вниз</button>
            <button type="button" data-action="SelectionBar.7" onClick={() => o.run((ctx) => cmd.outdentMany(ctx, roots()))}>Вынести</button>
            <button type="button" data-action="SelectionBar.8" onClick={() => o.run((ctx) => cmd.indentMany(ctx, roots()))}>Вложить</button>
            <button type="button" data-action="SelectionBar.9" onClick={() => o.toggleTask(roots())}>Задача</button>
            <button type="button" data-action="SelectionBar.10" onClick={() => o.untask(roots())}>Убрать чекбоксы</button>
            <button type="button" data-action="SelectionBar.11" onClick={() => {
              const tasks = roots().filter((key) => o.contentOf(key).todo);
              if (tasks.length) o.toggleDone(tasks);
            }}>Выполнено</button>
            <button type="button" data-action="SelectionBar.12" class="destructive" onClick={() => o.deleteRows(roots())}>Удалить</button>
          </Show>
        </div>
      }
    >
      <div class="selectionbar minimal-selectionbar" role="toolbar" aria-label="Выделенные пункты" onMouseDown={(e) => e.preventDefault()}>
        <div class="selectionbar-lead">
          <button type="button" class="selectionbar-done" data-action="SelectionBar.1" onClick={() => o.select(null)}>Готово</button>
          <span class="selectionbar-count" aria-live="polite" aria-label={`Выбрано: ${o.selectedSet().size}`}>{o.selectedSet().size}</span>
        </div>
        <div ref={scrolling} class="selectionbar-track">
          <button type="button" data-action="SelectionBar.2" title="Выделить всё" aria-label="Всё" onClick={() => {
            if (o.rows.length) o.select({ anchor: o.rows.ids[0], head: o.rows.ids[o.rows.length - 1], touch: true });
          }}><Icon paths={SELECT_ALL_ICON} /></button>
          <button type="button" data-action="SelectionBar.3" classList={{ copied: copied() }} title="Копировать" aria-label="Копировать" onClick={() => void copy()}>
            <Icon paths={copied() ? CHECK_ICON : COPY_ICON} />
          </button>
          <Show when={!o.readOnly}>
            <button type="button" data-action="SelectionBar.cut" title="Вырезать" aria-label="Вырезать" onClick={cut}>
              <Icon paths={CUT_ICON} />
            </button>
            <span class="selectionbar-sep" aria-hidden="true" />
            <button type="button" data-action="SelectionBar.9" aria-pressed={allTasked()} title="Задача" aria-label="Задача" onClick={() => o.toggleTask(roots(), undefined, false)}>
              <Icon paths={TASK_ICON} />
            </button>
            <button type="button" data-action="SelectionBar.7" title="Вынести" aria-label="Вынести" onClick={() => o.run((ctx) => cmd.outdentMany(ctx, roots()))}>
              <Icon paths={OUTDENT_ICON} />
            </button>
            <button type="button" data-action="SelectionBar.8" title="Вложить" aria-label="Вложить" onClick={() => o.run((ctx) => cmd.indentMany(ctx, roots()))}>
              <Icon paths={INDENT_ICON} />
            </button>
            <button type="button" data-action="SelectionBar.5" title="Вверх" aria-label="Вверх" onClick={() => o.run((ctx) => cmd.moveUpMany(ctx, roots()))}>
              <Icon paths={UP_ICON} />
            </button>
            <button type="button" data-action="SelectionBar.6" title="Вниз" aria-label="Вниз" onClick={() => o.run((ctx) => cmd.moveDownMany(ctx, roots()))}>
              <Icon paths={DOWN_ICON} />
            </button>
            <span class="selectionbar-sep" aria-hidden="true" />
            <button type="button" data-action="SelectionBar.12" class="destructive" title="Удалить" aria-label="Удалить" onClick={() => o.deleteRows(roots())}>
              <Icon paths={DELETE_ICON} />
            </button>
          </Show>
        </div>
      </div>
    </Show>
  </Show>;
}
