import { describe, expect, it, vi } from 'vitest';
import { tokenBefore } from '../src/model/complete';
import { invert, type Doc } from '../src/model/doc';
import { relink } from '../src/model/commands';
import { VisibleRows } from '../src/model/rows';
import { plainText } from '../src/model/format';
import { backlinks, closesLink, compareOrder, findTargets, linkBefore, linkEnd, opensLink, resolveLink, titleOf } from '../src/model/links';
import { TextIndex, decorate, firstLine, normalize } from '../src/model/search';
import { TagIndex } from '../src/model/tags';
import type { NodeId } from '../src/model/types';
import { build } from './helpers';

/** Adds a bullet with its own id, for titles that repeat. */
function add(doc: Doc, parent: NodeId, id: NodeId, text: string, updated = 0): void {
  doc.apply({
    t: 'insert',
    parent,
    node: {
      id, order: doc.orderAt(parent, doc.get(parent).children.length), text, note: '', collapsed: false,
      todo: false, done: false, created: 0, updated, children: [],
    },
  });
}

describe('titleOf', () => {
  it('drops bold and italic markers but keeps link brackets', () => {
    expect(titleOf('  **Война** и *мир* ')).toBe('Война и мир');
    expect(titleOf('см. [[Пьер]]')).toBe('см. [[Пьер]]');
    expect(plainText('см. [[Пьер]]')).toBe('см. Пьер');
  });
});

describe('linkBefore', () => {
  it('finds the link the caret is in, through its closing brackets', () => {
    expect(linkBefore('[[]]', 2)).toEqual({ start: 0, end: 4, query: '' });
    expect(linkBefore('см. [[Пье]] и', 9)).toEqual({ start: 4, end: 11, query: 'Пье' });
    expect(linkBefore('см. [[Пьер Безухов]]', 9)).toEqual({ start: 4, end: 20, query: 'Пье' });
    expect(linkBefore('[[Пье', 5)).toEqual({ start: 0, end: 5, query: 'Пье' });
  });

  it('ends at a bracket or a line break', () => {
    expect(linkBefore('[[a]] b', 7)).toBeNull();
    expect(linkBefore('[a', 2)).toBeNull();
    expect(linkBefore('[[a\nb', 5)).toBeNull();
    expect(linkBefore('текст', 5)).toBeNull();
  });

  it('wins over a tag inside the link', () => {
    expect(tokenBefore('[[#сал', 6)).toEqual({ kind: '[[', start: 0, end: 6, query: '#сал' });
  });
});

describe('opensLink / closesLink', () => {
  it('closes "[[" once, not inside "[[[" or before "]]"', () => {
    expect(opensLink('[[', 2)).toBe(true);
    expect(opensLink('a [[b', 4)).toBe(true);
    expect(opensLink('[[[', 3)).toBe(false);
    expect(opensLink('[[]]', 2)).toBe(false);
    expect(opensLink('[', 1)).toBe(false);
  });

  it('steps over the closing brackets of a link being typed', () => {
    expect(closesLink('[[a]]', 3)).toBe(true);
    expect(closesLink('[[a]]', 4)).toBe(true);
    expect(closesLink('[[a]]', 5)).toBe(false);
    expect(closesLink('a]]', 1)).toBe(false);
    expect(closesLink('[a]', 2)).toBe(false);
  });
});

describe('decorate with links', () => {
  it('hides the brackets and gives the title to the rest, tags inside it included', () => {
    const text = 'см. [[Пьер #герой]] и #салон';
    const pieces = decorate(text, []);
    expect(pieces).toEqual([
      { text: 'см. ' },
      { text: '[[', marker: true, linkSyntax: true, link: 'Пьер #герой' },
      { text: 'Пьер ', link: 'Пьер #герой' },
      { text: '#герой', link: 'Пьер #герой' },
      { text: ']]', marker: true, linkSyntax: true, link: 'Пьер #герой' },
      { text: ' и ' },
      { text: '#салон', tag: 'салон' },
    ]);
    expect(pieces.map((p) => p.text).join('')).toBe(text);
  });

  it('keeps search hits and formatting inside a link', () => {
    expect(decorate('[[**Пьер**]] [[Анна]]', ['пьер'])).toEqual([
      { text: '[[', marker: true, linkSyntax: true, link: '**Пьер**' },
      { text: '**', marker: true, link: '**Пьер**' },
      { text: 'Пьер', link: '**Пьер**', hit: true, bold: true },
      { text: '**', marker: true, link: '**Пьер**' },
      { text: ']]', marker: true, linkSyntax: true, link: '**Пьер**' },
      { text: ' ' },
      { text: '[[', marker: true, linkSyntax: true, link: 'Анна' },
      { text: 'Анна', link: 'Анна' },
      { text: ']]', marker: true, linkSyntax: true, link: 'Анна' },
    ]);
  });

  it('leaves blank or broken brackets as text', () => {
    expect(decorate('[[ ]] [[a] [b]]', [])).toEqual([{ text: '[[ ]] [[a] [b]]' }]);
  });
});

