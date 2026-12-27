import { describe, expect, it } from 'vitest';
import * as cmd from '../src/model/commands';
import {
  DAY_TEMPLATE_TITLE, STRUCTURE, addYear, createStructure, dayOf, fillDay, findDayTemplate, findInbox, findPeriod, firstWord, findQuarter, findCalendar, hasStructure, isoWeek, periodAt,
  openPeriods, periodName, periodText, structureTrees, weeksOf, yearTags, yearTree, type Period,
} from '../src/model/calendar';
import { Outliner } from '../src/view/outliner';
import { invert, type Doc } from '../src/model/doc';
import { applyMerged } from '../src/model/merge';
import { VisibleRows } from '../src/model/rows';
import type { Op } from '../src/model/types';
import { deserialize, serialize } from '../src/persist/serialize';
import { checkInvariants } from '../src/model/invariants';
import type { Tree } from '../src/model/outline-text';
import { TagIndex, parseTags } from '../src/model/tags';
import { dump, dumpRows, setup } from './helpers';

const count = (t: Tree): number => 1 + t.children.reduce((n, c) => n + count(c), 0);
const day = (y: number, m: number, d: number): Period => ({ kind: 'day', y, m, d });

describe('weeks', () => {
  it('are ISO weeks: from Monday, week 1 holds the first Thursday', () => {
    expect(isoWeek(2026, 1, 1)).toBe(1);
    expect(isoWeek(2025, 12, 29)).toBe(1);
    expect(isoWeek(2027, 1, 1)).toBe(53);
    expect(isoWeek(2026, 10, 18)).toBe(42);
    expect(isoWeek(2026, 10, 19)).toBe(43);
  });

  it('of a month: a week spanning two months is in both', () => {
    expect(weeksOf(2026, 10)).toEqual([40, 41, 42, 43, 44]);
    expect(weeksOf(2026, 11)).toEqual([44, 45, 46, 47, 48, 49]);
  });
});

describe('structure', () => {
  it('a root year: its twelve months, weeks and days, named by tags, all folded', () => {
    const t = yearTree(2026);
    expect(t.text).toBe('@y26');
    expect(t.children.map((m) => m.text)).toEqual(Array.from({ length: 12 }, (_, i) => `@m${String(i + 1).padStart(2, '0')}`));
    const oct = t.children[9];
    expect(oct.children.map((w) => w.text)).toEqual(['@w40', '@w41', '@w42', '@w43', '@w44']);
    expect(oct.children[0].children.map((d) => d.text)).toEqual([
      '@d01 @m10 @y26 @четверг', '@d02 @m10 @y26 @пятница', '@d03 @m10 @y26 @суббота', '@d04 @m10 @y26 @воскресенье',
    ]);
    expect(oct.children[3].children[0]).toEqual({ text: '@d19 @m10 @y26 @понедельник', collapsed: true, children: [] });
    expect(count(t)).toBe(1 + 12 + Array.from({ length: 12 }, (_, i) => weeksOf(2026, i + 1).length).reduce((a, b) => a + b, 0) + 365);
    // Opening a year shows its folded months, not all weeks and days.
    expect([t.collapsed, oct.collapsed, oct.children[0].collapsed]).toEqual([true, true, true]);
    expect(yearTree(2028, 1).children[1].children.at(-1)!.children.at(-1)!.text).toBe('@d29 @m02 @y28 @вторник');
  });

  it('Inbox and Calendar with a folded year; no PARA, Kanban or notes', () => {
    const trees = structureTrees(2026);
    expect(trees.map((t) => t.text)).toEqual(['📥 Inbox', 'Calendar']);
    expect(trees.map((t) => t.text)).toEqual([...STRUCTURE.map((s) => s.text), 'Calendar']);
    const all = (ts: Tree[]): Tree[] => ts.flatMap((t) => [t, ...all(t.children)]);
    expect(all(trees).some((t) => t.note)).toBe(false);
    expect(trees[0].children).toEqual([]);
    expect(trees[1].collapsed).toBe(true);
    expect(trees[1].children[0].text).toBe('@y26');
    expect(trees[1].children[0].children).toHaveLength(12);
  });

  it('goes in last at the top level and reuses existing Inbox and Calendar without duplicating', () => {
    const { doc, ctx, rows, run } = setup(['а']);
    const tags = new TagIndex(doc);
    expect(hasStructure(doc, tags)).toBe(false);
    const first = run(() => createStructure(ctx, 2026));
    expect(doc.get(doc.get(doc.root).children[1]).text).toBe('📥 Inbox');
    expect(doc.get(first).text).toBe('📥 Inbox');
    expect(findInbox(doc)).toBe(first);
    expect(dumpRows(rows, doc)).toEqual(['а', '📥 Inbox', 'Calendar [+]']);
    expect(hasStructure(doc, tags)).toBe(true);
    const calendarYear = findPeriod(doc, tags, { kind: 'year', y: 2026 })!;
    expect(findPeriod(doc, tags, day(2026, 2, 28))).not.toBeNull();
    expect(findPeriod(doc, tags, day(2026, 10, 19))).not.toBeNull();
    // Calling again reuses both Inbox and Calendar.
    run(() => createStructure(ctx, 2026));
    expect(doc.get(doc.root).children.length).toBe(3);
    expect(findPeriod(doc, tags, { kind: 'year', y: 2026 })).toBe(calendarYear);
    const oct19 = findPeriod(doc, tags, day(2026, 10, 19))!;
    expect(doc.within(oct19, calendarYear)).toBe(true);
    checkInvariants(doc);
  });
});

