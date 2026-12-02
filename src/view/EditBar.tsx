import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import * as cmd from '../model/commands';
import { BOLD as BOLD_FLAG, ITALIC as ITALIC_FLAG, emptyHighlightAt, highlightAt, inlineStyleAt, type HighlightColor } from '../model/format';
import { timeOfDay } from '../model/time';
import type { Focus } from '../model/types';
import { selectRange, selectionIn } from './caret';
import { formatSelection, highlightSelection } from './keymap';
import { serializeSubtrees } from './outline-clipboard';
import type { Outliner } from './outliner';
import { keyboard, touchCapable } from './screen';

type SetName = 'main' | 'highlight';

const HL_SWATCHES: { color: HighlightColor; label: string }[] = [
  { color: 'y', label: 'Жёлтый маркер' },
  { color: 'g', label: 'Лаймовый маркер' },
  { color: 'r', label: 'Коралловый маркер' },
  { color: 'c', label: 'Циановый маркер' },
];

type Run = (o: Outliner, here: Focus, el: HTMLElement | null) => void;

interface Action {
  label: string;
  icon?: string[];
  glyph?: string;
  run: Run;
}

function Icon(props: { paths: string[] }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <For each={props.paths}>{(d) => <path d={d} />}</For>
    </svg>
  );
}

type Command = Parameters<Outliner['run']>[0];
const run = (o: Outliner, h: Focus, command: (ctx: Parameters<Command>[0], id: Focus['id']) => ReturnType<Command>) =>
  o.run((ctx) => command(ctx, h.id), h);

