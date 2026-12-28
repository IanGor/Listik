import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

interface StoredOutline {
  lines: string[];
  task?: string;
  mirrors?: { copy: string; original: string }[];
}

/** Load data that could already exist when a user opens the new interface. */
async function openStoredOutline(page: Page, name: string, outline: StoredOutline) {
  await page.goto('/?demo');
  await page.evaluate(async ({ name, lines, task, mirrors }) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { build } = (await load('/tests/helpers.ts')) as typeof import('../tests/helpers');
    const { openDb, writeSnapshot } = (await load('/src/persist/db.ts')) as typeof import('../src/persist/db');
    const { serialize } = (await load('/src/persist/serialize.ts')) as typeof import('../src/persist/serialize');
    const { plainCodec } = (await load('/src/persist/codec.ts')) as typeof import('../src/persist/codec');

    const doc = build(lines);
    if (task) doc.apply({ t: 'setTodo', id: task, from: false, to: true });
    for (const mirror of mirrors ?? []) doc.apply({ t: 'setMirror', id: mirror.copy, from: null, to: mirror.original });

    const db = await openDb(name);
    try {
      await writeSnapshot(db, await plainCodec.encodeSnapshot(serialize(doc)));
    } finally {
      db.close();
    }
  }, { name, ...outline });
  await page.goto(`/?db=${name}&empty`);
}

test('inline formatting and internal links work in a stored outline', async ({ page }) => {
  await openStoredOutline(page, 'minimal-internal-link', {
    lines: ['Обычный **Жирный** *курсив* ***вместе*** ==маркер== [[Цель]]', 'Раздел', '  Цель', '    Содержимое цели'],
  });

  const row = page.locator('.row').first();
  const bold = row.getByText('Жирный', { exact: true });
  const italic = row.getByText('курсив', { exact: true });
  const both = row.getByText('вместе', { exact: true });
  await expect(bold).toHaveCSS('font-weight', '700');
  await expect(italic).toHaveCSS('font-style', 'italic');
  await expect(both).toHaveCSS('font-weight', '700');
  await expect(both).toHaveCSS('font-style', 'italic');

  // Text formatting markers stay visible and muted; link delimiters remain hidden.
  const markerInfo = await row.evaluate((el) => {
    const textColor = getComputedStyle(el.querySelector('.text')!).color;
    const shown = [...el.querySelectorAll('.md-marker')].map((m) => ({
      text: m.textContent,
      display: getComputedStyle(m).display,
      color: getComputedStyle(m).color,
      weight: getComputedStyle(m).fontWeight,
      style: getComputedStyle(m).fontStyle,
    }));
    const hidden = [...el.querySelectorAll('.md-marker-hidden')].map((m) => ({
      text: m.textContent,
      display: getComputedStyle(m).display,
    }));
    return { textColor, shown, hidden };
  });
  expect(markerInfo.shown.map((m) => m.text)).toEqual(['**', '**', '*', '*', '**', '*', '*', '**', '==', '==']);
  for (const m of markerInfo.shown) {
    expect(m.display).not.toBe('none');
    expect(m.color).not.toBe(markerInfo.textColor);
    expect(m.weight).toBe('400');
    expect(m.style).toBe('normal');
  }
  expect(markerInfo.hidden.map((m) => m.text)).toEqual(['[[', ']]']);
  for (const m of markerInfo.hidden) {
    expect(m.display).toBe('none');
  }

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    const styles = await row.evaluate((el) => {
      const read = (node: Element) => {
        const s = getComputedStyle(node);
        return { color: s.color, bg: s.backgroundColor };
      };
      return {
        plain: read(el.querySelector('.text')!),
        bold: read(el.querySelector('.md-bold:not(.md-italic)')!),
        italic: read(el.querySelector('.md-italic:not(.md-bold)')!),
        both: read(el.querySelector('.md-bold.md-italic')!),
      };
    });
    expect(new Set([styles.plain.color, styles.bold.color, styles.italic.color, styles.both.color]).size, `${theme} colors`).toBe(4);
    const boldRgb = styles.bold.color.match(/\d+/g)?.map(Number) ?? [];
    expect(boldRgb.length, `${theme} bold rgb`).toBeGreaterThanOrEqual(3);
    expect(boldRgb[2], `${theme} bold should be colored (blue tint), got ${styles.bold.color}`).toBeGreaterThan(boldRgb[0] + 20);
    for (const key of ['bold', 'italic', 'both'] as const) {
      expect(styles[key].bg, `${theme} ${key} bg`).toBe('rgba(0, 0, 0, 0)');
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });

  await row.getByText('Цель', { exact: true }).click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Цель');
  await expect(page.locator('.row')).toHaveText('Содержимое цели');

  await page.getByRole('navigation', { name: 'Путь' }).getByRole('button', { name: 'Раздел' }).click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Раздел');
  await expect(page.locator('.row').first().locator('.text')).toHaveText('Цель');
  await page.getByRole('button', { name: 'Главная', exact: true }).click();
  await expect(row.getByText('курсив', { exact: true })).toBeVisible();
});

test('expanded branches show guides at each level of nesting', async ({ page }) => {
  await openStoredOutline(page, 'minimal-branch-guides', {
    lines: ['Родитель', '  Дочерний пункт', '    Вложенный пункт', 'Соседняя ветка'],
  });
  const rows = page.locator('.row');
  await expect(rows.locator('.text')).toHaveText(['Родитель', 'Дочерний пункт', 'Вложенный пункт', 'Соседняя ветка']);
  const readGuides = () => rows.evaluateAll((elements) => elements.map((row) => {
    const guide = getComputedStyle(row, '::before');
    return guide.content === 'none' || guide.backgroundImage === 'none' ? 0 : parseFloat(guide.width);
  }));
  const [root, child, grandchild, sibling] = await readGuides();
  expect(root).toBe(0);
  expect(child).toBeGreaterThan(0);
  expect(grandchild).toBeGreaterThan(child);
  expect(sibling).toBe(0);
  await rows.first().getByRole('button', { name: 'Свернуть пункт' }).click();
  await expect(rows).toHaveCount(2);
  expect(await readGuides()).toEqual([0, 0]);
});

test('Shift+arrows select text by line and then extend and shrink through visible rows', async ({ page }) => {
  // Equal visual widths keep native vertical caret movement at the line ends.
  const parent = '11111\n22222\n33333';
  await openStoredOutline(page, 'minimal-key-selection', {
    lines: ['Before', parent, '  Child [+]', '    Hidden', '  Next child', 'After'],
  });
  const rows = page.locator('.row');
  const selected = page.locator('.row.selected .text');
  const editor = rows.locator('.text[contenteditable]');
  const selectedText = () => page.evaluate(() => getSelection()?.toString());
  await rows.nth(1).locator('.text').click();
  await editor.press('Control+Home');
  for (const text of ['11111\n', '11111\n22222\n', parent]) {
    await page.keyboard.press('Shift+ArrowDown');
    expect(await selectedText()).toBe(text);
    await expect(editor).toBeFocused();
  }

  await page.keyboard.press('Shift+ArrowDown');
  await expect(selected).toHaveText([parent, 'Child', 'Next child']);
  await expect(editor).toHaveCount(0);
  await page.keyboard.press('Shift+ArrowUp');
  await expect(selected).toHaveText(['Before', parent, 'Child', 'Next child']);
  await page.keyboard.press('Shift+ArrowDown');
  await expect(selected).toHaveText([parent, 'Child', 'Next child']);
  await page.keyboard.press('Escape');
  await expect(selected).toHaveCount(0);

  await rows.nth(1).locator('.text').click();
  await editor.press('Control+End');
  for (const text of ['\n33333', '\n22222\n33333', parent]) {
    await page.keyboard.press('Shift+ArrowUp');
    expect(await selectedText()).toBe(text);
    await expect(editor).toBeFocused();
  }
  await page.keyboard.press('Shift+ArrowUp');
  await expect(selected).toHaveText([parent, 'Child', 'Next child']);
});

test('Shift+arrows follow soft wrapping before selecting the row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wrapped = 'word '.repeat(24).trimEnd();
  await openStoredOutline(page, 'minimal-wrapped-selection', { lines: [wrapped] });
  const editor = page.locator('.row .text[contenteditable]');
  const selected = page.locator('.row.selected .text');
  await page.locator('.row .text').click();
  await editor.press('Control+Home');
  await editor.press('ArrowRight');
  const focusLine = () => editor.evaluate((el) => {
    const selection = getSelection()!;
    const range = document.createRange();
    range.setStart(selection.focusNode!, selection.focusOffset);
    const height = parseFloat(getComputedStyle(el).lineHeight);
    return Math.floor((range.getBoundingClientRect().top - el.getBoundingClientRect().top) / height);
  });
  const first = await focusLine();
  await page.keyboard.press('Shift+ArrowDown');
  expect(await focusLine()).toBe(first + 1);
  await page.keyboard.press('Shift+ArrowDown');
  expect(await focusLine()).toBe(first + 2);
  await expect(selected).toHaveCount(0);

  await editor.press('Control+End');
  await editor.press('Shift+ArrowDown');
  await expect(selected).toHaveText([wrapped]);
});

test('keyboard selection keeps its moving endpoint in view', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 300 });
  const lines = Array.from({ length: 50 }, (_, index) => `Item ${index + 1}`);
  await openStoredOutline(page, 'minimal-selection-scroll', { lines });
  await page.locator('.row .text', { hasText: /^Item 1$/ }).click();
  await page.keyboard.press('Control+End');
  for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.row.selected').getByText('Item 20', { exact: true })).toBeInViewport();
  await expect(page.locator('.row.selected').getByText('Item 21', { exact: true })).toHaveCount(0);
});