describe('finding periods', () => {
  const lines = [
    'проект',
    '  созвон @d19 @m10',
    '  @q4 вложенный',
    '@q4',
    '  @y25',
    '    @m10 прошлый',
    '      @w42',
    '        @d19 @m10 @воскресенье',
    '  @y2026',
    '    @m10',
    '      @w43',
    '        @d19 @m10 @понедельник',
    '          запись @d24 @m10',
    '          @m11 внутри дня',
    '        @d20 @m10 @вторник',
    '      @w44',
  ];

  it('by tags and the periods around them, year by year', () => {
    const { doc } = setup(lines);
    const tags = new TagIndex(doc);
    expect(findQuarter(doc, tags, 4)).toBe('@q4');
    expect(findPeriod(doc, tags, day(2026, 10, 19))).toBe('@d19 @m10 @понедельник');
    expect(findPeriod(doc, tags, day(2025, 10, 19))).toBe('@d19 @m10 @воскресенье');
    expect(findPeriod(doc, tags, { kind: 'month', y: 2026, m: 10 })).toBe('@m10');
    expect(findPeriod(doc, tags, { kind: 'month', y: 2025, m: 10 })).toBe('@m10 прошлый');
    expect(findPeriod(doc, tags, { kind: 'week', y: 2026, m: 10, w: 43 })).toBe('@w43');
    // A year as earlier versions wrote it is a year too.
    expect(findPeriod(doc, tags, { kind: 'quarter', y: 2026, q: 4 })).toBe('@y2026');
    expect(findPeriod(doc, tags, { kind: 'quarter', y: 2025, q: 4 })).toBe('@y25');
    expect(findPeriod(doc, tags, { kind: 'quarter', y: 2027, q: 4 })).toBeNull();
  });

  it('a day is not an entry with its tags: written in the year, the month, or the week before the day (@today)', () => {
    const entry = 'созвон @d19 @m10 @y26 @понедельник';
    for (const [after, depth] of [['  @y2026', 4], ['    @m10', 6], ['      @w43', 8]] as const) {
      const at = lines.indexOf(after);
      const { doc } = setup([...lines.slice(0, at + 1), ' '.repeat(depth) + entry, ...lines.slice(at + 1)]);
      expect(findPeriod(doc, new TagIndex(doc), day(2026, 10, 19))).toBe('@d19 @m10 @понедельник');
    }
  });

  it('never takes an entry for a period, nor a quarter below the top level', () => {
    const { doc } = setup(lines);
    const tags = new TagIndex(doc);
    expect(findPeriod(doc, tags, day(2026, 10, 24))).toBeNull();
    expect(findPeriod(doc, tags, { kind: 'month', y: 2026, m: 11 })).toBeNull();
    expect(periodAt(doc, 'созвон @d19 @m10')).toBeNull();
    expect(periodAt(doc, 'запись @d24 @m10')).toBeNull();
    expect(periodAt(doc, '@m11 внутри дня')).toBeNull();
    expect(periodAt(doc, '@q4 вложенный')).toBeNull();
    expect(findQuarter(doc, tags, 4)).toBe('@q4');
    expect(periodAt(doc, '@d20 @m10 @вторник')).toEqual(day(2026, 10, 20));
    expect(periodAt(doc, '@w43')).toEqual({ kind: 'week', y: 2026, m: 10, w: 43 });
  });

  it('follows a renamed or moved day, and loses one without its tags', () => {
    const { doc, run } = setup(lines);
    const tags = new TagIndex(doc);
    const id = '@d20 @m10 @вторник';
    run(() => doc.apply({ t: 'setText', id, from: id, to: '@d20 @m10 @вторник день рождения' }));
    expect(findPeriod(doc, tags, day(2026, 10, 20))).toBe(id);
    const n = doc.get(id);
    run(() => doc.apply({ t: 'move', id, from: { parent: n.parent!, order: n.order }, to: { parent: '@w44', order: doc.orderAt('@w44', 0) } }));
    expect(findPeriod(doc, tags, day(2026, 10, 20))).toBe(id);
    // Right in the month, out of every week, it is an entry.
    const order = doc.get(id).order;
    run(() => doc.apply({ t: 'move', id, from: { parent: '@w44', order }, to: { parent: '@m10', order: doc.orderAt('@m10', 1) } }));
    expect(findPeriod(doc, tags, day(2026, 10, 20))).toBeNull();
    run(() => doc.apply({ t: 'move', id, from: { parent: '@m10', order: doc.get(id).order }, to: { parent: '@w44', order } }));
    run(() => doc.apply({ t: 'setText', id, from: '@d20 @m10 @вторник день рождения', to: 'день рождения' }));
    expect(findPeriod(doc, tags, day(2026, 10, 20))).toBeNull();
  });
});

