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

/** Which set the bar shows: the main one, or one of the sets it leads to. */
type SetName = 'main' | 'move' | 'extra' | 'highlight';

const HL_SWATCHES: { color: HighlightColor; label: string }[] = [
  { color: 'y', label: 'Жёлтый маркер' },
  { color: 'g', label: 'Лаймовый маркер' },
  { color: 'r', label: 'Коралловый маркер' },
  { color: 'c', label: 'Циановый маркер' },
];

/** `el`: the editor with the caret (the row's text or note, or the title), for what works on its selection. */
type Run = (o: Outliner, here: Focus, el: HTMLElement | null) => void;

interface Action {
  label: string;
  /** SVG paths of its icon, drawn by `Icon`… */
  icon?: string[];
  /** …or the characters it types, drawn instead. */
  glyph?: string;
  run: Run;
  /** A set this button opens instead of running (`run` is then unused). */
  opens?: Exclude<SetName, 'main'>;
}

/** A button of a set: an icon or a glyph, and its name written under it. */
interface Item {
  label: string;
  icon?: string[];
  /** Drawn instead of an icon: the brackets typed. */
  glyph?: string;
  /** Class of the written name: a format shows in its own style. */
  class?: string;
  run: Run;
  /** Destructive: set apart by a line and in the danger colour, as in the row menu. */
  destructive?: true;
  /** Not offered here (greyed out): a mirror is a bullet, not text in a note. */
  off?: (here: Focus) => boolean;
}

interface SubSet {
  name: Exclude<SetName, 'main'>;
  label: string;
  items: Item[];
  /** Stays after a press, for a run of them (moving a bullet up three places); others go back to the main set. */
  stays?: true;
}

function Icon(props: { paths: string[] }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <For each={props.paths}>{(d) => <path d={d} />}</For>
    </svg>
  );
}

/** A command on the bullet with the caret, one undo step; the caret stays where it was. */
type Command = Parameters<Outliner['run']>[0];
const run = (o: Outliner, h: Focus, command: (ctx: Parameters<Command>[0], id: Focus['id']) => ReturnType<Command>) =>
  o.run((ctx) => command(ctx, h.id), h);