test('Shift+click selects the subtree interval through text or a bullet dot', async ({ page }) => {
  const parent = 'Parent\nsecond line';
  await openStoredOutline(page, 'minimal-click-selection', {
    lines: ['Before', parent, '  Child', '    Grandchild', 'After'],
  });
  const rows = page.locator('.row');
  const selected = page.locator('.row.selected .text');
  const dot = (index: number) => rows.nth(index).getByRole('button', { name: 'Открыть пункт' });
  await rows.first().locator('.text').click();
  await rows.nth(1).locator('.text').click({ modifiers: ['Shift'] });
  await expect(selected).toHaveText(['Before', parent, 'Child', 'Grandchild']);
  await expect(rows.locator('[contenteditable]')).toHaveCount(0);
  const style = await rows.nth(1).evaluate((row) => ({
    fill: getComputedStyle(row, '::after').backgroundColor,
    guide: getComputedStyle(row.querySelector('.body')!, '::before').width,
  }));
  expect(style.fill).not.toBe('rgba(0, 0, 0, 0)');
  expect(style.guide).toBe('1px');

  await dot(4).click({ modifiers: ['Shift'] });
  await expect(selected).toHaveText(['Before', parent, 'Child', 'Grandchild', 'After']);
  await expect(page.locator('.crumb.current')).toHaveAccessibleName('Главная');
  await page.keyboard.press('Escape');
  await expect(selected).toHaveCount(0);

  await rows.nth(2).locator('.text').click();
  await rows.nth(2).locator('.text').click({ modifiers: ['Shift'] });
  await expect(selected).toHaveText(['Child', 'Grandchild']);
  await dot(0).click({ modifiers: ['Shift'] });
  await expect(selected).toHaveText(['Before', parent, 'Child', 'Grandchild']);
  await dot(1).click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText(parent);
  await expect(selected).toHaveCount(0);
});

test('tags have a theme-aware fill and stay editable as text', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?db=minimal-tags&empty');
  const text = page.locator('.row .text');
  const editor = page.locator('.row .text[contenteditable]');
  await text.click();
  await editor.fill('Заметка #работа @дом https://example.com');
  await editor.press('Escape');

  const tags = text.locator('.tag');
  await expect(tags).toHaveText(['#работа', '@дом']);
  for (const tag of await tags.all()) await expect(tag).toHaveCSS('box-shadow', 'none');
  const first = (await tags.first().boundingBox())!;
  const second = (await tags.last().boundingBox())!;
  expect(second.x - (first.x + first.width)).toBeGreaterThanOrEqual(6);

  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    const styles = await text.evaluate((el) => {
      const read = (node: Element) => {
        const s = getComputedStyle(node);
        return { color: s.color, bg: s.backgroundColor };
      };
      const [hash, at] = el.querySelectorAll('.tag');
      return { plain: read(el), hash: read(hash), at: read(at), link: read(el.querySelector('a')!) };
    });
    expect(new Set([styles.plain.color, styles.hash.color, styles.at.color, styles.link.color]).size, `${theme} tag colors`).toBe(4);
    expect(styles.hash.color).toBe(theme === 'light' ? 'rgb(91, 71, 133)' : 'rgb(185, 168, 222)');
    await text.click({ position: { x: 8, y: 8 } });
    await expect(editor).toBeFocused();
    expect(await editor.evaluate(el => getComputedStyle(el, '::highlight(edit-tag)').color)).toBe(styles.hash.color);
    await editor.press('Escape');
    expect(styles.hash.bg, `${theme} # bg`).not.toBe('rgba(0, 0, 0, 0)');
    expect(styles.at.bg, `${theme} @ bg`).not.toBe('rgba(0, 0, 0, 0)');
    expect(styles.hash.bg, `${theme} distinct bg`).not.toBe(styles.at.bg);
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // Clicking a tag filters the current branch; clicking plain text edits the row.
  await tags.first().click();
  await expect(page.getByRole('region', { name: 'Активный фильтр' })).toContainText('#работа');
  await tags.first().click();
  await expect(page.getByRole('region', { name: 'Активный фильтр' })).toHaveCount(0);

  await text.click({ position: { x: 8, y: 8 } });
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText('Заметка #работа @дом https://example.com');
});

test('clicking a tag filters to matched nodes with their children, and omnibox jumps or filters in scope', async ({ page }) => {
  await openStoredOutline(page, 'minimal-omnibox-search', {
    lines: [
      'Работа',
      '  Стартап #финтех',
      '    Питч-дек',
      '    Метрики',
      '  Обычная задача',
      'Дом',
      '  Купить',
      '    Молоко',
      '  Пойти купить хлеб',
      '  Закупки',
    ],
  });

  // 1. Clicking #финтех filters to matched nodes and their children, hiding unrelated siblings.
  await page.locator('.tag', { hasText: '#финтех' }).click();
  const rows = page.locator('.row .text');
  const filter = page.getByRole('region', { name: 'Активный фильтр' });
  const outlineColumn = page.locator('.minimal-outline .window');
  const expectFilterEdges = async (column: typeof outlineColumn) => {
    await expect(column).toBeVisible();
    const filterBox = (await filter.boundingBox())!;
    const columnBox = (await column.boundingBox())!;
    expect(filterBox.x).toBeCloseTo(columnBox.x, 0);
    expect(filterBox.x + filterBox.width).toBeCloseTo(columnBox.x + columnBox.width, 0);
  };
  await expect(rows).toHaveText(['Работа', 'Стартап #финтех', 'Питч-дек', 'Метрики']);
  await expect(filter).toContainText('#финтех');
  await expectFilterEdges(outlineColumn);

  // Entering a matched node by its bullet dot clears the filter.
  await page.locator('.row', { hasText: 'Стартап #финтех' }).getByRole('button', { name: 'Открыть пункт' }).click();
  await expect(filter).toHaveCount(0);
  await expect(rows).toHaveText(['Питч-дек', 'Метрики']);

  // 2. Inside «Стартап #финтех», Ctrl+K opens omnibox with scope chip, finds «Купить» outside scope, and jumps to it.
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Поиск и переход' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.omnibox-chip')).toContainText('Стартап #финтех');

  const input = dialog.getByRole('textbox', { name: 'Поиск и переход к узлу' });
  await input.fill('куп');
  // Ranked by priority: «Купить» before «Пойти купить хлеб» before «Закупки».
  const titles = dialog.locator('.omnibox-title');
  await expect(titles).toHaveText(['Купить', 'Пойти купить хлеб', 'Закупки']);
  await dialog.locator('.omnibox-item', { hasText: 'Купить' }).first().click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Купить');
  await expect(rows).toHaveText(['Молоко']);

  // 3. Scope into another node via Tab / scope button and filter inside it.
  await page.getByRole('button', { name: 'Поиск и переход' }).click();
  await expect(dialog).toBeVisible();
  await input.fill('Работа');
  await dialog.getByRole('button', { name: 'Искать внутри «Работа»' }).click();
  await expect(dialog.locator('.omnibox-chip')).toContainText('Работа');
  await expect(input).toHaveValue('');
  await input.fill('#финтех');
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Работа');
  await expect(rows).toHaveText(['Стартап #финтех', 'Питч-дек', 'Метрики']);
  await expect(filter).toContainText('#финтех');
  await expectFilterEdges(page.locator('.minimal-branch-head'));
  await expectFilterEdges(outlineColumn);
  await page.setViewportSize({ width: 412, height: 915 });
  await page.getByRole('tab', { selected: true }).click();
  await expectFilterEdges(page.locator('.minimal-branch-head'));
  await expectFilterEdges(outlineColumn);

  // Esc outside editing clears the filter.
  await page.keyboard.press('Escape');
  await expect(filter).toHaveCount(0);
  await expect(rows).toHaveText(['Стартап #финтех', 'Питч-дек', 'Метрики', 'Обычная задача']);
});

test('omnibox prioritizes matches near today and offers creating new nodes in Inbox even with partial matches', async ({ page }) => {
  await page.goto('/?db=minimal-omnibox-create&empty');

  // Create a root-level exact match and a today-level match for the same query.
  const firstRow = page.locator('.row .text').first();
  await firstRow.click();
  const editor = page.locator('.row .text[contenteditable]');
  await editor.fill('Релиз');
  await editor.press('Escape');

  await page.getByRole('button', { name: 'Сегодня', exact: true }).click();
  const dayNote = page.locator('.row .text').first();
  await dayNote.click();
  await page.locator('.row .text[contenteditable]').fill('Релиз сегодня с командой');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Главная' }).click();

  // 1. Today's match ranks above the root-level match; partial matches still show "Создать ... в Inbox".
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Поиск и переход' });
  const input = dialog.getByRole('textbox', { name: 'Поиск и переход к узлу' });
  await input.fill('Релиз');
  await expect(dialog.locator('.omnibox-title')).toHaveText(['Релиз сегодня с командой', 'Релиз']);
  const createPartial = dialog.locator('.omnibox-create');
  await expect(createPartial).toBeVisible();
  await expect(createPartial).toContainText('Создать «Релиз»');
  await expect(createPartial).toContainText('в Inbox');

  // 2. When no node matches, "Создать ... в Inbox" replaces "Ничего не найдено" and Enter creates it in Inbox.
  await input.fill('Новая мысль из омнибокса');
  await expect(dialog.locator('.omnibox-empty')).toHaveCount(0);
  const createOnly = dialog.locator('.omnibox-create');
  await expect(createOnly).toBeVisible();
  await expect(createOnly).toContainText('Создать «Новая мысль из омнибокса»');
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.minimal-branch-title')).toContainText('Inbox');
  await expect(page.locator('.row .text').first()).toHaveText('Новая мысль из омнибокса');

  // 3. Clicking "Создать ... в Inbox" even when a partial match exists also creates a new node in Inbox.
  await page.keyboard.press('Control+k');
  await input.fill('Релиз');
  await dialog.locator('.omnibox-create').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.row .text').first()).toHaveText('Релиз');
});