describe('days', () => {
  it('takes the date of a Date, and names periods', () => {
    expect(dayOf(new Date(2026, 9, 19, 23, 59))).toEqual(day(2026, 10, 19));
    expect(periodText(day(2026, 10, 19))).toBe('@d19 @m10 @y26 @понедельник');
    // 21 October is a Wednesday in 2026 and again in 2037: one title each, told apart by the year's tag.
    const [a, b] = [periodText(day(2026, 10, 21)), periodText(day(2037, 10, 21))];
    expect(a).not.toBe(b);
    expect(parseTags(a).filter((t) => !parseTags(b).includes(t))).toEqual(['@y26']);
    expect(periodName(day(2026, 10, 19))).toBe('19.10.2026');
    expect(periodName({ kind: 'quarter', y: 2026, q: 4 })).toBe('4 квартал 2026');
  });
});

describe('built on two devices at once', () => {
  it('a year and a day\'s template made on two devices before they heard of each other merge into one of each', () => {
    const { doc: base, ctx: baseCtx, run } = setup([]);
    run(() => createStructure(baseCtx, 2026));
    const copy = () => deserialize(serialize(base));
    // Each device steps into 2027 and enters the same day of 2026 (two devices open at midnight).
    const build = (doc: Doc): Op[] => {
      const ctx = { doc, rows: new VisibleRows(doc) };
      const tags = new TagIndex(doc);
      return doc.transact(() => {
        addYear(ctx, tags, 2027);
        fillDay(ctx, findPeriod(doc, tags, day(2026, 10, 21))!);
      });
    };
    const a = copy();
    const b = copy();
    const fromA = build(a);
    const fromB = build(b);
    // Another device applies both in the server's order; b rebases its own over a's.
    const c = copy();
    for (const op of [...fromA, ...fromB]) applyMerged(c, op);
    b.transact(() => {
      for (const op of [...fromB].reverse()) applyMerged(b, invert(op));
      for (const op of fromA) applyMerged(b, op);
      for (const op of fromB) applyMerged(b, op);
    });
    for (const doc of [c, b]) {
      const tags = new TagIndex(doc);
      expect(doc.get(findCalendar(doc)!).children.map((id) => doc.get(id).text)).toEqual(['@y27', '@y26']);
      const d = findPeriod(doc, tags, day(2026, 10, 21))!;
      expect(doc.get(d).children.map((k) => doc.get(k).text)).toEqual(['#daynote', '#notes', '📅']);
      checkInvariants(doc);
    }
    expect(dump(b)).toEqual(dump(c));
  });

  it('a template that went to the trash leaves its ids there: entering the emptied day again makes a new one', () => {
    const { doc, ctx, run } = setup([]);
    run(() => createStructure(ctx, 2026));
    const tags = new TagIndex(doc);
    const d = findPeriod(doc, tags, day(2026, 10, 21))!;
    run(() => fillDay(ctx, d));
    for (const k of [...doc.get(d).children]) run(() => cmd.deleteNode(ctx, k));
    expect(run(() => fillDay(ctx, d))).toBe(true);
    expect(doc.get(d).children.map((k) => doc.get(k).text)).toEqual(['#daynote', '#notes', '📅']);
    checkInvariants(doc);
  });
});