describe('resolveLink', () => {
  it('finds the bullet by title: any case, ё = е, formatting aside', () => {
    const doc = build(['Книги', '  **Война** и мир', '  Ёлка', 'см. [[Ёлка]]']);
    const index = new TextIndex(doc);
    expect(resolveLink(doc, index, 'война И МИР')).toBe('  **Война** и мир'.trim());
    expect(resolveLink(doc, index, ' елка ')).toBe('Ёлка');
    expect(resolveLink(doc, index, 'Нет такого')).toBeNull();
    expect(resolveLink(doc, index, '')).toBeNull();
  });

  it('takes the first in document order when titles repeat, never one in the trash', () => {
    const doc = build(['A', '  B', 'C']);
    add(doc, 'C', 'late', 'Идеи');
    add(doc, 'B', 'early', 'Идеи');
    add(doc, doc.root, 'last', 'Идеи');
    const index = new TextIndex(doc);
    expect(resolveLink(doc, index, 'идеи')).toBe('early');
    doc.apply({ t: 'move', id: 'early', from: { parent: 'B', order: doc.get('early').order }, to: { parent: 'trash', order: 'a0' } });
    expect(resolveLink(doc, index, 'идеи')).toBe('late');
  });
});

describe('compareOrder', () => {
  it('orders bullets as the outline reads, an ancestor before its descendants', () => {
    const doc = build(['A', '  B', '    C', '  D', 'E']);
    expect(compareOrder(doc, 'A', 'C')).toBe(-1);
    expect(compareOrder(doc, 'C', 'D')).toBe(-1);
    expect(compareOrder(doc, 'E', 'B')).toBe(1);
    expect(compareOrder(doc, 'D', 'D')).toBe(0);
  });
});

describe('findTargets', () => {
  const titles = (doc: Doc, query: string, self = '', limit = 8) =>
    findTargets(doc, new TextIndex(doc), query, self, limit).map((t) => t.title);

  it('puts titles that start with the query first, then word starts, then the rest; shorter first', () => {
    const doc = build(['Пьер Безухов', 'Пьер', 'Граф Пьер', 'Спьеро', 'Анна']);
    expect(titles(doc, 'пьер')).toEqual(['Пьер', 'Пьер Безухов', 'Граф Пьер', 'Спьеро']);
    expect(titles(doc, 'пьер', '', 2)).toEqual(['Пьер', 'Пьер Безухов']);
  });

  it('leaves out the bullet being edited, blank ones and those with brackets', () => {
    const doc = build(['Пьер [[Анна]]', 'Пьер и [[Пье']);
    add(doc, doc.root, 'blank', '   ');
    add(doc, doc.root, 'p', '**Пьер**');
    expect(titles(doc, 'пье', 'Пьер и [[Пье')).toEqual(['Пьер']);
    expect(titles(doc, 'пьер пье')).toEqual([]);
  });

  it('offers a repeated title once, where the link really goes, with its parent as the hint', () => {
    const doc = build(['Проект А', 'Проект Б']);
    add(doc, 'Проект Б', 'b', 'Идеи', 5);
    add(doc, 'Проект А', 'a', 'Идеи', 1);
    expect(findTargets(doc, new TextIndex(doc), 'иде', '', 8)).toEqual([{ id: 'a', title: 'Идеи', where: 'Проект А' }]);
  });

  it('offers the bullets edited last when nothing is typed', () => {
    const doc = build([]);
    add(doc, doc.root, 'old', 'Старый', 1);
    add(doc, doc.root, 'new', 'Новый', 3);
    add(doc, doc.root, 'mid', 'Средний', 2);
    add(doc, doc.root, 'dup', 'Новый', 0);
    expect(titles(doc, '', '', 2)).toEqual(['Новый', 'Средний']);
    expect(titles(doc, '  ')).toEqual(['Новый', 'Средний', 'Старый']);
  });

  it('orders empty-query suggestions from today nested nodes, today itself, and outward through calendar', () => {
    const doc = build([
      'Calendar',
      '  @y26',
      '    @m11',
      '      @w46',
      '        @d10 @m11 @y26 @вторник',
      '          Запись ноябрь',
      '    @m12',
      '      @w50',
      '        @d07 @m12 @y26 @понедельник',
      '          Запись вчера',
      '        @d08 @m12 @y26 @вторник',
      '          Запись сегодня 1',
      '          Запись сегодня 2',
      'Внешняя свежая',
    ]);
    // Make outside node newer than today's nodes to verify calendar proximity wins.
    const outsideId = 'Внешняя свежая';
    doc.get(outsideId).updated = 9999;
    doc.get('Запись вчера').updated = 15;
    doc.get('Запись сегодня 1').updated = 10;
    doc.get('Запись сегодня 2').updated = 20;
    doc.get('@d08 @m12 @y26 @вторник').updated = 5;

    const tags = new TagIndex(doc);
    const text = new TextIndex(doc);
    const now = new Date(2026, 11, 8, 12, 0, 0);

    const res = findTargets(doc, text, '', '', 6, false, tags, now).map((t) => t.title);
    expect(res).toEqual([
      'Запись сегодня 2',
      'Запись сегодня 1',
      '@d08 @m12 @y26 @вторник',
      '@w50',
      'Запись вчера',
      '@d07 @m12 @y26 @понедельник',
    ]);
  });

  it('prioritizes query matches in today nested nodes, then today, then outward in calendar over exact outside matches', () => {
    const doc = build([
      'Calendar',
      '  @y26',
      '    @m11',
      '      @w46',
      '        @d10 @m11 @y26 @вторник',
      '          Встреча ноябрь',
      '    @m12',
      '      @w49',
      '        @d02 @m12 @y26 @среда',
      '          Встреча прошлая неделя',
      '      @w50',
      '        @d07 @m12 @y26 @понедельник',
      '          Встреча вчера',
      '        @d08 @m12 @y26 @вторник',
      '          План встреча сегодня',
      '        @d11 @m12 @y26 @пятница',
      '          Встреча пятница',
      'Встреча',
    ]);
    const tags = new TagIndex(doc);
    const text = new TextIndex(doc);
    const now = new Date(2026, 11, 8, 12, 0, 0);

    const res = findTargets(doc, text, 'встреча', '', 10, false, tags, now).map((t) => t.title);
    expect(res).toEqual([
      'План встреча сегодня',
      'Встреча вчера',
      'Встреча пятница',
      'Встреча прошлая неделя',
      'Встреча ноябрь',
      'Встреча',
    ]);
  });
});