test('[[ and (( autocomplete prioritizes today nested nodes, today itself, and outward calendar nodes', async ({ page }) => {
  await page.goto('/?db=minimal-suggest-calendar-order&empty');

  // Create a root-level exact match outside the calendar.
  await page.locator('.row .text').first().click();
  await page.locator('.row .text[contenteditable]').fill('Релиз');
  await page.keyboard.press('Escape');

  // Navigate to today and add a nested match inside today.
  await page.getByRole('button', { name: 'Сегодня', exact: true }).click();
  const dayTitle = (await page.locator('.minimal-branch-title').textContent())?.trim() ?? '';
  await page.locator('.row .text').first().click();
  await page.locator('.row .text[contenteditable]').fill('План релиз на сегодня');
  await page.keyboard.press('Enter');

  // Today's three children precede the day itself in both suggestion lists.
  const todayLabels = ['План релиз на сегодня', '#notes', '📅', dayTitle];
  await page.keyboard.type('[[');
  const linkSuggest = page.getByRole('listbox', { name: 'Ссылки' });
  await expect(linkSuggest).toBeVisible();
  const emptyLinkLabels = await linkSuggest.locator('.suggest-label').allTextContents();
  expect(emptyLinkLabels.slice(0, todayLabels.length)).toEqual(todayLabels);

  // With query 'Релиз', today's nested match still beats the root-level exact match.
  await page.keyboard.type('Релиз');
  await expect(linkSuggest.locator('.suggest-label')).toHaveText(['План релиз на сегодня', 'Релиз']);
  await page.keyboard.press('Escape');

  // Same ordering applies for (( mirror suggestions.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('((');
  const mirrorSuggest = page.getByRole('listbox', { name: 'Зеркала' });
  await expect(mirrorSuggest).toBeVisible();
  const emptyMirrorLabels = await mirrorSuggest.locator('.suggest-label').allTextContents();
  expect(emptyMirrorLabels.slice(0, todayLabels.length)).toEqual(todayLabels);

  await page.keyboard.type('Релиз');
  await expect(mirrorSuggest.locator('.suggest-label')).toHaveText(['План релиз на сегодня', 'Релиз']);
});

test('empty omnibox shows 5 to 10 favorites based on viewport height and switches via keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openStoredOutline(page, 'minimal-omnibox-favorites', {
    lines: [
      'Корень',
      '  Уровень 1',
      '    Глубокая ветка',
      'Ветка 2',
      'Ветка 3',
      'Ветка 4',
      'Ветка 5',
      'Ветка 6',
      'Ветка 7',
      'Ветка 8',
      'Ветка 9',
      'Ветка 10',
      'Ветка 11',
      'Ветка 12',
    ],
  });

  // Star 12 branches (including a deeply nested empty branch).
  const starBranch = async (label: string) => {
    await page.locator('.row', { hasText: label }).first().locator('.bullet').click();
    await page.locator('[data-action="minimal.branch.favorite"]').click();
  };
  await page.locator('.row', { hasText: 'Корень' }).first().locator('.bullet').click();
  await page.locator('.row', { hasText: 'Уровень 1' }).first().locator('.bullet').click();
  await starBranch('Глубокая ветка');
  await page.getByRole('button', { name: 'Главная' }).click();
  for (let i = 2; i <= 12; i++) {
    await starBranch(`Ветка ${i}`);
    await page.getByRole('button', { name: 'Главная' }).click();
  }

  // Visit a non-favorite branch so it appears under the divider in the empty omnibox.
  await page.locator('.row', { hasText: 'Корень' }).first().locator('.bullet').click();
  await page.getByRole('button', { name: 'Главная' }).click();

  // Tall viewport shows 10 favorites with star icons, then a subtle divider and recent branch with clock icon (no text section headers).
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Поиск и переход' });
  await expect(dialog.locator('.omnibox-section')).toHaveCount(0);
  await expect(dialog.locator('.omnibox-fav-icon')).toHaveCount(10);
  await expect(dialog.locator('.omnibox-divider')).toHaveCount(1);
  await expect(dialog.locator('.omnibox-recent-icon')).toHaveCount(3);
  await expect(dialog.locator('.omnibox-item').nth(10).locator('.omnibox-title')).toHaveText('Корень');
  await expect(dialog.locator('.omnibox-item').first().locator('.omnibox-title')).toHaveText('Глубокая ветка');
  await expect(dialog.locator('.omnibox-item').first().locator('.omnibox-path')).toHaveText('Уровень 1 › Корень');
  const activeBg = await dialog.locator('.omnibox-item.active').evaluate((el) => getComputedStyle(el).backgroundColor);
  const boxBg = await dialog.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(activeBg).not.toBe(boxBg);
  expect(activeBg).not.toBe('rgba(0, 0, 0, 0)');

  // Short viewport caps favorites to 5 (plus up to 3 recent branches below the divider).
  await page.setViewportSize({ width: 1280, height: 500 });
  await expect(dialog.locator('.omnibox-fav-icon')).toHaveCount(5);
  await expect(dialog.locator('.omnibox-recent-icon')).toHaveCount(3);

  // ArrowDown + Enter switches directly to the second favorite (even though it is an empty branch).
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.minimal-branch-title')).toHaveText('Ветка 2');

  // Alt+[ steps back to root, Alt+] steps forward to Ветка 2.
  await page.keyboard.press('Alt+BracketLeft');
  await expect(page.locator('.crumb.current')).toHaveAccessibleName('Главная');
  await page.keyboard.press('Alt+BracketRight');
  await expect(page.locator('.minimal-branch-title')).toHaveText('Ветка 2');
});

test('hide completed hides done tasks with a quiet indicator, persists across reload, and still shows done items in search/filter', async ({ page }) => {
  await openStoredOutline(page, 'minimal-hide-completed', {
    lines: ['Проект', '  Открытая #work', '  Сделанная #work'],
  });
  await page.locator('.row', { hasText: 'Проект' }).first().locator('.bullet').click();

  // Turn the second row into a completed task.
  const doneRow = page.locator('.row', { hasText: 'Сделанная' });
  await doneRow.locator('.text').click();
  await page.keyboard.press('Control+l');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Escape');
  await expect(page.locator('.row')).toHaveCount(2);

  // Toggle Hide Completed via shortcut.
  await page.keyboard.press('Control+Shift+O');
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(page.locator('.row .text')).toHaveText(['Открытая #work']);
  const indicator = page.locator('[data-action="minimal.show-completed"]');
  await expect(indicator).toContainText('Скрыто выполненных: 1');

  // Search / tag filter still shows completed items.
  await page.locator('.tag', { hasText: '#work' }).click();
  await expect(page.locator('.row')).toHaveCount(2);
  await expect(indicator).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(indicator).toBeVisible();

  // Persists across reload; clicking the quiet indicator shows completed tasks again.
  await page.reload();
  await expect(page.locator('.row')).toHaveCount(1);
  await expect(indicator).toBeVisible();
  await indicator.click();
  await expect(page.locator('.row')).toHaveCount(2);
  await expect(indicator).toHaveCount(0);

  // /time inserts current HH:MM while editing.
  await page.locator('.row').first().locator('.text').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' /time');
  await expect.poll(async () => page.locator('.row .text[contenteditable]').textContent()).toMatch(/Открытая #work \d{2}:\d{2}$/);
});

test('quick capture prepends to auto-created Inbox and Trash restores deleted rows in minimal UI', async ({ page }) => {
  await openStoredOutline(page, 'minimal-capture-trash', {
    lines: ['Первая строка', 'Вторая строка'],
  });

  // Desktop: capture is in the document menu (and Ctrl+Shift+Space), not a topbar button.
  await expect(page.locator('.minimal-topbar [data-action="minimal.capture"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Меню документа' }).click();
  await page.getByRole('menuitem', { name: /Записать в Inbox/ }).click();

  const captureInput = page.getByRole('dialog', { name: 'Запись в Inbox' }).locator('input');
  await expect(captureInput).toBeFocused();
  await captureInput.fill('Первая мысль');
  await captureInput.press('Enter');

  // Second capture via shortcut goes to the very top of Inbox.
  await page.keyboard.press('Control+Shift+Space');
  await expect(captureInput).toBeFocused();
  await captureInput.fill('Вторая мысль');
  await captureInput.press('Enter');

  // Open auto-created Inbox and verify prepended order.
  await page.locator('.row', { hasText: 'Inbox' }).first().locator('.bullet').click();
  await expect(page.locator('.row .text')).toHaveText(['Вторая мысль', 'Первая мысль']);

  // Delete the first row via selection + Backspace, then restore it from Trash in menu.
  await page.locator('.row').first().locator('.text').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(page.locator('.row .text')).toHaveText(['Первая мысль']);

  await page.getByRole('button', { name: 'Меню документа' }).click();
  await page.getByRole('menuitem', { name: /Корзина/ }).click();
  const trash = page.locator('.trash');
  await expect(trash).toBeVisible();
  await expect(trash).toContainText('Вторая мысль');
  await trash.getByRole('button', { name: 'Вернуть' }).first().click();
  await expect(page.locator('.row .text')).toHaveText(['Вторая мысль', 'Первая мысль']);

  // Delete again and permanently empty Trash via two-click confirmation link.
  await page.locator('.row').first().locator('.text').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  const emptyBtn = trash.locator('[data-action="Trash.empty"]');
  await expect(emptyBtn).toHaveText('Очистить');
  await emptyBtn.click();
  await expect(emptyBtn).toHaveText('Точно очистить?');
  await emptyBtn.click();
  await expect(emptyBtn).toHaveCount(0);
  await expect(trash).toContainText('Корзина пуста');
});