describe('addYear', () => {
  it('a calendar with years as @y26 is found, its days too, and no second year comes in', () => {
    const { doc, ctx, run } = setup([
      '@q4', '  @y26', '    @m10', '      @w43', '        @d21 @m10 @y26 @среда',
      '@q1', '  @y2026', '    @m01',
      'Inbox', '  созвон @d21 @m10 @y26 @среда',
    ]);
    const tags = new TagIndex(doc);
    expect(periodAt(doc, '@y26')).toEqual({ kind: 'quarter', y: 2026, q: 4 });
    expect(findPeriod(doc, tags, { kind: 'quarter', y: 2026, q: 4 })).toBe('@y26');
    expect(findPeriod(doc, tags, { kind: 'quarter', y: 2026, q: 1 })).toBe('@y2026');
    // Today's day: the entry with the same tags in the Inbox is not it.
    expect(findPeriod(doc, tags, day(2026, 10, 21))).toBe('@d21 @m10 @y26 @среда');
    // Each quarter there has 2026 already, whichever way it is written.
    const before = dump(doc);
    expect(run(() => addYear(ctx, tags, 2026))).toBe(false);
    expect(dump(doc)).toEqual(before);
  });

  it('inserts each new year first inside Calendar, once; undone whole', () => {
    const { doc, ctx, run } = setup([]);
    const tags = new TagIndex(doc);
    run(() => createStructure(ctx, 2026));
    const before = dump(doc);
    const ops = doc.transact(() => {
      expect(addYear(ctx, tags, 2027)).toBe(true);
      expect(addYear(ctx, tags, 2025)).toBe(true);
    });
    expect(doc.get(findCalendar(doc)!).children.map((id) => doc.get(id).text)).toEqual(['@y25', '@y27', '@y26']);
    expect(findPeriod(doc, tags, day(2027, 1, 1))).not.toBeNull();
    expect(run(() => addYear(ctx, tags, 2027))).toBe(false);
    checkInvariants(doc);
    run(() => [...ops].reverse().forEach((op) => doc.apply(invert(op))));
    expect(dump(doc)).toEqual(before);
  });

  it('creates Calendar even when only a legacy quarter exists', () => {
    const { doc, ctx, run } = setup(['@q1', '  @y2026']);
    const tags = new TagIndex(doc);
    expect(run(() => addYear(ctx, tags, 2027))).toBe(true);
    expect(doc.get(doc.root).children.map((id) => doc.get(id).text)).toEqual(['@q1', 'Calendar']);
    expect(doc.get(findCalendar(doc)!).children.map((id) => doc.get(id).text)).toEqual(['@y27']);
    expect(findPeriod(doc, tags, day(2027, 12, 31))).not.toBeNull();
  });

  it('days with their year tag are periods and are found; so are days written without it, which get it; a year `@y2026` becomes `@y26`', () => {
    const { doc } = setup([
      '@q4', '  @y2026', '    @m10', '      @w43',
      '        @d19 @m10 @понедельник', '        @d20 @m10 @вторник 2026', '        @d21 @m10 @среда день рождения', '        @d22 @m10 @y26 @четверг',
      'Inbox', '  @d23 @m10 @пятница', '  @y2027 план',
    ]);
    const tags = new TagIndex(doc);
    expect(findPeriod(doc, tags, day(2026, 10, 19))).toBe('@d19 @m10 @понедельник');
    expect(findPeriod(doc, tags, day(2026, 10, 22))).toBe('@d22 @m10 @y26 @четверг');
    expect(periodAt(doc, '@d22 @m10 @y26 @четверг')).toEqual(day(2026, 10, 22));
    // Only the calendar's years and days lacking it; a plain year left by the version before goes.
    expect(yearTags(doc)).toEqual([
      { id: '@y2026', text: '@y26' },
      { id: '@d19 @m10 @понедельник', text: '@d19 @m10 @y26 @понедельник' },
      { id: '@d20 @m10 @вторник 2026', text: '@d20 @m10 @y26 @вторник' },
      { id: '@d21 @m10 @среда день рождения', text: '@d21 @m10 @y26 @среда день рождения' },
    ]);
  });

  it('finds the years, months and weeks earlier versions left open, nothing else', () => {
    const { doc } = setup(['@q4', '  @y2026', '    @m10 [+]', '      @w43', '        @d19 @m10 @понедельник', '          #notes', 'Projects', '  @y2026 note', '    x']);
    // A week open inside a folded month too: opening the month later would show its days.
    expect(openPeriods(doc).map((id) => doc.get(id).text)).toEqual(['@y2026', '@w43']);
  });
});

