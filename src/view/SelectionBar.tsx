import { Show } from 'solid-js';
import * as cmd from '../model/commands';
import { markdownOf } from '../model/outline-text';
import { nodeOf } from '../model/rows';
import { serializeSelectedSubtrees } from './outline-clipboard';
import type { Outliner } from './outliner';

/** The same block commands as the keyboard, reachable by touch and buttons. */
export function SelectionBar(props: { o: Outliner; minimal?: boolean }) {
  const o = props.o;
  const roots = () => o.selectionRoots();
  const copy = () => {
    const text = props.minimal ? serializeSelectedSubtrees(o).plain : markdownOf(o.doc, roots().map(nodeOf));
    return navigator.clipboard?.writeText(text)
      .then(() => { if (!props.minimal) o.notify('Скопировано'); }, () => { if (!props.minimal) o.notify('Не удалось скопировать'); });
  };
  const cut = () => {
    const targetRoots = roots();
    if (!targetRoots.length) return;
    void copy();
    o.deleteRows(targetRoots);
  };
  const visible = () => (props.minimal ? !!o.selection()?.touch : !!o.selection());
  return <Show when={visible()}>
    <div class="selectionbar" role="toolbar" aria-label="Выделенные пункты" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" data-action="SelectionBar.1" onClick={() => o.select(null)}>Готово</button>
      <span aria-live="polite">Выбрано: {o.selectedSet().size}</span>
      <button type="button" data-action="SelectionBar.2" onClick={() => {
        if (o.rows.length) o.select({ anchor: o.rows.ids[0], head: o.rows.ids[o.rows.length - 1], ...(props.minimal ? { touch: true } : {}) });
      }}>{props.minimal ? 'Всё' : 'Выделить всё'}</button>
      <button type="button" data-action="SelectionBar.3" onClick={() => void copy()}>Копировать</button>
      <Show when={!o.readOnly}>
        <Show when={props.minimal}>
          <button type="button" data-action="SelectionBar.cut" onClick={cut}>Вырезать</button>
        </Show>
        <Show when={!props.minimal}>
          <button type="button" data-action="SelectionBar.4" onClick={() => o.openMove(roots())}>Переместить в…</button>
        </Show>
        <button type="button" data-action="SelectionBar.5" onClick={() => o.run((ctx) => cmd.moveUpMany(ctx, roots()))}>Вверх</button>
        <button type="button" data-action="SelectionBar.6" onClick={() => o.run((ctx) => cmd.moveDownMany(ctx, roots()))}>Вниз</button>
        <button type="button" data-action="SelectionBar.7" onClick={() => o.run((ctx) => cmd.outdentMany(ctx, roots()))}>Вынести</button>
        <button type="button" data-action="SelectionBar.8" onClick={() => o.run((ctx) => cmd.indentMany(ctx, roots()))}>Вложить</button>
        <Show when={!props.minimal}>
          <button type="button" data-action="SelectionBar.9" onClick={() => o.toggleTask(roots())}>Задача</button>
          <button type="button" data-action="SelectionBar.10" onClick={() => o.untask(roots())}>Убрать чекбоксы</button>
          <button type="button" data-action="SelectionBar.11" onClick={() => {
            const tasks = roots().filter((key) => o.contentOf(key).todo);
            if (tasks.length) o.toggleDone(tasks);
          }}>Выполнено</button>
        </Show>
        <button type="button" data-action="SelectionBar.12" class="destructive" onClick={() => o.deleteRows(roots())}>Удалить</button>
      </Show>
    </div>
  </Show>;
}