test('supports [[ and (( autocomplete, unresolved link brackets, equal mirror deletion, Ctrl+Shift+M move, and quiet refs popover', async ({ page }) => {
  await openStoredOutline(page, 'minimal-links-mirrors-refs', {
    lines: [
      'Проект Альфа',
      '  Задача 1',
      'Проект Бета',
      '  Черновик',
    ],
  });

  // 1. Unresolved [[...]] renders as plain brackets without portal class; resolved [[Проект Альфа]] renders as .link and adds ↗ 1 badge.
  const draftRow = page.locator('.row', { hasText: 'Черновик' });
  await draftRow.locator('.text').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' [[Нет такой]] ');
  await page.keyboard.type('[[');
  await expect(page.locator('.suggest')).toBeVisible();
  await page.keyboard.type('Альфа');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');

  await expect(draftRow.locator('.link-unresolved')).toHaveText('[[Нет такой]]');
  await expect(draftRow.locator('.link')).toHaveText('Проект Альфа');

  // Quiet ↗ 1 badge appears right on the row "Проект Альфа" in the list, and its popover jumps to the mention.
  const alphaRow = page.locator('.row', { hasText: 'Проект Альфа' }).first();
  const alphaBadge = alphaRow.locator('[data-action="minimal.refs"]');
  await expect(alphaBadge).toContainText('1');
  await alphaBadge.click();
  const popover = page.getByRole('dialog', { name: 'Связи узла' });
  await expect(popover).toBeVisible();
  await expect(popover).toContainText('Черновик');
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();

  // The target's counter follows the mention while its source is still being edited.
  await draftRow.locator('.text').click({ position: { x: 4, y: 8 } });
  const draftEditor = draftRow.locator('.text[contenteditable]');
  await draftEditor.fill('Черновик [[Нет такой]]');
  await expect(alphaBadge).toHaveCount(0);
  await draftEditor.fill('Черновик [[Нет такой]] [[Проект Альфа]]');
  await expect(alphaBadge).toContainText('1');
  await draftEditor.press('Escape');

  // 2. Create a mirror via (( inside Проект Бета, verify ↗ 2 (1 mirror copy + 1 backlink) and equal deletion.
  await page.locator('.row', { hasText: 'Проект Бета' }).first().locator('.bullet').click();
  await page.locator('.row', { hasText: 'Черновик' }).locator('.text').click({ position: { x: 4, y: 8 } });
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('((');
  await expect(page.locator('.suggest')).toBeVisible();
  await page.keyboard.type('Альфа');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');

  const mirrorRow = page.locator('.row.mirror', { hasText: 'Проект Альфа' });
  await expect(mirrorRow).toHaveCount(1);
  await expect(mirrorRow.locator('[data-action="minimal.refs"]')).toContainText('2');

  // Deleting this mirror copy removes only this copy; original in root survives.
  await mirrorRow.locator('.text').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(mirrorRow).toHaveCount(0);
  await page.getByRole('button', { name: 'Главная' }).click();
  await expect(page.locator('.row', { hasText: 'Проект Альфа' }).first()).toBeVisible();

  // 3. Ctrl+Shift+M physically moves Задача 1 into Проект Бета via omnibox.
  await page.locator('.row', { hasText: 'Задача 1' }).first().locator('.text').click();
  await page.keyboard.press('Control+Shift+M');
  const moveDialog = page.getByRole('dialog', { name: 'Переместить в узел' });
  await expect(moveDialog).toBeVisible();
  await moveDialog.locator('input').fill('Бета');
  await moveDialog.locator('input').press('Enter');
  await expect(moveDialog).toBeHidden();

  await page.locator('.row', { hasText: 'Проект Бета' }).first().locator('.bullet').click();
  await expect(page.locator('.row .text')).toContainText(['Задача 1']);
});

test('stored #template survives opening and reload and can be inserted via slash command', async ({ page }) => {
  const lines = ['Встреча #template', '  Повестка', '  Итоги', 'Место для шаблона'];
  await openStoredOutline(page, 'minimal-templates', { lines });
  const rows = page.locator('.row .text');
  const expected = lines.map((line) => line.trimStart());
  await expect(rows).toHaveText(expected);
  await page.reload();
  await expect(rows).toHaveText(expected);

  await rows.last().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('/встр');
  const suggest = page.locator('.suggest');
  await expect(suggest).toBeVisible();
  await expect(suggest).toContainText('Встреча');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');

  await expect(rows).toHaveText([
    'Встреча #template',
    'Повестка',
    'Итоги',
    'Повестка',
    'Итоги',
  ]);
});

test('dropping a file uploads it via Google Drive hook and inserts a clickable Markdown link, and Drive settings persist', async ({ page }) => {
  await openStoredOutline(page, 'minimal-gdrive-drop', {
    lines: ['Спецификация'],
  });

  // Configure Google Drive Client ID from the menu and verify it persists.
  await page.getByRole('button', { name: 'Меню документа' }).click();
  await page.getByRole('menuitem', { name: 'Google Диск…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Настройка Google Диска' });
  await dialog.getByRole('textbox', { name: 'Google OAuth Client ID' }).fill('test-client.apps.googleusercontent.com');
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('listik-gdrive-client-id'))).toBe('test-client.apps.googleusercontent.com');

  // Mock the browser upload endpoint and drop a file onto the row.
  await page.evaluate(() => {
    (window as unknown as { __listikDriveUpload: (f: File) => Promise<{ id: string; name: string; url: string }> }).__listikDriveUpload = async (file: File) => ({
      id: 'drive-123',
      name: file.name,
      url: 'https://drive.google.com/file/d/drive-123/view',
    });
    const row = document.querySelector('.row')!;
    const dt = new DataTransfer();
    dt.items.add(new File(['hello'], 'Spec_Q3.pdf', { type: 'application/pdf' }));
    row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });

  const link = page.locator('.row .text a.url');
  await expect(link).toHaveText('Spec_Q3.pdf');
  await expect(link).toHaveAttribute('href', 'https://drive.google.com/file/d/drive-123/view');
});

test('an unresolved link edits its source and leaves Inbox alone', async ({ page }) => {
  await openStoredOutline(page, 'minimal-unresolved-link', {
    lines: ['📥 Inbox', 'Ссылка на [[Несуществующий пункт]]'],
  });

  const row = page.locator('.row').last();
  await row.getByText('Несуществующий пункт', { exact: true }).click();
  await expect(row.locator('[contenteditable]')).toBeFocused();
  await expect(page.locator('.crumb.current')).toHaveAccessibleName('Главная');

  const inbox = page.locator('.row').filter({ hasText: '📥 Inbox' });
  await inbox.getByRole('button', { name: 'Открыть пункт' }).click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('📥 Inbox');
  await expect(page.locator('.row')).toHaveCount(0);
});

test('an existing mirror opens its children and edits the shared text', async ({ page }) => {
  await openStoredOutline(page, 'minimal-existing-mirror', {
    lines: ['Источник', '  Общий текст', '    Дочерний пункт', 'Зеркала', '  Копия'],
    mirrors: [{ copy: 'Копия', original: 'Общий текст' }],
  });

  const rows = page.locator('.row');
  const copies = rows.filter({ has: page.locator('.text', { hasText: /^Общий текст$/ }) });
  const home = page.getByRole('button', { name: 'Главная', exact: true });
  await expect(copies).toHaveCount(2);
  await copies.last().getByRole('button', { name: 'Открыть пункт' }).click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Общий текст');
  await expect(rows.locator('.text')).toHaveText('Дочерний пункт');

  await home.click();
  await copies.last().locator('.text').click();
  const editor = rows.locator('[contenteditable]');
  await editor.fill('Обновлённый текст');
  await editor.press('Escape');
  await expect(rows.locator('.text', { hasText: /^Обновлённый текст$/ })).toHaveCount(2);

  await expect(async () => {
    const updated = await page.evaluate(async () => {
      const file = '/src/persist/idb.ts';
      const { Persistence } = (await import(/* @vite-ignore */ file)) as typeof import('../src/persist/idb');
      return (await Persistence.read('minimal-existing-mirror')).get('Общий текст').text;
    });
    expect(updated).toBe('Обновлённый текст');
  }).toPass({ timeout: 5000 });
  await page.reload();
  await expect(rows.locator('.text', { hasText: /^Обновлённый текст$/ })).toHaveCount(2);
});

test('existing tasks can be checked and unchecked by pointer and keyboard', async ({ page }) => {
  await openStoredOutline(page, 'minimal-existing-task', { lines: ['Дело', 'Следующее'], task: 'Дело' });

  const box = page.getByRole('checkbox');
  const face = box.locator('.check-face');
  const opacity = () => face.evaluate((el) => getComputedStyle(el).opacity);
  const size = () => face.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
  await expect(box).not.toBeChecked();
  await expect.poll(opacity).toBe('1');
  const radius = await face.evaluate((el) => getComputedStyle(el).borderRadius);
  expect(radius).toBe('4px');
  const baseSize = await size();
  await box.hover();
  expect(await page.evaluate(() => document.documentElement.classList.contains('mouse'))).toBe(true);
  expect(await size()).toEqual(baseSize);
  await box.click();
  await expect(box).toBeChecked();
  await expect.poll(opacity).toBe('0.8');
  expect(await size()).toEqual(baseSize);
  await page.mouse.move(0, 0);
  expect(await size()).toEqual(baseSize);
  await expect(box).toHaveAccessibleName('Снять отметку');
  // Completed task stays in place in minimal mode.
  await page.waitForTimeout(350);
  await expect(page.locator('.row .text')).toHaveText(['Дело', 'Следующее']);
  await box.press('Space');
  await expect(box).not.toBeChecked();
  await expect.poll(opacity).toBe('1');
  await box.press('Enter');
  await expect(box).toBeChecked();
});