/** Typed at the caret; a tag starts a word, so it gets a space after a letter. */
const tagWith = (sigil: '#' | '@'): Run => (o, h, el) => {
  const before = (el?.textContent ?? '').slice(0, h.caret);
  o.insert(h, before && !/[\s(]$/.test(before) ? ` ${sigil}` : sigil);
};
const tag: Run = tagWith('#');
const TAG_HASH: Action = { label: 'Тег', glyph: '#', run: tag };
const TAG_AT: Action = { label: 'Тег @', glyph: '@', run: tagWith('@') };
const TASK_MINIMAL: Action = {
  label: 'Задача',
  icon: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M8.5 12.2l2.3 2.3 4.7-5'],
  run: (o, h) => o.toggleTask([h.id], h, false),
};
const HIGHLIGHT_MINIMAL: Action = {
  label: 'Маркер',
  icon: ['m9 11-6 6v3h9l3-3', 'm22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4'],
  run: (o, h, el) => el && highlightSelection(o, h.id, el),
};

const OUTDENT: Item = { label: 'Вынести', icon: ['M4 6v12', 'M20 12H9', 'M13 8l-4 4 4 4'], run: (o, h) => run(o, h, cmd.outdent) };
const INDENT: Item = { label: 'Вложить', icon: ['M20 6v12', 'M4 12h11', 'M11 8l4 4-4 4'], run: (o, h) => run(o, h, cmd.indent) };
const NOTE: Item = {
  label: 'Заметка',
  icon: ['M5 7h14', 'M5 12h14', 'M5 17h8'],
  run: (o, h) => {
    const n = o.contentOf(h.id);
    o.setFocus(h.note ? { id: h.id, caret: n.text.length } : { id: h.id, caret: n.note.length, note: true });
  },
};
const BOLD: Item = { label: 'Жирный', icon: ['M7 5h6a3.5 3.5 0 0 1 0 7H7z', 'M7 12h7a3.5 3.5 0 0 1 0 7H7z'], class: 'md-bold', run: (o, h, el) => el && formatSelection(o, h.id, el, !!h.note, '**') };
const ITALIC: Item = { label: 'Курсив', icon: ['M10 5h8', 'M6 19h8', 'M15 5l-6 14'], class: 'md-italic', run: (o, h, el) => el && formatSelection(o, h.id, el, !!h.note, '*') };
const TIME: Item = { label: 'Время', icon: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z', 'M12 7v5l3 2'], run: (o, h) => o.insert(h, timeOfDay()) };
const UNDO: Item = { label: 'Отменить', icon: ['M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'], run: (o) => o.undo() };
const REDO: Item = { label: 'Повторить', icon: ['M15 14l5-5-5-5', 'M20 9H9.5a5.5 5.5 0 0 0 0 11H13'], run: (o) => o.redo() };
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
const MINIMAL_MAIN: Action[][] = [
  [UNDO, REDO],
  [OUTDENT, INDENT],
  [TASK_MINIMAL, BOLD, ITALIC, HIGHLIGHT_MINIMAL, TAG_HASH, TAG_AT, TIME],
  [MOVE_UP, MOVE_DOWN],
  [SELECT_ROW, COPY_ROW, CUT_ROW],
];

/**
 * What the keyboard does on a computer (keymap.ts), for a touch screen. The
 * main set is one row of groups, each in its own place: the bullet's place
 * in the tree (out, in, and the set that moves it), the bullet itself (task,
 * note), what is hard to type on a phone's keyboard (a #tag and a [[link]],
 * which open their suggestions), and history with the rest behind "Ещё".
 * Everything frequent is one press; the rare is two.
 */
const ROW_MAIN: Action[][] = [
  [OUTDENT, INDENT, { label: 'Переместить', icon: ['M8 9l4-4 4 4', 'M12 5v14', 'M8 15l4 4 4-4'], run: () => {}, opens: 'move' }],
  [{ label: 'Задача', icon: ['M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z', 'M8.5 12.5l2.5 2.5 4.5-5'], run: (o, h) => o.toggleTask([h.id], h) }, NOTE],
  // The caret goes after the # or between the brackets, and the suggestions (Suggest.tsx) open. A chain for the
  // link, as Apple draws one, rather than its brackets.
  [{ label: 'Тег', glyph: '#', run: tag }, { label: 'Ссылка', icon: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'], run: (o, h) => o.insert(h, '[[]]', 0, 2) }],
  [UNDO, { label: 'Ещё', icon: ['M6 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0z', 'M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0z', 'M20 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0z'], run: () => {}, opens: 'extra' }],
];

/**
 * In the zoom title (or its note) the bar offers what applies there, flat:
 * its note (made if there is none, and back), formatting and the time, and
 * history. No suggestions there, so no tag or link.
 */
const TITLE_MAIN: Action[][] = [
  [{
    ...NOTE,
    run: (o, h) => {
      const n = o.doc.get(h.id);
      o.editTitle(h.note ? { note: false, caret: n.text.length } : { note: true, caret: n.note.length });
    },
  }],
  [BOLD, ITALIC, TIME],
  [UNDO, REDO],
];

const SETS: SubSet[] = [
  {
    // Up and down, for a run of moves, or into a place found by name. Out and in stay
    // in the main set only: one place for each action.
    name: 'move',
    label: 'Перемещение',
    stays: true,
    items: [
      { label: 'Вверх', icon: ['M12 19V5', 'M6 11l6-6 6 6'], run: (o, h) => run(o, h, cmd.moveUp) },
      { label: 'Вниз', icon: ['M12 5v14', 'M6 13l6 6 6-6'], run: (o, h) => run(o, h, cmd.moveDown) },
      // The place line asks "Переместить в…".
      { label: 'Куда…', icon: ['M3 7h6l2 2h10v10H3z', 'M10 14h6', 'M13 11l3 3-3 3'], run: (o, h) => o.openMove([h.id]) },
    ],
  },
  {
    // The rare: one more press. Delete last, away from what is pressed often.
    name: 'extra',
    label: 'Ещё',
    items: [
      { label: 'Зеркало', glyph: '(( ))', run: (o, h) => o.insert(h, '(())', 0, 2), off: (h) => !!h.note },
      { label: 'Дата', glyph: '@', run: (o, h) => o.insert(h, '@') },
      TIME,
      BOLD,
      ITALIC,
      REDO,
      { label: 'Удалить', icon: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12', 'M9 7V4h6v3'], run: (o, h) => o.deleteRows([h.id]), destructive: true },
    ],
  },
];

/**
 * The bar in words, for the help (Shortcuts.tsx): built from the sets
 * themselves, so the help names what the bar holds today.
 */
export const barInWords = (): string =>
  ROW_MAIN.map((group) => group.map((a) => {
    const opened = a.opens && SETS.find((s) => s.name === a.opens);
    return opened ? `${a.label} (${opened.items.map((i) => i.label).join(', ')})` : a.label;
  }).join(', ')).join(' | ').toLowerCase();

/**
 * A bar of editing actions at the bottom of a touch screen while a bullet is
 * edited, while a docked software keyboard is visible: the keyboard has no Tab,
 * Ctrl+L or Ctrl+Z, and # and [[ hide on its symbol pages. Hidden when the
 * software keyboard closes, even if editing retains focus. It sits in the
 * page's flow, so it rests right on the keyboard
 * (index.html). Its buttons never take focus: the keyboard stays open.
 *
 * Several sets share its place (ROW_MAIN, SETS). A button with a set behind
 * it slides the main set out to the left and its set in from the right;
 * "Назад", or a pick in a set that does not stay, slides back. Another
 * bullet always starts on the main set. A set too wide for the screen (a
 * small phone, a wide system monospace) scrolls sideways.
 *
 * In the zoom title (or its note) the bar is one flat set (TITLE_MAIN).
 */
export function EditBar(props: { o: Outliner; minimal?: boolean }) {
  const o = props.o;

  /** The zoom title or its note is being edited, not a row. */
  const inTitle = () => !o.focus() && !!o.titleEdit() && o.zoom() !== null;

  /** Where the caret is now: the command keeps it there, and undo returns to it. */
  const here = (): Focus | null => {
    const el = document.activeElement as HTMLElement | null;
    const caret = el?.isContentEditable ? (selectionIn(el)?.[0] ?? 0) : 0;
    const f = o.focus();
    if (f) return 'note' in f && f.note ? { id: f.id, caret, note: true } : { id: f.id, caret };
    const t = o.titleEdit();
    const z = o.zoom();
    if (!t || !z) return null;
    return t.note ? { id: z, caret, note: true } : { id: z, caret };
  };

  const [shown, setShown] = createSignal<SetName>('main');
  // Another bullet (or the other part of the title) starts on the main set; a
  // command that keeps the caret in the same row does not (the focus signal
  // fires on every request, so the row is compared by value).
  const editing = createMemo(() => o.focus()?.id ?? o.titleEdit()?.note);
  createEffect(on(editing, () => setShown('main')));

  /** The editor with the caret, for what works on its selection (bold, italic) or reads its text (a tag). */
  const editor = () => {
    const el = document.activeElement as HTMLElement | null;
    return el?.isContentEditable ? el : null;
  };
  const visible = () => touchCapable() && keyboard() && !o.readOnly && (o.focus() || (!props.minimal && inTitle()));
  const minimalVisible = createMemo(() => props.minimal && !!visible());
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
    if (!minimalVisible()) return;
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
    if (!minimalVisible()) return;
    o.focus();
    o.rowsVersion();
    updateFormat();
  });

  const active = (action: Action) => {
    if (!props.minimal) return undefined;
    if (action === TASK_MINIMAL) {
      o.rowsVersion();
      const f = o.focus();
      if (!f || o.rows.indexOf(f.id) < 0) return false;
      const content = o.contentOf(f.id);
      o.nodes.track(content.id);
      return content.todo;
    }
    if (action === BOLD) return !!((format()?.inline ?? 0) & BOLD_FLAG);
    if (action === ITALIC) return !!((format()?.inline ?? 0) & ITALIC_FLAG);
    if (action === HIGHLIGHT_MINIMAL) return !!format()?.marker;
    return undefined;
  };

  const press = (action: Action) => {
    if (action.opens) return setShown(action.opens);
    const h = here();
    if (!h) return;
    const el = editor();
    if (props.minimal && action === HIGHLIGHT_MINIMAL && el) {
      const [start, end] = selectionIn(el) ?? [0, 0];
      if (highlightAt(el.textContent ?? '', start, end)) {
        setShown('highlight');
        return;
      }
    }
    if (action === COPY_ROW) {
      void COPY_ROW.run(o, h, el)?.then(() => {
        if (!minimalVisible()) return;
        clearTimeout(copiedTimer);
        setCopied(true);
        copiedTimer = setTimeout(() => setCopied(false), 900);
      }, () => o.notify('Не удалось скопировать'));
      return;
    }
    action.run(o, h, el);
    if (props.minimal) updateFormat();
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

  const pick = (set: SubSet, item: Item) => {
    const h = here();
    if (h && !item.off?.(h)) item.run(o, h, editor());
    if (!set.stays) setShown('main');
  };

  /** In a note a mirror is just brackets: its button is greyed out there. */
  const inNote = () => {
    const f = o.focus();
    return f ? 'note' in f && !!f.note : !!o.titleEdit()?.note;
  };

  const groups = () => (props.minimal ? MINIMAL_MAIN : inTitle() ? TITLE_MAIN : ROW_MAIN);

  const button = (a: Action | Item, onClick: () => void, cls?: string) => (
    <button data-action={`editbar.${a.label}`} type="button" tabIndex={0} class={cls} title={a.label}
      aria-label={a.label} aria-pressed={active(a)} classList={{ copied: a === COPY_ROW && copied() }} onClick={onClick}>
      {a.glyph ? <span class="editbar-glyph" aria-hidden="true">{a.glyph}</span> : <Icon paths={a === COPY_ROW && copied() ? CHECK_ICON : a.icon!} />}
    </button>
  );

  /**
   * A set wider than the screen scrolls (index.css): it opens at its start,
   * and while more of it lies to the right, that edge fades.
   */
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
          <For each={groups()}>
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
        <Show when={props.minimal}>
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
        </Show>
        <For each={props.minimal ? [] : SETS}>
          {(set) => (
            <div
              ref={(el) => scrolling(el, set.name)}
              class={`editbar-set editbar-sub editbar-${set.name}`}
              role="group"
              aria-label={set.label}
              inert={shown() !== set.name}
            >
              {button({ label: 'Назад', icon: ['M15 6l-6 6 6 6'], run: () => {} }, () => setShown('main'), 'editbar-back')}
              <For each={set.items}>
                {(item) => (
                  <>
                  <Show when={item.destructive}>
                    <span class="editbar-sep" aria-hidden="true" />
                  </Show>
                  <button data-action={`editbar.${item.label}`}
                    type="button"
                    tabIndex={0}
                    class="editbar-labelled"
                    classList={{ destructive: !!item.destructive }}
                    aria-label={item.label}
                    disabled={!!item.off?.({ id: '', caret: 0, ...(inNote() ? { note: true } : {}) })}
                    onClick={() => pick(set, item)}
                  >
                    {item.glyph ? <span class="editbar-glyph" aria-hidden="true">{item.glyph}</span> : <Icon paths={item.icon!} />}
                    <span class={`editbar-caption ${item.class ?? ''}`}>{item.label}</span>
                  </button>
                  </>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