describe('findInbox and findCalendar', () => {
  it('finds Inbox at top level with any emoji, formatting or extra words before/after', () => {
    expect(findInbox(setup(['а', '  Inbox']).doc)).toBeNull();
    expect(findInbox(setup(['Inboxes', '**inbox** входящие', 'Inbox']).doc)).toBe('**inbox** входящие');
    expect(findInbox(setup([]).doc)).toBeNull();
    for (const title of ['📥 Inbox', '✅ *Inbox* — разобрать', '**INBOX**📥', '[[Inbox]] ⭐', '#inbox', '📥  inbox:', 'мой Inbox', '🔥 Рабочий Inbox 2026']) {
      expect(findInbox(setup(['а', title]).doc), title).toBe(title);
    }
    expect(firstWord('📥 **Inbox** 2026')).toBe('inbox');
    expect(findInbox(setup(['📥 Inboxes']).doc)).toBeNull();
  });

  it('finds Calendar at top level with any emoji or extra words before/after', () => {
    expect(findCalendar(setup(['а', '  Calendar']).doc)).toBeNull();
    for (const title of ['Calendar', '🗓 Calendar', '📅 Мой Calendar 2026', 'Рабочий **calendar**']) {
      expect(findCalendar(setup(['а', title]).doc), title).toBe(title);
    }
    expect(findCalendar(setup(['Calendars']).doc)).toBeNull();
  });

  it('a copy of a mirror at the top level gives the bullet that holds its children', () => {
    const { doc, run } = setup(['Проекты', '  📥 Inbox', 'копия']);
    run(() => doc.apply({ t: 'setMirror', id: 'копия', from: null, to: '📥 Inbox' }));
    expect(findInbox(doc)).toBe('📥 Inbox');
  });
});