test('folding in a filter survives navigation, clearing search and reload', async ({ page }) => {
  await openStoredOutline(page, 'remember-filter-folds', {
    lines: ['Проект', '  Раздел #память', '    Запись', 'Другая ветка'],
  });
  const row = (name: string) => page.locator('.row').filter({ has: page.locator('.text', { hasText: new RegExp(`^${name}$`) }) });
  const enter = (name: string) => row(name).getByRole('button', { name: 'Открыть пункт', exact: true }).click();
  await enter('Проект');
  await page.locator('.row .tag').click();
  await expect(page.locator('.row .text')).toHaveText(['Раздел #память', 'Запись']);
  await row('Раздел #память').locator('.toggle').click();
  await expect(page.locator('.row .text')).toHaveText(['Раздел #память']);
  await page.locator('.crumbs .crumb').first().click();
  // Reapplying the same filter while navigating up must not reopen the node.
  await expect(page.locator('.row .text')).toHaveText(['Проект', 'Раздел #память']);
  await page.keyboard.press('Escape');
  await enter('Другая ветка');
  await page.locator('.crumbs .crumb').first().click();
  await enter('Проект');
  await expect(page.locator('.row .text')).toHaveText(['Раздел #память']);
  await page.reload();
  await page.locator('.row .tag').click();
  await expect(page.locator('.row .text')).toHaveText(['Раздел #память']);
  await row('Раздел #память').locator('.toggle').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.row .text')).toHaveText(['Раздел #память', 'Запись']);
});

test('returning to a branch preserves mixed folding at every depth', async ({ page }) => {
  await openStoredOutline(page, 'remember-branch-folds', {
    lines: ['Проект', '  Раздел A', '    Подраздел', '      Запись A', '  Раздел B', '    Запись B', 'Другая ветка', '  Запись C'],
  });
  const row = (name: string) => page.locator('.row').filter({ has: page.locator('.text', { hasText: new RegExp(`^${name}$`) }) });
  const enter = (name: string) => row(name).getByRole('button', { name: 'Открыть пункт', exact: true }).click();
  const texts = () => page.locator('.row .text').allTextContents();
  await enter('Проект');
  await page.getByRole('button', { name: 'Добавить в избранное', exact: true }).click();
  await row('Подраздел').locator('.toggle').click();
  await row('Раздел B').locator('.toggle').click();
  const folded = ['Раздел A', 'Подраздел', 'Раздел B'];
  await expect.poll(texts).toEqual(folded);
  await page.locator('.crumbs .crumb').first().click();
  await enter('Другая ветка');
  await page.keyboard.press('Alt+[');
  await page.keyboard.press('Alt+[');
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Проект');
  await expect.poll(texts).toEqual(folded);
  await page.reload();
  await expect.poll(texts).toEqual(folded);
  await page.locator('.minimal-cal').getByRole('button', { name: 'Сегодня', exact: true }).click();
  await page.locator('.minimal-fav-link', { hasText: 'Проект' }).click();
  await expect.poll(texts).toEqual(folded);
  await page.locator('.minimal-cal').getByRole('button', { name: 'Сегодня', exact: true }).click();
  await page.getByRole('button', { name: 'Поиск и переход', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Поиск и переход' });
  await dialog.getByRole('textbox').fill('Проект');
  await dialog.locator('.omnibox-item').filter({ has: page.locator('.omnibox-title', { hasText: /^Проект$/ }) }).click();
  await expect.poll(texts).toEqual(folded);
  await row('Раздел B').locator('.toggle').click();
  await page.locator('.crumbs .crumb').first().click();
  await enter('Проект');
  await expect.poll(texts).toEqual(['Раздел A', 'Подраздел', 'Раздел B', 'Запись B']);
});

test('reload restores the open branch and its scroll position', async ({ page }) => {
  await openStoredOutline(page, 'minimal-reload-position', {
    lines: ['Длинная ветка [+]', ...Array.from({ length: 150 }, (_, index) => `  Пункт ${index + 1}`)],
  });

  await page.getByRole('button', { name: 'Открыть пункт' }).click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Длинная ветка');
  const scroller = page.locator('.scroller');
  await expect(scroller).toBeVisible();
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(1200);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // Set up the saved position without depending on headless wheel delivery.
  // The assertions below still require the app to persist and restore it.
  await scroller.evaluate(el => { el.scrollTop = 1200; });
  const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
  await expect.poll(scrollTop).toBeGreaterThan(1000);
  const offset = await scrollTop();

  await page.reload();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Длинная ветка');
  await expect.poll(async () => Math.abs(await scrollTop() - offset)).toBeLessThanOrEqual(2);
});

test('local tabs restore the branch, filter and scroll through clicks and shortcuts', async ({ page }) => {
  await openStoredOutline(page, 'minimal-tab-context', {
    lines: [
      'Alpha [+]',
      ...Array.from({ length: 160 }, (_, i) => `  Alpha ${i + 1} ${i % 2 ? '#notes' : '#work'}`),
      'Beta [+]',
      ...Array.from({ length: 80 }, (_, i) => `  Beta ${i + 1} @team`),
    ],
  });

  const tabs = page.getByRole('tab');
  const scroller = page.locator('.scroller');
  const filter = page.locator('.minimal-filter-text');
  const title = page.locator('.minimal-branch-title');
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const setScroll = async (position: number) => {
    await scroller.evaluate((el, top) => { el.scrollTop = top; }, position);
    await expect.poll(scrollTop).toBe(position);
  };
  const open = async (branch: string, query: string) => {
    await page.locator('.row').filter({ hasText: new RegExp(`^${branch}$`) })
      .getByRole('button', { name: 'Открыть пункт' }).click();
    await page.getByText(query, { exact: true }).first().click();
    await expect(filter).toHaveText(query);
    return new URL(page.url()).hash;
  };
  const checkActive = async (index: number, branch: string, query: string, position: number, hash: string) => {
    const tab = tabs.nth(index);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    if (hash) await expect(title).toHaveText(branch);
    else await expect(title).toHaveCount(0);
    if (query) {
      await expect(filter).toHaveText(query);
      await expect(scroller.locator('.row .text').first()).toContainText(query);
    } else await expect(filter).toHaveCount(0);
    await expect(tab).toHaveAttribute('title', query ? `${branch} · ${query}` : branch);
    expect(new URL(page.url()).hash).toBe(hash);
    await expect.poll(scrollTop).toBe(position);
  };

  const alpha = await open('Alpha', '#work');
  await setScroll(380);
  await page.keyboard.press('Alt+KeyT');
  await checkActive(1, 'Главная', '', 0, '');

  const beta = await open('Beta', '@team');
  await setScroll(710);
  // Option can change the character on macOS, while the physical key stays Digit1.
  await page.locator('body').dispatchEvent('keydown', { altKey: true, key: '¡', code: 'Digit1', bubbles: true });
  await checkActive(0, 'Alpha', '#work', 380, alpha);
  await expect(tabs.nth(1)).toHaveAttribute('title', 'Beta · @team');

  await page.keyboard.press('Control+Digit2');
  await checkActive(1, 'Beta', '@team', 710, beta);
  await tabs.nth(0).click();
  await checkActive(0, 'Alpha', '#work', 380, alpha);
  // Both keydowns happen before the browser can restore Beta's scroll position.
  await page.locator('body').evaluate((body) => {
    for (const code of ['Digit2', 'Digit1']) {
      body.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code, bubbles: true }));
    }
  });
  await checkActive(0, 'Alpha', '#work', 380, alpha);
  await page.keyboard.press('Meta+Digit9');
  await checkActive(1, 'Beta', '@team', 710, beta);
  await page.getByRole('button', { name: 'Закрыть вкладку «Beta»' }).click();
  await checkActive(0, 'Alpha', '#work', 380, alpha);

  await page.keyboard.press('Control+KeyT');
  await checkActive(1, 'Главная', '', 0, '');
  await open('Alpha', '#notes');
  await setScroll(540);
  await tabs.nth(0).click();
  await checkActive(0, 'Alpha', '#work', 380, alpha);
  await page.keyboard.press('Alt+Digit9');
  await checkActive(1, 'Alpha', '#notes', 540, alpha);
  await page.keyboard.press('Meta+KeyW');
  await checkActive(0, 'Alpha', '#work', 380, alpha);

  await page.keyboard.press('Meta+KeyT');
  await checkActive(1, 'Главная', '', 0, '');
  await tabs.nth(1).click({ button: 'middle' });
  await checkActive(0, 'Alpha', '#work', 380, alpha);

  await page.getByRole('button', { name: 'Новая вкладка' }).click();
  await checkActive(1, 'Главная', '', 0, '');
  await page.keyboard.press('Alt+KeyW');
  await checkActive(0, 'Alpha', '#work', 380, alpha);

  await page.goBack();
  await checkActive(0, 'Главная', '', 0, '');
  await page.goForward();
  await checkActive(0, 'Alpha', '', 0, alpha);
});