describe('backlinks', () => {
  it('lists the bullets that link here, in document order, from text or note, any case', () => {
    const doc = build(['Пьер', 'Война', '  см. [[пьер]] тут', '  второй', 'Мир', '  [[Пьер]] и [[Война]]', 'Без ссылки']);
    doc.apply({ t: 'setNote', id: 'второй', from: '', to: 'а в заметке [[ПЬЕР]]' });
    const index = new TextIndex(doc);
    const scan = vi.spyOn(index, 'entries');
    expect(backlinks(doc, index, 'Пьер')).toEqual(['  см. [[пьер]] тут'.trim(), 'второй', '[[Пьер]] и [[Война]]']);
    expect(backlinks(doc, index, 'Война')).toEqual(['[[Пьер]] и [[Война]]']);
    expect(backlinks(doc, index, 'Без ссылки')).toEqual([]);
    expect(scan).not.toHaveBeenCalled();
    expect(linkEnd('см. [[пьер]] тут', 'Пьер')).toBe(12);
    expect(linkEnd('второй', 'Пьер')).toBe(-1);
  });

  it('a bullet sharing its title with an earlier one has none: links lead to the first', () => {
    const doc = build(['Итоги', '  [[Итоги]]']);
    add(doc, doc.root, 'second', 'Итоги');
    const index = new TextIndex(doc);
    expect(backlinks(doc, index, 'Итоги')).toEqual(['[[Итоги]]']);
    expect(backlinks(doc, index, 'second')).toEqual([]);
  });

  it('matches a full scan through edits, subtree visibility, reordering and rollback', () => {
    const doc = build(['**Ёлка**', 'Раздел', '  Источник', '  [[ Елка ]]', '  [[[ЕЛКА]]]', 'Ещё']);
    add(doc, doc.root, 'duplicate', 'елка\nвторая строка');
    add(doc, doc.root, 'mirror', '');
    doc.apply({ t: 'setMirror', id: 'mirror', from: null, to: '**Ёлка**' });
    const index = new TextIndex(doc);
    const check = () => {
      const entries = [...index.entries()];
      const inOrder = (a: NodeId, b: NodeId) => compareOrder(doc, a, b);
      for (const id of doc.nodes.keys()) {
        const key = normalize(titleOf(doc.get(id).text));
        if (!key || /[[\]\n]/.test(key)) continue;
        const first = entries.filter(([, text]) => titleOf(firstLine(text)) === key)
          .map(([candidate]) => candidate).sort(inOrder)[0];
        const expected = first === id ? entries
          .filter(([source, text]) => source !== id && text.includes(`[[${key}]]`))
          .map(([source]) => source).sort(inOrder) : [];
        expect(resolveLink(doc, index, key)).toBe(first ?? null);
        expect(backlinks(doc, index, id)).toEqual(expected);
      }
    };
    check();
    doc.apply({ t: 'setNote', id: 'Источник', from: '', to: '[[Ёлка]] и [[Ёлка]]' });
    check();
    expect(backlinks(doc, index, '**Ёлка**')).toEqual(['Источник', '[[[ЕЛКА]]]']);
    const hide = { t: 'setText', id: 'Раздел', from: 'Раздел', to: 'Раздел #secret' } as const;
    doc.apply(hide);
    check();
    doc.apply(invert(hide));
    check();

    const root = doc.root;
    const target = '**Ёлка**';
    const move = {
      t: 'move', id: target, from: { parent: root, order: doc.get(target).order },
      to: { parent: root, order: doc.orderAt(root, doc.get(root).children.length) },
    } as const;
    doc.apply(move);
    check();
    expect(resolveLink(doc, index, 'Ёлка')).toBe('duplicate');
    doc.apply(invert(move));
    const trash = { ...move, to: { parent: 'trash', order: 'a0' } };
    doc.apply(trash);
    check();
    doc.apply(invert(trash));
    check();

    expect(() => doc.transact(() => {
      doc.apply({ t: 'setText', id: target, from: target, to: 'Сосна' });
      doc.apply({ t: 'setNote', id: 'Источник', from: '[[Ёлка]] и [[Ёлка]]', to: '[[Сосна]]' });
      check();
      throw new Error('rollback');
    })).toThrow('rollback');
    check();
    expect(backlinks(doc, index, target)).toEqual(['Источник', '[[[ЕЛКА]]]']);
  });
});