describe('fillDay', () => {
  it('leaves days with the previous template intact', () => {
    const { doc, ctx, run } = setup(['day', '  #daynote']);
    expect(run(() => fillDay(ctx, 'day'))).toBe(false);
    expect(dump(doc)).toEqual(['day', '  #daynote']);
  });

  it('auto-creates daynote_template #template at root and adds three sibling rows to an empty day only once', () => {
    const { doc, ctx, run } = setup(['@d19 @m10 @понедельник']);
    const id = '@d19 @m10 @понедельник';
    expect(run(() => fillDay(ctx, id))).toBe(true);
    expect(dump(doc)).toEqual([
      id,
      '  #daynote',
      '  #notes',
      '  📅',
      `${DAY_TEMPLATE_TITLE} [+]`,
      '  #daynote',
      '  #notes',
      '  📅',
    ]);
    const [notes] = doc.get(id).children;
    expect(doc.get(notes).children).toEqual([]);
    expect(doc.get(notes).todo).toBe(false);
    expect(doc.get(notes).note).toBe('');
    expect(run(() => fillDay(ctx, id))).toBe(false);
    checkInvariants(doc);
  });

  it('copies nested structure, notes and unchecked tasks from a custom #template daynote_template node', () => {
    const { doc, ctx, run } = setup([
      '@d20 @m10 @вторник',
      '#Template DayNote_Template',
      '  План',
      '    Главное',
      '  Итоги',
    ]);
    const tags = new TagIndex(doc);
    const tplId = '#Template DayNote_Template';
    const [tplPlan, noteChild] = doc.get(tplId).children;
    const [tplMain] = doc.get(tplPlan).children;
    run(() => {
      cmd.toggleTask(ctx, [tplMain]);
      cmd.toggleDone(ctx, [tplMain]);
      cmd.setNote(ctx, noteChild, 'Заметка');
    });
    expect(findDayTemplate(doc, tags)).toBe(tplId);

    const dayId = '@d20 @m10 @вторник';
    expect(run(() => fillDay(ctx, dayId, tags))).toBe(true);
    expect(doc.get(doc.root).children).toHaveLength(2); // no duplicate template created
    const [plan, summary] = doc.get(dayId).children;
    expect(doc.get(plan).text).toBe('План');
    const [main] = doc.get(plan).children;
    expect(doc.get(main).text).toBe('Главное');
    expect(doc.get(main).todo).toBe(true);
    expect(doc.get(main).done).toBe(false);
    expect(doc.get(summary).text).toBe('Итоги');
    expect(doc.get(summary).note).toBe('Заметка');
    checkInvariants(doc);
  });

  it('leaves the day empty when daynote_template #template has no children', () => {
    const { doc, ctx, run } = setup(['@d21 @m10 @среда', DAY_TEMPLATE_TITLE]);
    const tags = new TagIndex(doc);
    expect(run(() => fillDay(ctx, '@d21 @m10 @среда', tags))).toBe(false);
    expect(doc.get('@d21 @m10 @среда').children).toEqual([]);
    expect(doc.get(doc.root).children).toHaveLength(2);
  });

  it('dayHasEntries ignores untouched days matching default or custom template, and counts edited or legacy days', () => {
    const { doc, ctx, run } = setup([]);
    run(() => createStructure(ctx, 2026));
    const o = new Outliner(doc);
    const d1 = { y: 2026, m: 10, d: 19 };
    const d2 = { y: 2026, m: 10, d: 20 };
    const d3 = { y: 2026, m: 10, d: 21 };
    const id1 = findPeriod(doc, o.tags, { kind: 'day', ...d1 })!;
    const id2 = findPeriod(doc, o.tags, { kind: 'day', ...d2 })!;
    const id3 = findPeriod(doc, o.tags, { kind: 'day', ...d3 })!;

    // Default template day has no entries.
    run(() => fillDay(ctx, id1, o.tags));
    expect(o.dayHasEntries(d1)).toBe(false);

    // Customize daynote_template; older day with default template still has no entries.
    const tpl = findDayTemplate(doc, o.tags)!;
    o.run((c) => {
      const extra = cmd.appendChild(c, tpl);
      cmd.setText(c, extra.id, 'Привычки');
    });
    expect(o.dayHasEntries(d1)).toBe(false);

    // New day created from custom template also has no entries until edited.
    run(() => fillDay(ctx, id2, o.tags));
    expect(o.dayHasEntries(d2)).toBe(false);

    // Editing a child marks the day as having entries.
    o.run((c) => {
      const target = doc.get(id2).children[0];
      cmd.setText(c, target, 'Запись дня');
    });
    expect(o.dayHasEntries(d2)).toBe(true);

    // An older day filled with an outdated custom template is still counted as a day entry.
    o.run((c) => {
      const old = cmd.appendChild(c, id3);
      cmd.setText(c, old.id, 'Старый шаблон');
    });
    expect(o.dayHasEntries(d3)).toBe(true);
  });
});