test('tab drag reorders without activating, keeps contexts, and survives reload', async ({ page }) => {
  await openStoredOutline(page, 'minimal-tab-reorder', {
    lines: [
      'Alpha [+]', ...Array.from({ length: 60 }, (_, i) => `  Alpha ${i} #work`),
      'Beta [+]', '  Beta row @team',
    ],
  });
  const tabs = page.getByRole('tab');
  const strip = page.getByRole('tablist');
  const title = page.locator('.minimal-branch-title');
  const filter = page.locator('.minimal-filter-text');
  const scroller = page.locator('.scroller');
  const open = async (branch: string, query: string) => {
    await page.locator('.row').filter({ hasText: new RegExp(`^${branch}$`) })
      .getByRole('button', { name: 'Открыть пункт' }).click();
    await page.getByText(query, { exact: true }).first().click();
    await expect(filter).toHaveText(query);
  };
  await open('Alpha', '#work');
  await scroller.evaluate((el) => { el.scrollTop = 320; });
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(320);
  await page.getByRole('button', { name: 'Новая вкладка' }).click();
  await open('Beta', '@team');
  await page.keyboard.press('Control+KeyT');
  await page.getByRole('tab', { name: 'Beta' }).click();
  await expect(title).toHaveText('Beta');

  const alpha = (await tabs.nth(0).boundingBox())!;
  const home = (await tabs.nth(2).boundingBox())!;
  const start = { x: alpha.x + alpha.width / 2, y: alpha.y + alpha.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 3, start.y);
  await expect(strip).not.toHaveClass(/reordering/);
  await page.mouse.move(home.x + home.width, start.y + 35, { steps: 8 });
  await expect(strip).toHaveClass(/reordering/);
  await expect(strip.locator('.dragged-tab [role="tab"]')).toContainText('Alpha');
  await expect.poll(async () => (await tabs.nth(2).boundingBox())!.x).toBeLessThan(home.x - 50);
  expect((await tabs.nth(0).boundingBox())!.y).toBe(alpha.y);
  await expect(title).toHaveText('Beta');
  await page.mouse.up();

  await expect(tabs).toHaveText(['Beta@team', 'Главная', 'Alpha#work']);
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Shift+PageDown');
  await expect(tabs).toHaveText(['Главная', 'Beta@team', 'Alpha#work']);
  await page.keyboard.press('Meta+Shift+PageDown');
  await expect(tabs).toHaveText(['Главная', 'Alpha#work', 'Beta@team']);
  await page.keyboard.press('Alt+Shift+PageUp');
  await expect(tabs).toHaveText(['Главная', 'Beta@team', 'Alpha#work']);
  await page.keyboard.press('Alt+Shift+PageUp');
  await expect(tabs).toHaveText(['Beta@team', 'Главная', 'Alpha#work']);
  await page.keyboard.press('Meta+Shift+PageUp');
  await expect(tabs).toHaveText(['Beta@team', 'Главная', 'Alpha#work']);
  await expect(filter).toHaveText('@team');

  await page.reload();
  await expect(tabs).toHaveText(['Beta@team', 'Главная', 'Alpha#work']);
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Digit3');
  await expect(title).toHaveText('Alpha');
  await expect(filter).toHaveText('#work');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(320);
  await page.keyboard.press('Alt+Digit1');
  await expect(title).toHaveText('Beta');
  await expect(filter).toHaveText('@team');
});

test('tab drag cancels on Escape, pointercancel and capture loss without activating', async ({ page }) => {
  await page.goto('/?demo');
  const items = page.locator('.minimal-tab-item');
  const strip = page.getByRole('tablist');
  const add = page.getByRole('button', { name: 'Новая вкладка' });
  const ids = () => items.evaluateAll((els) => els.map((el) => el.getAttribute('data-tab-id')));
  const id = (await ids())[0];
  const first = page.getByRole('tab').first();
  const box = async () => (await first.boundingBox())!;
  const drag = async () => {
    const { x, y, width, height } = await box();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width * 2, y + height / 2, { steps: 4 });
  };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await drag();
  await expect(strip).not.toHaveClass(/reordering/);
  await page.mouse.up();
  expect(await ids()).toEqual([id]);

  await add.click();
  const order = await ids();
  for (const reason of ['Escape', 'pointercancel', 'lostpointercapture']) {
    await first.evaluate((el) => {
      el.addEventListener('pointerdown', (event) => {
        el.setAttribute('data-test-pointer', String((event as PointerEvent).pointerId));
      }, { once: true });
    });
    await drag();
    await expect(strip).toHaveClass(/reordering/);
    const pointerId = Number(await first.getAttribute('data-test-pointer'));
    if (reason === 'Escape') await page.keyboard.press('Escape');
    else if (reason === 'pointercancel') {
      await first.dispatchEvent('pointercancel', { pointerId, bubbles: true });
    } else {
      await first.evaluate((el, id) => el.releasePointerCapture(id), pointerId);
      await page.mouse.move((await box()).x + 50, (await box()).y + 10);
    }
    await expect(strip).not.toHaveClass(/reordering/);
    await page.mouse.up();
    expect(await ids()).toEqual(order);
    await expect(page.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
  }
  await first.click();
  await expect(first).toHaveAttribute('aria-selected', 'true');
});

test('touch tab drag waits for a hold and autoscrolls an overflowing strip', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?demo');
    const add = page.getByRole('button', { name: 'Новая вкладка' });
    const strip = page.getByRole('tablist');
    const tabs = page.getByRole('tab');
    const ids = () => strip.locator('.minimal-tab-item').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab-id')));
    const scroll = () => strip.evaluate((el) => el.scrollLeft);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', point?: { x: number; y: number }) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
    for (let i = 0; i < 9; i++) await add.tap();
    const order = await ids();
    const goLeft = () => strip.evaluate((el) => { el.scrollLeft = 0; });
    await goLeft();
    const area = (await strip.boundingBox())!;
    const y = area.y + area.height / 2;

    const firstTitle = (await tabs.first().locator('.minimal-tab-title').boundingBox())!;
    await touch('touchStart', { x: firstTitle.x + firstTitle.width / 2, y });
    await expect(strip).toHaveClass(/reordering/);
    await touch('touchMove', { x: area.x + area.width - 3, y });
    await expect(strip).toHaveClass(/reordering/);
    await expect.poll(scroll).toBeGreaterThan(150);
    await touch('touchEnd');
    const result = await ids();
    expect(result.indexOf(order[0])).toBeGreaterThan(3);
    expect(result.filter((id) => id !== order[0])).toEqual(order.slice(1));
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');

    await goLeft();
    await touch('touchStart', { x: area.x + 175, y });
    await touch('touchMove', { x: area.x + 95, y });
    await touch('touchMove', { x: area.x + 25, y });
    await touch('touchEnd');
    await expect.poll(scroll).toBeGreaterThan(30);
    await expect(strip).not.toHaveClass(/reordering/);
    expect(await ids()).toEqual(result);
  } finally {
    await context.close();
  }
});

test('Backspace and Delete remove selected subtrees as one undo step', async ({ page }) => {
  const original = ['Before', 'Parent', 'Child', 'Grandchild', 'Sibling', 'After'];
  await openStoredOutline(page, 'minimal-delete-selection', {
    lines: ['Before', 'Parent', '  Child', '    Grandchild', '  Sibling', 'After'],
  });
  const rows = page.locator('.row');
  const text = rows.locator('.text');
  for (const key of ['Backspace', 'Delete']) {
    await text.nth(1).click();
    await text.nth(2).click({ modifiers: ['Shift'] });
    await expect(page.locator('.row.selected .text')).toHaveText(['Parent', 'Child', 'Grandchild', 'Sibling']);
    await page.keyboard.press(key);
    await expect(text).toHaveText(['Before', 'After']);
    for (const row of await rows.all()) await expect(row).toHaveAttribute('data-depth', '0');
    await expect(page.locator('.row.selected')).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(text).toHaveText(original);
    await expect(rows.nth(3)).toHaveAttribute('data-depth', '2');
    await expect(rows.nth(4)).toHaveAttribute('data-depth', '1');
  }
});

test('vertical arrows end a whole-bullet selection at its moving end', async ({ page }) => {
  await openStoredOutline(page, 'minimal-end-selection', { lines: ['Above', 'Anchor', 'Below'] });
  const text = page.locator('.row .text');
  for (const [key, head] of [['ArrowUp', 0], ['ArrowDown', 2]] as const) {
    await text.nth(1).click();
    await text.nth(head).click({ modifiers: ['Shift'] });
    await expect(page.locator('.row.selected')).toHaveCount(2);
    await page.keyboard.press(key);
    await expect(page.locator('.row.selected')).toHaveCount(0);
    await expect(text.nth(head)).toBeFocused();
    await expect(text).toHaveText(['Above', 'Anchor', 'Below']);
  }
});

test('deleting selected copies keeps the surviving mirror and folded descendants', async ({ page }) => {
  await openStoredOutline(page, 'minimal-delete-mirrors', {
    lines: ['Shared [+]', '  Keep first', '  Keep second', 'Selected copy [+]', 'Surviving copy [+]'],
    task: 'Shared',
    mirrors: [
      { copy: 'Selected copy', original: 'Shared' },
      { copy: 'Surviving copy', original: 'Shared' },
    ],
  });
  const rows = page.locator('.row');
  const text = rows.locator('.text');
  await expect(text).toHaveText(['Shared', 'Shared', 'Shared']);
  await text.nth(1).click();
  await text.nth(0).click({ modifiers: ['Shift'] });
  await page.keyboard.press('Delete');
  await expect(text).toHaveText(['Shared']);
  await expect(rows.last().getByRole('checkbox')).toBeVisible();
  await rows.first().getByRole('button', { name: 'Открыть пункт' }).click();
  await expect(text).toHaveText(['Keep first', 'Keep second']);
  await page.getByRole('button', { name: 'Главная' }).click();

  await page.keyboard.press('ControlOrMeta+z');
  await expect(text).toHaveText(['Shared', 'Shared', 'Shared']);
  await text.nth(1).click();
  await text.nth(1).click({ modifiers: ['Shift'] });
  await expect(page.locator('.row.selected')).toHaveCount(1);
  await page.keyboard.press('Backspace');
  await expect(text).toHaveText(['Shared', 'Shared']);
  await rows.first().getByRole('button', { name: 'Открыть пункт' }).click();
  await expect(text).toHaveText(['Keep first', 'Keep second']);
});