describe('relink: links follow a retitled bullet', () => {
  /** Retitles `id` to `text` and settles its links, as the editor does once the caret moves on. */
  function retitle(doc: Doc, id: NodeId, text: string) {
    const before = doc.get(id).text;
    const index = new TextIndex(doc);
    let result!: number | 'taken';
    const ops = doc.transact(() => {
      doc.apply({ t: 'setText', id, from: before, to: text });
      result = relink({ doc, rows: new VisibleRows(doc) }, index, id, before);
    });
    return { result, ops };
  }

  it('rewrites links in texts and notes, any case, and leaves other links alone', () => {
    const doc = build(['Пьер', 'Война', '  см. [[пьер]] и [[Война]]', '  второй', 'Мир']);
    doc.apply({ t: 'setNote', id: 'второй', from: '', to: 'в заметке [[ПЬЕР]]' });
    const { result, ops } = retitle(doc, 'Пьер', 'Пьер **Безухов**');
    expect(result).toBe(2);
    expect(doc.get('  см. [[пьер]] и [[Война]]'.trim()).text).toBe('см. [[Пьер Безухов]] и [[Война]]');
    expect(doc.get('второй').note).toBe('в заметке [[Пьер Безухов]]');
    expect(backlinks(doc, new TextIndex(doc), 'Пьер')).toEqual(['см. [[пьер]] и [[Война]]', 'второй']);
    // One transaction: undone together, the old title and the old links come back.
    doc.transact(() => [...ops].reverse().forEach((op) => doc.apply(invert(op))));
    expect(doc.get('см. [[пьер]] и [[Война]]').text).toBe('см. [[пьер]] и [[Война]]');
    expect(doc.get('второй').note).toBe('в заметке [[ПЬЕР]]');
  });

  it('changes nothing when only formatting or case changed, or the old title could not be linked', () => {
    const doc = build(['Пьер', '  [[Пьер]]', '']);
    expect(retitle(doc, 'Пьер', '**пьер**').result).toBe(0);
    expect(doc.get('[[Пьер]]').text).toBe('[[Пьер]]');
    expect(retitle(doc, '', 'Новый').result).toBe(0);
  });

  it('leaves links that led to an earlier bullet with the old title', () => {
    const doc = build(['Итоги', '  [[Итоги]]']);
    add(doc, doc.root, 'second', 'Итоги');
    expect(retitle(doc, 'second', 'Итоги года').result).toBe(0);
    expect(doc.get('[[Итоги]]').text).toBe('[[Итоги]]');
  });

  it('leaves links alone when an earlier bullet has the new title: they would lead there', () => {
    const doc = build(['Мир', 'Пьер', '  [[Пьер]]']);
    expect(retitle(doc, 'Пьер', 'Мир').result).toBe('taken');
    expect(doc.get('[[Пьер]]').text).toBe('[[Пьер]]');
  });
});