const tagWith = (sigil: '#' | '@'): Run => (o, h, el) => {
  const before = (el?.textContent ?? '').slice(0, h.caret);
  o.insert(h, before && !/[\s(]$/.test(before) ? ` ${sigil}` : sigil);
};
const TAG_HASH: Action = { label: 'Тег', glyph: '#', run: tagWith('#') };
const TAG_AT: Action = { label: 'Тег @', glyph: '@', run: tagWith('@') };
const TASK: Action = {
  label: 'Задача',
  icon: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M8.5 12.2l2.3 2.3 4.7-5'],
  run: (o, h) => o.toggleTask([h.id], h, false),
};
const HIGHLIGHT: Action = {
  label: 'Маркер',
  icon: ['m9 11-6 6v3h9l3-3', 'm22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4'],
  run: (o, h, el) => el && highlightSelection(o, h.id, el),
};
const OUTDENT: Action = { label: 'Вынести', icon: ['M4 6v12', 'M20 12H9', 'M13 8l-4 4 4 4'], run: (o, h) => run(o, h, cmd.outdent) };
const INDENT: Action = { label: 'Вложить', icon: ['M20 6v12', 'M4 12h11', 'M11 8l4 4-4 4'], run: (o, h) => run(o, h, cmd.indent) };
const BOLD: Action = { label: 'Жирный', icon: ['M7 5h6a3.5 3.5 0 0 1 0 7H7z', 'M7 12h7a3.5 3.5 0 0 1 0 7H7z'], run: (o, h, el) => el && formatSelection(o, h.id, el, '**') };
const ITALIC: Action = { label: 'Курсив', icon: ['M10 5h8', 'M6 19h8', 'M15 5l-6 14'], run: (o, h, el) => el && formatSelection(o, h.id, el, '*') };
const TIME: Action = { label: 'Время', icon: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M12 7v5l3 2'], run: (o, h) => o.insert(h, timeOfDay()) };
const UNDO: Action = { label: 'Отменить', icon: ['M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'], run: (o) => o.undo() };
const REDO: Action = { label: 'Повторить', icon: ['M15 14l5-5-5-5', 'M20 9H9.5a5.5 5.5 0 0 0 0 11H13'], run: (o) => o.redo() };
const MOVE_UP: Action = { label: 'Вверх', icon: ['M12 19V5', 'M6 11l6-6 6 6'], run: (o, h) => run(o, h, cmd.moveUp) };
const MOVE_DOWN: Action = { label: 'Вниз', icon: ['M12 5v14', 'M6 13l6 6 6-6'], run: (o, h) => run(o, h, cmd.moveDown) };
const SELECT_ROW: Action = {
  label: 'Выделить',
  icon: ['M4 6h16', 'M4 12h16', 'M4 18h10', 'M16 17l2 2 4-4'],
  run: (o, h, el) => {
    el?.blur();
    o.select({ anchor: h.id, head: h.id, touch: true });
  },
};
const COPY_ROW = {
  label: 'Копировать',
  icon: ['M9 9h10v10H9z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
  run: (o, h, el) => {
    const range = el ? selectionIn(el) : null;
    if (range && range[0] !== range[1]) {
      const selected = o.contentOf(h.id).text.slice(range[0], range[1]);
      return navigator.clipboard?.writeText(selected);
    }
    return navigator.clipboard?.writeText(serializeSubtrees(o, [h.id]).plain);
  },
} satisfies Action;
const CHECK_ICON = ['M5 12.5l4.2 4.2L19 7'];
const CUT_ROW: Action = {
  label: 'Вырезать',
  icon: ['M6 6a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M6 13a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M20 4L8.12 15.88', 'M14.47 14.48L20 20', 'M8.12 8.12L12 12'],
  run: (o, h, el) => {
    const range = el ? selectionIn(el) : null;
    if (range && range[0] !== range[1]) {
      const text = o.contentOf(h.id).text;
      void navigator.clipboard?.writeText(text.slice(range[0], range[1]));
      o.run((ctx) => cmd.setText(ctx, h.id, text.slice(0, range[0]) + text.slice(range[1])), { id: h.id, caret: range[0] });
      return;
    }
    void navigator.clipboard?.writeText(serializeSubtrees(o, [h.id]).plain);
    o.deleteRows([h.id]);
  },
};

const MAIN: Action[][] = [
  [UNDO, REDO],
  [OUTDENT, INDENT],
  [TASK, BOLD, ITALIC, HIGHLIGHT, TAG_HASH, TAG_AT, TIME],
  [MOVE_UP, MOVE_DOWN],
  [SELECT_ROW, COPY_ROW, CUT_ROW],
];

/** Editing toolbar shown above the software keyboard on touch devices. */
export function EditBar(props: { o: Outliner }) {
  const o = props.o;

  const here = (): Focus | null => {
    const el = document.activeElement as HTMLElement | null;
    const caret = el?.isContentEditable ? (selectionIn(el)?.[0] ?? 0) : 0;
    const f = o.focus();
    return f ? { id: f.id, caret } : null;
  };

  const [shown, setShown] = createSignal<SetName>('main');
  const editing = createMemo(() => o.focus()?.id);
  createEffect(on(editing, () => setShown('main')));

  const editor = () => {
    const el = document.activeElement as HTMLElement | null;
    return el?.isContentEditable ? el : null;
  };
  const visible = createMemo(() => !!(touchCapable() && keyboard() && !o.readOnly && o.focus()));
  const [format, setFormat] = createSignal<{ inline: number; color?: HighlightColor; marker: boolean }>();
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  const updateFormat = () => {
    const el = editor();
    const range = el && selectionIn(el);
    if (!range) return setFormat(undefined);
    const text = el.textContent ?? '';
    const [start, end] = range;
    const color = highlightAt(text, start, end)?.color;
    setFormat({ inline: inlineStyleAt(text, start, end), color, marker: !!color || emptyHighlightAt(text, start, end) });
  };
  createEffect(() => {
    if (!visible()) return;
    document.addEventListener('selectionchange', updateFormat);
    document.addEventListener('input', updateFormat);
    onCleanup(() => {
      document.removeEventListener('selectionchange', updateFormat);
      document.removeEventListener('input', updateFormat);
      clearTimeout(copiedTimer);
      setCopied(false);
    });
  });
  createEffect(() => {
    if (!visible()) return;
    o.focus();
    o.rowsVersion();
    updateFormat();
  });

  const active = (action: Action) => {
    if (action === TASK) {
      o.rowsVersion();
      const f = o.focus();
      if (!f || o.rows.indexOf(f.id) < 0) return false;
      const content = o.contentOf(f.id);
      o.nodes.track(content.id);
      return content.todo;
    }
    if (action === BOLD) return !!((format()?.inline ?? 0) & BOLD_FLAG);
    if (action === ITALIC) return !!((format()?.inline ?? 0) & ITALIC_FLAG);
    if (action === HIGHLIGHT) return !!format()?.marker;
    return undefined;
  };

  const press = (action: Action) => {
    const h = here();
    if (!h) return;
    const el = editor();
    if (action === HIGHLIGHT && el) {
      const [start, end] = selectionIn(el) ?? [0, 0];
      if (highlightAt(el.textContent ?? '', start, end)) {
        setShown('highlight');
        return;
      }
    }
    if (action === COPY_ROW) {
      void COPY_ROW.run(o, h, el)?.then(() => {
        if (!visible()) return;
        clearTimeout(copiedTimer);
        setCopied(true);
        copiedTimer = setTimeout(() => setCopied(false), 900);
      }, () => o.notify('Не удалось скопировать'));
      return;
    }
    action.run(o, h, el);
    updateFormat();
  };

  const applyHighlightColor = (color: HighlightColor | null) => {
    const h = here();
    const el = editor();
    if (h && el) {
      const [start, end] = selectionIn(el) ?? [0, 0];
      const r = o.setHighlight(h.id, start, end, color, true);
      if (r) selectRange(el, r.start, r.end);
    }
    updateFormat();
    setShown('main');
  };

  const button = (a: Action, onClick: () => void, cls?: string) => (
    <button data-action={`editbar.${a.label}`} type="button" tabIndex={0} class={cls} title={a.label}
      aria-label={a.label} aria-pressed={active(a)} classList={{ copied: a === COPY_ROW && copied() }} onClick={onClick}>
      {a.glyph ? <span class="editbar-glyph" aria-hidden="true">{a.glyph}</span> : <Icon paths={a === COPY_ROW && copied() ? CHECK_ICON : a.icon!} />}
    </button>
  );

  const scrolling = (el: HTMLElement, name: SetName) => {
    const more = () => el.classList.toggle('more', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    el.addEventListener('scroll', more, { passive: true });
    const observer = new ResizeObserver(more);
    observer.observe(el);
    createEffect(on(shown, (s) => {
      if (s !== name) return;
      el.scrollLeft = 0;
      more();
    }));
    onCleanup(() => observer.disconnect());
  };

  return (
    <Show when={visible()}>
      <div class="editbar" role="toolbar" aria-label="Правка пункта" onMouseDown={(e) => e.preventDefault()}>
        <div ref={(el) => scrolling(el, 'main')} class="editbar-set editbar-main" inert={shown() !== 'main'}>
          <For each={MAIN}>
            {(group, i) => (
              <>
                <Show when={i() > 0}>
                  <span class="editbar-sep" aria-hidden="true" />
                </Show>
                <For each={group}>{(a) => button(a, () => press(a))}</For>
              </>
            )}
          </For>
        </div>
        <div
          ref={(el) => scrolling(el, 'highlight')}
          class="editbar-set editbar-sub editbar-highlight"
          role="group"
          aria-label="Цвет маркера"
          inert={shown() !== 'highlight'}
        >
          {button({ label: 'Назад', icon: ['M15 6l-6 6 6 6'], run: () => {} }, () => setShown('main'), 'editbar-back')}
          <For each={HL_SWATCHES}>
            {(s) => (
              <button
                data-action={`editbar.hl.${s.color}`}
                type="button"
                tabIndex={0}
                class="editbar-hl-btn"
                aria-label={s.label}
                aria-pressed={format()?.color === s.color}
                title={s.label}
                onClick={() => applyHighlightColor(s.color)}
              >
                <span class={`hl-swatch hl-swatch-${s.color}`} aria-hidden="true" />
              </button>
            )}
          </For>
          <span class="editbar-sep" aria-hidden="true" />
          {button({ label: 'Убрать выделение', icon: ['M18 6L6 18', 'M6 6l12 12'], run: () => {} }, () => applyHighlightColor(null))}
        </div>
      </div>
    </Show>
  );
}