test('plain arrows enter the visible part of a scrolled outline and then navigate', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 390 });
  await openStoredOutline(page, 'minimal-arrow-entry', {
    lines: Array.from({ length: 160 }, (_, i) => `Bullet ${i + 1}`),
  });
  const scroller = page.locator('.scroller');
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  const editor = page.locator('.row .text[contenteditable]');
  const fullyVisible = () => scroller.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll('.row')].flatMap((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= box.top && rect.bottom <= box.bottom ? [row.textContent] : [];
    });
  });

  await page.locator('.row .text', { hasText: /^Bullet 2$/ }).click();
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  await expect(editor).toHaveText('Bullet 2');
  expect(await page.evaluate(() => getSelection()?.focusOffset)).toBe(4);
  await page.keyboard.press('Escape');

  await scroller.evaluate((el) => { el.scrollTop = 2300; });
  await expect.poll(async () => (await fullyVisible())[0]).toMatch(/^Bullet [5-9]\d$/);
  const expected = await fullyVisible();
  const before = await scrollTop();
  await page.keyboard.press('ArrowDown');
  await expect(editor).toHaveText(expected[0]!);
  expect(await scrollTop()).toBe(before);
  await page.keyboard.press('ArrowDown');
  await expect(editor).toHaveText(expected[1]!);
  await page.keyboard.press('Escape');

  await scroller.evaluate((el) => { el.scrollTop = 3500; });
  await expect.poll(async () => (await fullyVisible()).at(-1)).toMatch(/^Bullet 1\d\d$/);
  const last = (await fullyVisible()).at(-1)!;
  const farther = await scrollTop();
  await page.keyboard.press('ArrowUp');
  await expect(editor).toHaveText(last);
  expect(await scrollTop()).toBe(farther);
});

test('arrows enter a long bullet at a visible line without moving the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 390 });
  const lines = Array.from({ length: 100 }, (_, i) => `Line ${i + 1}`).join('\n');
  await openStoredOutline(page, 'minimal-arrow-entry-long', { lines: [lines] });
  const scroller = page.locator('.scroller');
  const editor = page.locator('.row .text[contenteditable]');
  for (const [arrow, top] of [['ArrowDown', 900], ['ArrowUp', 1600]] as const) {
    const before = await scroller.evaluate((el, at) => {
      el.scrollTop = at;
      return el.scrollTop;
    }, top);
    expect(before).toBe(top);
    await page.keyboard.press(arrow);
    await expect(editor).toBeFocused();
    expect(await scroller.evaluate((el) => {
      const caret = getSelection()!.getRangeAt(0).getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return caret.height > 0 && caret.top >= box.top && caret.bottom <= box.bottom;
    })).toBe(true);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(before);
    await page.keyboard.press('Escape');
  }
});


test('exported HTML is a standalone read-only branch with folding, local links and full printing', async ({ page, context }) => {
  await openStoredOutline(page, 'html-export', {
    lines: ['Ancestor', '  Project', '    Branch [+]', '      **Deep** ==g:Note==', '        Bottom', '    Destination #export @person [[Bottom]] [[Outside]]', '    Completed', 'Outside'],
    task:'Completed',
  });
  const row = (name: string) => page.locator('.row').filter({ has: page.locator('.text', { hasText:new RegExp(`^${name}$`) }) });
  await row('Project').getByRole('button', { name:'Открыть пункт', exact:true }).click();
  await row('Branch').locator('.toggle').click();
  await page.locator('.row .text', { hasText:'Deep' }).click();
  await page.locator('.row .text[contenteditable]').fill('**Deep** ==g:Note== [Website](https://example.com)');
  await page.keyboard.press('Escape');
  await row('Branch').locator('.toggle').click();
  await row('Completed').locator('.check').click();
  await page.getByRole('button', { name:'Меню документа', exact:true }).click();
  await page.getByRole('menuitemcheckbox', { name:/Скрыть выполненные/ }).click();
  await page.locator('.row .tag', { hasText:'#export' }).click();
  await expect(page.locator('.row .text')).toHaveCount(1);
  await page.getByRole('button', { name:'Меню документа', exact:true }).click();
  const downloadWait = page.waitForEvent('download');
  await page.getByRole('menuitem', { name:'Экспорт ветки в HTML', exact:true }).click();
  const download = await downloadWait;
  expect(download.suggestedFilename()).toBe('Project.html');
  const path = (await download.path())!;
  const html = await readFile(path, 'utf8');
  expect(html).not.toContain('Ancestor');
  expect(html).toContain('Completed');
  expect(html).toContain('Bottom');
  const exported = await context.newPage();
  const errors: string[] = [];
  const remote: string[] = [];
  exported.on('pageerror', e => errors.push(e.message));
  exported.on('request', r => { if (/^https?:/.test(r.url())) remote.push(r.url()); });
  await context.setOffline(true);
  try {
    // Managed Chromium blocks file:// navigation; render the exact downloaded bytes offline.
    await exported.setContent(html);
    await expect(exported.locator('h1')).toHaveText('Project');
    await expect(exported.locator('[contenteditable], [role="menu"], button')).toHaveCount(0);
    const branch = exported.locator('details').filter({ has:exported.locator('summary', { hasText:/^Branch$/ }) }).first();
    await expect(branch).not.toHaveAttribute('open', '');
    await expect(exported.locator('.leaf .label').filter({ hasText:/^Bottom$/ })).toBeHidden();
    const completed = exported.locator('.leaf').filter({ hasText:'Completed' }).locator('input');
    await expect(completed).toBeDisabled();
    await expect(completed).toBeChecked();
    await exported.locator('h1').click();
    await exported.keyboard.type('Changed');
    await expect(exported.locator('h1')).toHaveText('Project');
    // The local link must open all collapsed ancestors before scrolling to its target.
    await exported.getByRole('link', { name:'Bottom', exact:true }).click();
    await expect(branch).toHaveAttribute('open', '');
    await expect(exported.locator('strong')).toHaveText('Deep');
    await expect(exported.locator('mark.g')).toHaveText('Note');
    await expect(exported.getByRole('link', { name:'Website' })).toHaveAttribute('href','https://example.com');
    await expect(exported.getByRole('link', { name:'Outside' })).toHaveCount(0);
    await branch.locator(':scope > summary').click();
    for (const colorScheme of ['light','dark'] as const) {
      await exported.emulateMedia({ colorScheme });
      const light = colorScheme === 'light';
      await expect(exported.locator('body')).toHaveCSS('background-color', light ? 'rgb(242, 239, 232)' : 'rgb(31, 30, 28)');
      await expect(exported.locator('mark.g')).toHaveCSS('background-color', light ? 'rgba(150, 196, 110, 0.32)' : 'rgba(140, 186, 104, 0.2)');
      await expect(exported.locator('.tag-at')).toHaveCSS('color', light ? 'rgb(138, 82, 38)' : 'rgb(214, 170, 128)');
      await exported.screenshot({ path:`test-results/export-${colorScheme}.png`, fullPage:true });
    }
    await exported.setViewportSize({ width:390, height:844 });
    expect(await exported.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await exported.screenshot({ path:'test-results/export-mobile.png', fullPage:true });
    await exported.emulateMedia({ media:'print', colorScheme:'dark' });
    await expect(exported.locator('body')).toHaveCSS('background-color', 'rgb(242, 239, 232)');
    await expect(exported.locator('mark.g')).toHaveCSS('background-color', 'rgba(150, 196, 110, 0.32)');
    await expect(exported.locator('details:not([open])')).toHaveCount(0);
    const pdf = await exported.pdf({ path:'test-results/export.pdf', format:'A4' });
    expect(pdf.subarray(0,4).toString()).toBe('%PDF');
    await exported.emulateMedia({ media:'screen' });
    await exported.evaluate(() => dispatchEvent(new Event('afterprint')));
    await expect(branch).not.toHaveAttribute('open','');
    expect(remote).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await context.setOffline(false); await exported.close(); }
});

test('editor text size stepper adjusts paper font size in 5% steps, persists per device, and resets on tap', async ({ page }) => {
  await page.goto('/?db=minimal-text-size&empty');

  const rowText = page.locator('.row .text').first();
  await rowText.click();
  await page.locator('.row .text[contenteditable]').fill('Проверка размера текста');
  await page.keyboard.press('Escape');

  const initialTextSize = await rowText.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const initialCrumbsSize = await page.locator('.crumbs').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

  await page.getByRole('button', { name: 'Меню документа' }).click();
  const menu = page.getByRole('menu');
  const resetBtn = menu.locator('[data-action="minimal.text-reset"]');
  const plusBtn = menu.locator('[data-action="minimal.text-larger"]');
  await expect(resetBtn).toHaveText('100%');

  await plusBtn.click();
  await plusBtn.click();
  await expect(menu).toBeVisible();
  await expect(resetBtn).toHaveText('110%');

  const scaledTextSize = await rowText.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const scaledCrumbsSize = await page.locator('.crumbs').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(scaledTextSize).toBeCloseTo(initialTextSize * 1.1, 1);
  expect(scaledCrumbsSize).toBe(initialCrumbsSize);

  await page.reload();
  const persistedTextSize = await page.locator('.row .text').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(persistedTextSize).toBeCloseTo(initialTextSize * 1.1, 1);

  await page.getByRole('button', { name: 'Меню документа' }).click();
  await expect(page.locator('[data-action="minimal.text-reset"]')).toHaveText('110%');
  await page.locator('[data-action="minimal.text-reset"]').click();
  await expect(page.locator('[data-action="minimal.text-reset"]')).toHaveText('100%');

  const resetTextSize = await page.locator('.row .text').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(resetTextSize).toBeCloseTo(initialTextSize, 1);
  expect(await page.evaluate(() => localStorage.getItem('listik-text-scale'))).toBeNull();
});

test('typing long text and adding bullets keeps the active line within the top two-thirds of the scroller', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await page.goto('/?db=minimal-typewriter-scroll&empty');

  const scroller = page.locator('.scroller');
  const firstRow = page.locator('.row .text').first();
  await firstRow.click();

  const caretOffsetFromBottom = () => scroller.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const sel = getSelection();
    const rect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    const active = (rect && rect.height > 0) ? rect : (document.activeElement as HTMLElement).getBoundingClientRect();
    return { height: box.height, marginBelow: box.bottom - active.bottom, scrollTop: el.scrollTop };
  });

  // 1. Adding many bullets with Enter scrolls so the active line keeps >= ~1/3 below it.
  for (let i = 1; i <= 18; i++) {
    await page.keyboard.type(`Строка ${i}`);
    await page.keyboard.press('Enter');
  }
  await page.keyboard.type('Последняя строка');

  await expect.poll(async () => {
    const m = await caretOffsetFromBottom();
    return m.scrollTop > 0 && m.marginBelow >= m.height / 3 - 4;
  }).toBe(true);

  // 2. Writing a tall multiline bullet with Shift+Enter also keeps the caret above the bottom third.
  for (let i = 1; i <= 12; i++) {
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type(`Абзац ${i}`);
  }

  await expect.poll(async () => {
    const m = await caretOffsetFromBottom();
    return m.marginBelow >= m.height / 3 - 4;
  }).toBe(true);
});

test.describe('mobile branch navigation', () => {
  test.use({ hasTouch: true, viewport: { width: 384, height: 800 } });
  test('the attached day tab reveals the full title and actions on demand', async ({ page }) => {
    const day = '@d13 @m12 @y26 @воскресенье Дома';
    await openStoredOutline(page, 'mobile-day-title', {
      lines: ['Calendar', '  @y26', '    @m12', '      @w50', '        ' + day, '          #daynote'],
    });
    for (const name of ['Calendar', '@y26', '@m12', '@w50', day]) {
      await page.locator('.row').filter({ hasText: name }).locator('.bullet').first().tap();
    }
    const tab = page.getByRole('tab', { selected: true });
    const title = page.locator('h1.minimal-branch-title');
    await expect(tab).toHaveText('13.12.2026 · Дома');
    await expect(page.locator('.crumbs')).not.toContainText('Дома');
    await expect(title).toBeHidden();
    const active = page.locator('.minimal-tab-item.active');
    const box = (await active.boundingBox())!;
    const label = (await tab.locator('.minimal-tab-title').boundingBox())!;
    const content = (await page.locator('.scroller').boundingBox())!;
    expect(box.y + box.height).toBeCloseTo(content.y, 0);
    expect(label.x - box.x).toBeGreaterThanOrEqual(12);
    expect(label.y - box.y).toBeGreaterThanOrEqual(6);
    await tab.tap();
    await expect(title).toHaveText(day);
    await expect(title.locator('[data-tag]')).toHaveCount(4);
    await expect(page.locator('.minimal-branch-star')).toBeVisible();
    const titleBox = (await title.boundingBox())!;
    await title.tap({ position: { x: titleBox.width - 6, y: titleBox.height - 10 } });
    const editor = page.getByRole('textbox', { name: 'Заголовок ветки' });
    await editor.fill(day.replace('Дома', 'Офис'));
    await editor.press('Enter');
    await expect(tab).toHaveText('13.12.2026 · Офис');
    await tab.tap();
    await expect(title).toBeHidden();
    await page.locator('.crumbs .crumb').last().tap();
    await expect(tab).toHaveText('@w50');
    await expect(title).toBeHidden();
  });
});

test('omnibox and quick capture align at the same top position and style on desktop and mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?db=minimal-align-omni-capture&empty');
  await expect(page.locator('.row').first()).toBeVisible();

  await page.keyboard.press('Control+k');
  const omni = page.locator('.omnibox');
  await expect(omni).toBeVisible();
  const omniBox = (await omni.boundingBox())!;
  const omniBorder = await omni.evaluate((el) => getComputedStyle(el).borderTopColor);
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+Shift+Space');
  const capture = page.locator('.capture');
  await expect(capture).toBeVisible();
  await expect.poll(async () => Math.abs(((await capture.boundingBox())?.y ?? -999) - omniBox.y)).toBeLessThanOrEqual(1);
  const captureBox = (await capture.boundingBox())!;
  const captureStyle = await capture.evaluate((el) => ({
    border: getComputedStyle(el).borderTopColor,
    bg: getComputedStyle(el).backgroundColor,
    radius: getComputedStyle(el).borderRadius,
  }));
  expect(Math.abs(captureBox.x - omniBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(captureBox.width - omniBox.width)).toBeLessThanOrEqual(1);
  expect(captureStyle.border).toBe(omniBorder);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Control+k');
  const mOmniBox = (await omni.boundingBox())!;
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+Shift+Space');
  await expect.poll(async () => Math.abs(((await capture.boundingBox())?.y ?? -999) - mOmniBox.y)).toBeLessThanOrEqual(1);
  const mCaptureBox = (await capture.boundingBox())!;
  expect(Math.abs(mCaptureBox.x - mOmniBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(mCaptureBox.width - mOmniBox.width)).toBeLessThanOrEqual(1);
});

test('auto-replace converts OPERPOS tickets across row, branch title, Inbox, and settings dialog', async ({ page }) => {
  await page.goto('/?db=minimal-autoreplace&empty');
  const row = page.locator('.row').first();
  const editor = row.locator('.text[contenteditable]');

  // Row: strict OPERPOS-5418 converts on space; lowercase stays plain; Ctrl+Z undoes the replace.
  await row.locator('.text').click();
  await page.keyboard.type('OPERPOS-5418 ');
  await expect.poll(() => editor.textContent()).toBe('[OPERPOS-5418](https://jira.corp.tander.ru/browse/OPERPOS-5418) ');
  await page.keyboard.press('Control+z');
  await expect.poll(() => editor.textContent()).toBe('OPERPOS-5418 ');
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => editor.textContent()).toBe('[OPERPOS-5418](https://jira.corp.tander.ru/browse/OPERPOS-5418) ');
  await page.keyboard.press('End');
  await page.keyboard.type('operpos-99 ');
  await expect.poll(() => editor.textContent()).toBe('[OPERPOS-5418](https://jira.corp.tander.ru/browse/OPERPOS-5418) operpos-99 ');
  await page.keyboard.press('Escape');
  const link = row.locator('a');
  await expect(link).toHaveText('OPERPOS-5418');
  await expect(link).toHaveAttribute('href', 'https://jira.corp.tander.ru/browse/OPERPOS-5418');

  // Branch title: converts on space (click past the link text so editing opens).
  await row.locator('.bullet').click();
  const branchTitle = page.locator('.minimal-branch-title');
  const titleBox = (await branchTitle.boundingBox())!;
  await branchTitle.click({ position: { x: titleBox.width - 8, y: titleBox.height / 2 } });
  const titleEdit = page.locator('.minimal-branch-title-edit');
  await titleEdit.fill('');
  await page.keyboard.type('OPERPOS-77 ');
  await expect.poll(() => titleEdit.textContent()).toBe('[OPERPOS-77](https://jira.corp.tander.ru/browse/OPERPOS-77) ');
  await page.keyboard.press('Escape');
  await expect(page.locator('.minimal-branch-title a')).toHaveAttribute('href', 'https://jira.corp.tander.ru/browse/OPERPOS-77');

  // QuickCapture (Inbox): converts on save/separator.
  await page.keyboard.press('Control+Shift+Space');
  const captureInput = page.getByRole('dialog', { name: 'Запись в Inbox' }).locator('input');
  await page.keyboard.type('См. OPERPOS-123');
  await captureInput.press('Enter');

  // Menu -> Auto-replace dialog: default OPERPOS rule is present; add a custom rule and verify it works.
  await page.getByRole('button', { name: 'Меню документа' }).click();
  await page.getByRole('menuitem', { name: 'Автозамены…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Автозамены' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Регулярное выражение 1')).toHaveValue('OPERPOS-(\\d{1,99})');
  await dialog.getByRole('button', { name: '+ Добавить правило' }).click();
  await dialog.getByLabel('Регулярное выражение 2').fill('TASK-(\\d+)');
  await dialog.getByLabel('Замена 2').fill('[TASK-$1](https://example.com/$1)');
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await expect(dialog).toBeHidden();

  // Check Inbox saved converted OPERPOS link and test the new custom rule in a row.
  await page.getByRole('button', { name: 'Главная' }).click();
  await page.locator('.row', { hasText: 'Inbox' }).first().locator('.bullet').click();
  await expect(page.locator('.row a').first()).toHaveAttribute('href', 'https://jira.corp.tander.ru/browse/OPERPOS-123');
  await page.locator('.row').first().locator('.text').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' TASK-42 ');
  await expect.poll(() => page.locator('.row .text[contenteditable]').textContent()).toContain('[TASK-42](https://example.com/42) ');
});
