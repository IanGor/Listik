import { expect, test, type Locator } from '@playwright/test';

test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

async function pasteText(editor: Locator, text: string) {
  await editor.evaluate((element, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
}

test('keyboard editing splits, nests and joins outline rows', async ({ page }) => {
  await page.goto('/?db=minimal-structure&empty');
  const rows = page.locator('.row');
  const text = rows.locator('.text');
  const editor = rows.locator('.text[contenteditable]');
  await text.first().tap();
  await editor.fill('alphabeta');
  await editor.press('Home');
  for (let i = 0; i < 'alpha'.length; i++) await editor.press('ArrowRight');
  await editor.press('Enter');
  await expect(text).toHaveText(['alpha', 'beta']);

  await editor.press('Tab');
  await expect(rows.nth(1)).toHaveAttribute('data-depth', '1');
  await editor.press('Shift+Tab');
  await expect(rows.nth(1)).toHaveAttribute('data-depth', '0');
  await editor.press('ArrowUp');
  await expect(text.first()).toBeFocused();
  await editor.press('ArrowDown');
  await expect(text.nth(1)).toBeFocused();
  await editor.press('Home');
  await editor.press('Backspace');
  await expect(text).toHaveText(['alphabeta']);

  await editor.press('Enter');
  await expect(text).toHaveText(['alpha', 'beta']);
  await editor.press('ArrowUp');
  await editor.press('End');
  await editor.press('Delete');
  await expect(text).toHaveText(['alphabeta']);
  await editor.press('Escape');
  await expect(editor).toHaveCount(0);
});

test('Shift+Enter replaces a selection with a line break inside the same row', async ({ page }) => {
  await page.goto('/?db=minimal-line-break&empty');
  const rows = page.locator('.row');
  const text = rows.locator('.text');
  const editor = rows.locator('.text[contenteditable]');
  await text.tap();
  await editor.fill('alphaXbeta');
  await editor.press('Home');
  for (let i = 0; i < 'alpha'.length; i++) await editor.press('ArrowRight');
  await editor.press('Shift+ArrowRight');
  await editor.press('Shift+Enter');
  await expect(rows).toHaveCount(1);
  await expect.poll(() => editor.textContent()).toBe('alpha\nbeta');

  await page.keyboard.type('new ');
  await expect.poll(() => editor.textContent()).toBe('alpha\nnew beta');
  await editor.press('Escape');
  await expect.poll(() => text.innerText()).toBe('alpha\nnew beta');
  await page.reload();
  await expect(rows).toHaveCount(1);
  await expect.poll(() => text.innerText()).toBe('alpha\nnew beta');
});

test('Shift+Enter opens an empty last line and Enter still splits the row', async ({ page }) => {
  await page.goto('/?db=minimal-last-line&empty');
  const rows = page.locator('.row');
  const text = rows.locator('.text');
  const editor = rows.locator('.text[contenteditable]');
  await text.tap();
  await editor.fill('previous');
  await editor.press('End');
  await editor.press('Enter');
  await editor.fill('alpha');
  await editor.press('End');
  const singleLineHeight = await editor.evaluate((el) => el.getBoundingClientRect().height);
  await editor.press('Shift+Enter');
  await expect(rows).toHaveCount(2);
  await expect.poll(() => editor.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(singleLineHeight);

  await editor.press('ArrowUp');
  await expect(text.nth(1)).toBeFocused();
  await editor.press('ArrowDown');
  await page.keyboard.type('beta');
  await expect.poll(() => editor.textContent()).toBe('alpha\nbeta');
  await editor.press('End');
  await editor.press('Shift+Enter');
  await editor.press('Backspace');
  await expect.poll(() => editor.textContent()).toBe('alpha\nbeta');
  await editor.press('Enter');
  await page.keyboard.type('gamma');
  await expect(rows).toHaveCount(3);
  await expect.poll(() => text.nth(1).textContent()).toBe('alpha\nbeta');
  await editor.press('Shift+Enter');
  await editor.press('Escape');
  await expect.poll(() => text.last().innerText()).toBe('gamma\n');
  await expect.poll(() => text.last().evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(singleLineHeight);
});

test.describe('hardware keyboard', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: false, isMobile: false });

  test('history shortcuts undo and redo typing, line breaks and row splits', async ({ page }) => {
    await page.goto('/?db=minimal-history&empty');
    const rows = page.locator('.row');
    const text = rows.locator('.text');
    const editor = rows.locator('.text[contenteditable]');
    await text.click();
    await page.keyboard.type('alpha');
    await page.keyboard.press('Control+z');
    await expect(editor).toBeEmpty();
    await page.keyboard.press('Meta+Shift+z');
    await expect(editor).toHaveText('alpha');

    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => editor.textContent()).toBe('alpha\n');
    await page.keyboard.press('Meta+z');
    await expect.poll(() => editor.textContent()).toBe('alpha');
    await page.keyboard.press('Control+y');
    await expect.poll(() => editor.textContent()).toBe('alpha\n');

    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(text).toHaveText(['a', 'lpha']);
    await expect(text.last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(rows).toHaveCount(1);
    await expect(editor).toBeFocused();
    await expect.poll(() => editor.textContent()).toBe('alpha\n');
    expect(await page.evaluate(() => getSelection()?.focusOffset)).toBe(1);
    await page.keyboard.press('Control+Shift+z');
    await expect(text).toHaveText(['a', 'lpha']);
    await expect(text.last()).toBeFocused();
    await expect(page.getByRole('toolbar', { name: 'Правка пункта' })).toBeHidden();
  });

  test('Ctrl/Cmd+B and Ctrl/Cmd+I toggle bold and italic with undo support', async ({ page }) => {
    await page.goto('/?db=minimal-format-keys&empty');
    const row = page.locator('.row').first();
    const text = row.locator('.text');
    const editor = row.locator('.text[contenteditable]');
    await text.click();
    await editor.fill('слово');
    await editor.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, 5);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });

    await page.keyboard.press('Control+b');
    await expect.poll(() => editor.textContent()).toBe('**слово**');
    await page.keyboard.press('Meta+i');
    await expect.poll(() => editor.textContent()).toBe('***слово***');
    await page.keyboard.press('Control+b');
    await expect.poll(() => editor.textContent()).toBe('*слово*');
    await page.keyboard.press('Control+i');
    await expect.poll(() => editor.textContent()).toBe('слово');

    await page.keyboard.press('Control+z');
    await expect.poll(() => editor.textContent()).toBe('*слово*');
    await page.keyboard.press('Escape');
    await expect(row.locator('.md-italic')).toHaveText('слово');

    // Collapsed caret inserts empty markers and keeps the caret between them.
    await text.click();
    await editor.fill('ab');
    await editor.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 1);
      range.collapse(true);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.keyboard.press('Control+b');
    await page.keyboard.type('X');
    await expect.poll(() => editor.textContent()).toBe('a**X**b');
  });

  test('typing # or @ suggests matching existing tags while ignoring commands and links', async ({ page }) => {
    await page.goto('/?db=minimal-tag-suggest&empty');
    const rows = page.locator('.row');
    const editor = page.locator('.row .text[contenteditable]');
    const suggest = page.getByRole('listbox', { name: 'Теги' });

    await rows.first().locator('.text').click();
    await editor.fill('Первый #работа #релиз @дом');
    await editor.press('End');
    await editor.press('Enter');

    await page.keyboard.type('Второй #р');
    await expect(suggest).toBeVisible();
    await expect(suggest.getByRole('option')).toHaveCount(2);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => editor.textContent()).toBe('Второй #релиз ');
    await expect(suggest).toBeHidden();

    // @ suggests only existing @-tags (not dates or #-tags) and Esc closes without leaving edit mode.
    await page.keyboard.type('@');
    await expect(suggest).toBeVisible();
    await expect(suggest.getByRole('option')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(suggest).toBeHidden();
    await expect(editor).toBeFocused();

    // Legacy slash commands like /задача do not open suggestions in minimal mode.
    await page.keyboard.type(' /задача');
    await expect(page.locator('.suggest')).toHaveCount(0);
  });

  test('Ctrl/Cmd+L toggles checkboxes and Ctrl/Cmd+Enter marks done in place', async ({ page }) => {
    await page.goto('/?db=minimal-task-keys&empty');
    const rows = page.locator('.row');
    const editor = page.locator('.row .text[contenteditable]');
    await rows.first().locator('.text').click();
    await editor.fill('Первая');
    await editor.press('End');
    await editor.press('Enter');
    await editor.fill('Вторая');

    // Toggle checkbox and done on the first row via keyboard.
    await editor.press('ArrowUp');
    await page.keyboard.press('Control+l');
    const firstBox = rows.first().getByRole('checkbox');
    await expect(firstBox).toBeVisible();
    await expect(firstBox).not.toBeChecked();

    await page.keyboard.press('Control+Enter');
    await expect(firstBox).toBeChecked();
    await expect(rows.first()).toHaveClass(/\bdone\b/);
    // Completed task stays in place (does not sink below «Вторая»).
    await page.waitForTimeout(350);
    await expect(rows.locator('.text')).toHaveText(['Первая', 'Вторая']);

    // Ctrl+L removes the checkbox again.
    await page.keyboard.press('Control+l');
    await expect(rows.first().getByRole('checkbox')).toHaveCount(0);

    // Multi-row selection supports Ctrl+L and Ctrl+Enter.
    await editor.press('Control+a');
    await editor.press('Control+a');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Meta+l');
    await expect(page.getByRole('checkbox')).toHaveCount(2);
    await page.keyboard.press('Meta+Enter');
    await expect(rows.first().getByRole('checkbox')).toBeChecked();
    await expect(rows.nth(1).getByRole('checkbox')).toBeChecked();
  });

  test('== text == highlights with right-click color palette and Ctrl+Shift+H shortcut', async ({ page }) => {
    await page.goto('/?db=minimal-highlight-keys&empty');
    const row = page.locator('.row').first();
    const editor = row.locator('.text[contenteditable]');
    await row.locator('.text').click();
    await editor.fill('Важно: == ключевая мысль ==');
    await editor.press('Escape');

    const hl = row.locator('.md-hl');
    await expect(hl).toHaveText(' ключевая мысль ');
    await expect(hl).toHaveClass(/md-hl-y/);
    const yellowBg = await hl.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(yellowBg).not.toBe('rgba(0, 0, 0, 0)');

    // Right-click opens the color palette and recolors the highlight.
    await hl.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Цвет выделения' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitemradio', { name: 'Коралловый' }).click();
    await expect(menu).toHaveCount(0);
    await expect(hl).toHaveClass(/md-hl-r/);
    const coralBg = await hl.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(coralBg).not.toBe(yellowBg);

    // Removing highlight via right-click menu unwraps ==r:…==.
    await hl.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Убрать выделение' }).click();
    await expect(row.locator('.md-hl')).toHaveCount(0);
    await expect(row.locator('.text')).toHaveText('Важно:  ключевая мысль ');

    // Ctrl+Shift+H wraps and unwraps selected text.
    await row.locator('.text').click();
    await editor.fill('слово');
    await editor.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, 5);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.keyboard.press('Control+Shift+H');
    await expect.poll(() => editor.textContent()).toBe('==слово==');
    await page.keyboard.press('Control+Shift+H');
    await expect.poll(() => editor.textContent()).toBe('слово');
  });
});

test.describe('tablet software keyboard', () => {
  test.use({ viewport: { width: 834, height: 1194 }, hasTouch: true, isMobile: true });

  test('the history toolbar follows the keyboard and its taps keep focus', async ({ page }) => {
    await page.goto('/?db=minimal-history-toolbar&empty');
    const text = page.locator('.row .text');
    const editor = page.locator('.row .text[contenteditable]');
    const toolbar = page.getByRole('toolbar', { name: 'Правка пункта' });
    await text.tap();
    await page.keyboard.type('alpha');
    await page.keyboard.press('Shift+Enter');
    await expect(toolbar).toBeHidden();

    const layoutHeight = await page.evaluate(() => innerHeight);
    const setVisualViewport = (height: number, offsetTop: number) => page.evaluate(({ height, offsetTop }) => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: offsetTop },
      });
      viewport.dispatchEvent(new Event('resize'));
    }, { height, offsetTop });
    await setVisualViewport(780, 20);
    expect(await page.evaluate(() => innerHeight)).toBe(layoutHeight);
    await expect(toolbar).toBeVisible();
    const box = (await toolbar.boundingBox())!;
    expect(box.y + box.height).toBeCloseTo(800, 0);
    await expect.poll(() => toolbar.locator('.editbar-main').getByRole('button').evaluateAll(
      (buttons) => buttons.map((button) => button.getAttribute('aria-label')),
    )).toEqual([
      'Отменить', 'Повторить', 'Вынести', 'Вложить', 'Задача', 'Жирный', 'Курсив', 'Маркер',
      'Тег', 'Тег @', 'Время', 'Вверх', 'Вниз', 'Выделить', 'Копировать', 'Вырезать',
    ]);

    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await expect.poll(() => editor.textContent()).toBe('alpha');
    await expect(editor).toBeFocused();
    await toolbar.getByRole('button', { name: 'Повторить' }).tap();
    await expect.poll(() => editor.textContent()).toBe('alpha\n');
    await expect(editor).toBeFocused();

    // Structural buttons (indent / outdent / move up / move down) also keep focus.
    await editor.press('Enter');
    await page.keyboard.type('second');
    await toolbar.getByRole('button', { name: 'Вложить' }).tap();
    await expect(page.locator('.row').nth(1)).toHaveAttribute('data-depth', '1');
    await expect(editor).toBeFocused();
    await toolbar.getByRole('button', { name: 'Вынести' }).tap();
    await expect(page.locator('.row').nth(1)).toHaveAttribute('data-depth', '0');
    await toolbar.getByRole('button', { name: 'Вверх' }).tap();
    await expect(page.locator('.row .text').first()).toHaveText('second');
    await toolbar.getByRole('button', { name: 'Вниз' }).tap();
    await expect(page.locator('.row .text').nth(1)).toHaveText('second');
    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await toolbar.getByRole('button', { name: 'Отменить' }).tap();
    await expect.poll(() => editor.textContent()).toBe('alpha\n');

    await setVisualViewport(layoutHeight, 0);
    await expect(toolbar).toBeHidden();
    await expect(editor).toBeFocused();
    await page.keyboard.type('beta');
    await expect.poll(() => editor.textContent()).toBe('alpha\nbeta');
  });

  test('the touch toolbar tracks bold and italic for selected text and caret moves', async ({ page }) => {
    await page.goto('/?db=minimal-format-toolbar&empty');
    const row = page.locator('.row').first();
    const text = row.locator('.text');
    const editor = row.locator('.text[contenteditable]');
    const toolbar = page.getByRole('toolbar', { name: 'Правка пункта' });
    await text.tap();
    await editor.fill('заметка');

    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 780 },
        offsetTop: { configurable: true, value: 20 },
      });
      viewport.dispatchEvent(new Event('resize'));
    });
    await expect(toolbar).toBeVisible();
    const bold = toolbar.getByRole('button', { name: 'Жирный' });
    const italic = toolbar.getByRole('button', { name: 'Курсив' });
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
    await expect(italic).toHaveAttribute('aria-pressed', 'false');

    await editor.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, 7);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });

    await bold.tap();
    await expect.poll(() => editor.textContent()).toBe('**заметка**');
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await expect(italic).toHaveAttribute('aria-pressed', 'false');
    await expect(editor).toBeFocused();

    await italic.tap();
    await expect.poll(() => editor.textContent()).toBe('***заметка***');
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await expect(italic).toHaveAttribute('aria-pressed', 'true');
    await expect(editor).toBeFocused();

    await bold.tap();
    await expect(editor).toHaveText('*заметка*');
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
    await expect(italic).toHaveAttribute('aria-pressed', 'true');
    await expect(editor).toBeFocused();

    await editor.press('End');
    await expect(italic).toHaveAttribute('aria-pressed', 'false');
    await editor.press('ArrowLeft');
    await expect(italic).toHaveAttribute('aria-pressed', 'true');

    await editor.press('Escape');
    await expect(row.locator('.md-italic')).toHaveText('заметка');
  });

  test('the touch toolbar tracks empty format pairs and opens the marker palette for highlighted text', async ({ page }) => {
    await page.goto('/?db=minimal-marker-toolbar&empty');
    await page.locator('.row .text').tap();
    const editor = page.locator('.row .text[contenteditable]');
    const toolbar = page.getByRole('toolbar', { name: 'Правка пункта' });
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', { configurable: true, value: 780 });
      viewport.dispatchEvent(new Event('resize'));
    });

    for (const [label, pair] of [['Жирный', '****'], ['Курсив', '**'], ['Маркер', '====']]) {
      const button = toolbar.getByRole('button', { name: label, exact: true });
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      await button.tap();
      await expect(editor).toHaveText(pair);
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await button.tap();
      await expect(editor).toHaveText('');
      await expect(button).toHaveAttribute('aria-pressed', 'false');
    }

    await editor.fill('заметка');
    await editor.press('Control+a');
    const marker = toolbar.getByRole('button', { name: 'Маркер', exact: true });
    await marker.tap();
    await expect(editor).toHaveText('==заметка==');
    await expect(marker).toHaveAttribute('aria-pressed', 'true');

    const palette = toolbar.getByRole('group', { name: 'Цвет маркера' });
    await marker.tap();
    await expect(palette.getByRole('button', { name: 'Жёлтый маркер' })).toHaveAttribute('aria-pressed', 'true');
    const coral = palette.getByRole('button', { name: 'Коралловый маркер' });
    await expect(coral).toHaveAttribute('aria-pressed', 'false');
    await coral.tap();
    await expect(editor).toHaveText('==r:заметка==');
    await expect(editor).toBeFocused();
    await expect(marker).toHaveAttribute('aria-pressed', 'true');

    await marker.tap();
    await expect(coral).toHaveAttribute('aria-pressed', 'true');
    await palette.getByRole('button', { name: 'Убрать выделение' }).tap();
    await expect(editor).toHaveText('заметка');
    await expect(editor).toBeFocused();
    await expect(marker).toHaveAttribute('aria-pressed', 'false');
  });

  test('the touch toolbar tag buttons insert # and @ with spacing and open suggestions', async ({ page }) => {
    await page.goto('/?db=minimal-tag-toolbar&empty');
    const rows = page.locator('.row');
    const editor = page.locator('.row .text[contenteditable]');
    const toolbar = page.getByRole('toolbar', { name: 'Правка пункта' });
    const suggest = page.getByRole('listbox', { name: 'Теги' });

    await rows.first().locator('.text').tap();
    await editor.fill('База #проект @офис');
    await editor.press('End');
    await editor.press('Enter');
    await editor.fill('План');
    await editor.press('End');

    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 780 },
        offsetTop: { configurable: true, value: 20 },
      });
      viewport.dispatchEvent(new Event('resize'));
    });
    await expect(toolbar).toBeVisible();

    await toolbar.getByRole('button', { name: 'Тег', exact: true }).tap();
    await expect.poll(() => editor.textContent()).toBe('План #');
    await expect(suggest).toBeVisible();
    await suggest.getByRole('option').first().click();
    await expect.poll(() => editor.textContent()).toBe('План #проект ');
    await expect(editor).toBeFocused();

    await toolbar.getByRole('button', { name: 'Тег @', exact: true }).tap();
    await expect.poll(() => editor.textContent()).toBe('План #проект @');
    await expect(suggest).toBeVisible();
    await suggest.getByRole('option').first().click();
    await expect.poll(() => editor.textContent()).toBe('План #проект @офис ');
    await expect(editor).toBeFocused();

    // Task button on the touch toolbar toggles a checkbox while keeping focus.
    const task = toolbar.getByRole('button', { name: 'Задача', exact: true });
    await expect(task).toHaveAttribute('aria-pressed', 'false');
    await task.tap();
    await expect(rows.nth(1).getByRole('checkbox')).toBeVisible();
    await expect(task).toHaveAttribute('aria-pressed', 'true');
    await expect(editor).toBeFocused();
    await task.tap();
    await expect(task).toHaveAttribute('aria-pressed', 'false');
    await expect(rows.nth(1).getByRole('checkbox')).toHaveCount(0);
    await expect(editor).toBeFocused();

    // Marker button wraps selection in ==…==, and a second tap opens the color palette in EditBar.
    await editor.fill('акцент');
    await editor.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, 6);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await toolbar.getByRole('button', { name: 'Маркер', exact: true }).tap();
    await expect.poll(() => editor.textContent()).toBe('==акцент==');
    await expect(editor).toBeFocused();

    await toolbar.getByRole('button', { name: 'Маркер', exact: true }).tap();
    await toolbar.getByRole('button', { name: 'Циановый маркер' }).tap();
    await expect.poll(() => editor.textContent()).toBe('==c:акцент==');
    await expect(editor).toBeFocused();

    await toolbar.getByRole('button', { name: 'Маркер', exact: true }).tap();
    await toolbar.getByRole('button', { name: 'Убрать выделение' }).tap();
    await expect.poll(() => editor.textContent()).toBe('акцент');
    await expect(editor).toBeFocused();
  });

  test('touch swipe right toggles a checkbox and swipe left deletes with undo', async ({ page }) => {
    await page.goto('/?db=minimal-task-swipe&empty');
    const row = page.locator('.row').first();
    const editor = page.locator('.row .text[contenteditable]');
    await row.locator('.text').tap();
    await editor.fill('Свайпнуть');
    await editor.press('Escape');

    const swipeRow = async (from: number, to: number) => {
      const cdp = await page.context().newCDPSession(page);
      try {
        const box = (await row.boundingBox())!;
        const x = (f: number) => box.x + box.width * f;
        const y = box.y + box.height / 2;
        const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', px?: number) =>
          cdp.send('Input.dispatchTouchEvent', { type, touchPoints: px !== undefined ? [{ x: px, y }] : [] });
        await touch('touchStart', x(from));
        for (let i = 1; i <= 10; i++) {
          await touch('touchMove', x(from) + ((x(to) - x(from)) * i) / 10);
          await page.waitForTimeout(12);
        }
        await touch('touchEnd');
      } finally {
        await cdp.detach();
      }
    };

    // Swipe right turns the row into a task.
    await swipeRow(0.2, 0.75);
    await expect(row.getByRole('checkbox')).toBeVisible();
    await expect(row).not.toHaveClass(/\bsettling\b/);

    // Swipe right again removes the checkbox.
    await swipeRow(0.2, 0.75);
    await expect(row.getByRole('checkbox')).toHaveCount(0);
    await expect(row).not.toHaveClass(/\bsettling\b/);

    // Swipe left deletes the row to Trash with an Undo toast.
    await swipeRow(0.8, 0.2);
    const toast = page.locator('.toast');
    await expect(toast).toContainText('Удалено');
    await expect(page.locator('.row .text').first()).toHaveText('');
    await toast.getByRole('button', { name: 'Отменить' }).tap();
    await expect(page.locator('.row .text').first()).toHaveText('Свайпнуть');
  });
});

test('the history toolbar also follows a phone layout resize', async ({ page }) => {
  await page.goto('/?db=minimal-history-phone&empty');
  await page.locator('.row .text').tap();
  const editor = page.locator('.row .text[contenteditable]');
  const toolbar = page.getByRole('toolbar', { name: 'Правка пункта' });
  await expect(toolbar).toBeHidden();

  const viewport = page.viewportSize()!;
  const openHeight = 540;
  await page.setViewportSize({ ...viewport, height: openHeight });
  await expect(toolbar).toBeVisible();
  const box = (await toolbar.boundingBox())!;
  expect(box.y + box.height).toBeCloseTo(openHeight, 0);

  await page.setViewportSize(viewport);
  await expect(toolbar).toBeHidden();
  await expect(editor).toBeFocused();
});

test('tapping blank space finishes editing and makes an internal link usable', async ({ page }) => {
  await page.goto('/?db=minimal-editing&empty');
  const rows = page.locator('.row');
  await rows.first().locator('.text').tap();
  const editor = page.locator('.row .text[contenteditable]');
  await editor.fill('Раздел');
  await editor.press('End');
  await editor.press('Enter');
  await editor.fill('Открыть [[Раздел]]');

  await page.locator('.scroller').tap({ position: { x: 30, y: 220 } });
  await expect(editor).toHaveCount(0);
  await rows.nth(1).getByText('Раздел', { exact: true }).tap();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Раздел');
});

test('pasting an address over selected text creates a clickable Markdown link, and manual Markdown or bare URLs open in browser', async ({ page }) => {
  await page.goto('/?db=minimal-editing&empty');
  const text = page.locator('.row .text');
  await text.tap();
  const editor = page.locator('.row .text[contenteditable]');
  await editor.fill('Старый адрес');
  await editor.press('ControlOrMeta+A');
  const address = 'https://example.com/listik';
  await pasteText(editor, address);
  await expect(editor).toHaveText(`[Старый адрес](${address})`);
  await editor.press('Escape');

  const pastedLink = text.locator('a.url');
  await expect(pastedLink).toHaveText('Старый адрес');
  await expect(pastedLink).toHaveAttribute('href', address);
  await expect(pastedLink).toHaveAttribute('target', '_blank');
  await expect(pastedLink).toHaveAttribute('rel', /noopener/);

  // Manual Markdown link and bare URL also render as clickable links.
  const textBox = (await text.boundingBox())!;
  await text.click({ position: { x: textBox.width - 4, y: textBox.height / 2 } });
  await page.locator('.row .text[contenteditable]').fill('[Документация](https://example.com/docs) и https://example.org');
  await page.locator('.row .text[contenteditable]').press('Escape');
  const links = text.locator('a.url');
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveText('Документация');
  await expect(links.nth(0)).toHaveAttribute('href', 'https://example.com/docs');
  await expect(links.nth(1)).toHaveText('https://example.org');
  await expect(links.nth(1)).toHaveAttribute('href', 'https://example.org');

  // Branch heading also supports clickable links and pasting a URL over selected text.
  await page.locator('.row .bullet').first().click();
  await page.getByRole('tab', { selected: true }).tap();
  const title = page.locator('.minimal-branch-title');
  const titleLinks = title.locator('a.url');
  await expect(titleLinks).toHaveCount(2);
  await expect(titleLinks.first()).toHaveAttribute('href', 'https://example.com/docs');
  const titleBox = (await title.boundingBox())!;
  await title.click({ position: { x: titleBox.width - 4, y: titleBox.height / 2 } });
  const titleEditor = page.getByRole('textbox', { name: 'Заголовок ветки' });
  await titleEditor.fill('Мой проект');
  await titleEditor.press('ControlOrMeta+A');
  await pasteText(titleEditor, 'https://example.com/proj');
  await expect(titleEditor).toHaveText('[Мой проект](https://example.com/proj)');
  await titleEditor.press('Enter');
  await expect(page.locator('.minimal-branch-title a.url')).toHaveText('Мой проект');
  await expect(page.locator('.minimal-branch-title a.url')).toHaveAttribute('href', 'https://example.com/proj');
});

test('pasting an indented list preserves its structure', async ({ page }) => {
  await page.goto('/?db=minimal-paste-tree&empty');
  const rows = page.locator('.row');
  await rows.locator('.text').tap();
  await pasteText(rows.locator('.text[contenteditable]'), 'Раздел\n  Пункт\nДругой раздел');
  await expect(rows.locator('.text')).toHaveText(['Раздел', 'Пункт', 'Другой раздел']);
  await expect(rows.nth(1)).toHaveAttribute('data-depth', '1');
  await expect(rows.nth(2)).toHaveAttribute('data-depth', '0');
});

test('copied lines paste into the same bullet without splitting it', async ({ page }) => {
  await page.goto('/?db=minimal-copy-lines&empty');
  const rows = page.locator('.row');
  await rows.locator('.text').tap();
  const editor = rows.locator('.text[contenteditable]');
  await editor.fill('alpha');
  await editor.press('End');
  await editor.press('Shift+Enter');
  await page.keyboard.type('- beta');
  await editor.press('Shift+Enter');
  await editor.press('Shift+Enter');
  await page.keyboard.type('  gamma');
  const original = 'alpha\n- beta\n\n  gamma';
  await expect.poll(() => editor.textContent()).toBe(original);
  await editor.press('ControlOrMeta+a');
  await editor.press('ControlOrMeta+c');
  await editor.press('Control+End');
  await editor.press('Shift+Enter');
  await editor.press('ControlOrMeta+v');
  await expect(rows).toHaveCount(1);
  await expect.poll(() => editor.textContent()).toBe(original + '\n' + original);
});

test('Cmd+C copies one or multiple selected nodes without a native copy event', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?db=selected-nodes-copy&empty');
  const rows = page.locator('.row');
  await rows.locator('.text').tap();
  await pasteText(rows.locator('.text[contenteditable]'), 'parent\n  child\nsecond\ndestination');
  await rows.locator('.text').first().tap();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.row.selected')).toHaveCount(2);
  // Suppress the keyboard default, as on iPad when no native text is selected.
  await page.evaluate(() => window.addEventListener('keydown', e => {
    if (e.code === 'KeyC' && e.metaKey) e.preventDefault();
  }));
  await page.keyboard.press('Meta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('- parent\n  - child');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.row.selected')).toHaveCount(3);
  await page.keyboard.press('Meta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('- parent\n  - child\n- second');
  await page.keyboard.press('Escape');
  await rows.locator('.text').last().tap();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(rows.locator('.text')).toHaveText(['parent', 'child', 'second', 'destination', 'parent', 'child', 'second']);
  await expect(rows.nth(5)).toHaveAttribute('data-depth', '1');
});

test('copied bullets paste as distinct nodes with their original lines and full subtree', async ({ page }) => {
  await page.goto('/?db=minimal-copy-bullets&empty');
  const rows = page.locator('.row');
  const text = rows.locator('.text');
  const editor = rows.locator('.text[contenteditable]');
  await text.tap();
  await pasteText(editor, 'parent\n  child\n  second child\ndestination');
  await text.first().tap();
  await editor.press('Control+End');
  await editor.press('Shift+Enter');
  await page.keyboard.type('- continuation');
  await editor.press('Control+End');
  await editor.press('Shift+ArrowDown');
  await expect(page.locator('.row.selected')).toHaveCount(3);
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('Escape');
  await text.last().tap();
  await editor.press('ControlOrMeta+v');
  await expect(rows).toHaveCount(7);
  await expect(text.nth(3)).toHaveText('destination');
  await expect.poll(() => text.nth(4).textContent()).toBe('parent\n- continuation');
  await expect(text.nth(5)).toHaveText('child');
  await expect(text.nth(6)).toHaveText('second child');
  await expect(rows.nth(5)).toHaveAttribute('data-depth', '1');
  await expect(rows.nth(6)).toHaveAttribute('data-depth', '1');
});

test.describe('minimal list operations (keyboard, mouse, touch)', () => {
  test.describe('desktop keyboard and mouse', () => {
    test.use({ viewport: { width: 1024, height: 768 }, hasTouch: false, isMobile: false });

    test('keyboard moves, indents selection, folds, zooms, outdents empty nested row on Enter, and cuts folded subtrees', async ({ page }) => {
      await page.goto('/?db=minimal-kbd-ops&empty');
      const rows = page.locator('.row');
      const text = rows.locator('.text');
      const editor = rows.locator('.text[contenteditable]');
      await text.click();
      await pasteText(editor, 'First\n  Nested\nSecond\nThird');
      await expect(text).toHaveText(['First', 'Nested', 'Second', 'Third']);

      // Enter on an empty nested leaf outdents it (Workflowy behavior).
      await text.nth(1).click();
      await editor.press('End');
      await editor.press('Enter');
      await expect(rows.nth(2)).toHaveAttribute('data-depth', '1');
      await editor.press('Enter');
      await expect(rows.nth(2)).toHaveAttribute('data-depth', '0');
      await editor.press('Backspace');
      await expect(text).toHaveText(['First', 'Nested', 'Second', 'Third']);

      // Alt+Shift+ArrowUp/Down moves a single row.
      await text.nth(2).click();
      await editor.press('Alt+Shift+ArrowDown');
      await expect(text).toHaveText(['First', 'Nested', 'Third', 'Second']);
      await editor.press('Alt+Shift+ArrowUp');
      await expect(text).toHaveText(['First', 'Nested', 'Second', 'Third']);

      // Ctrl+ArrowUp folds and Ctrl+ArrowDown unfolds; Alt+ArrowRight/Left zooms in and out.
      await text.first().click();
      await editor.press('ControlOrMeta+ArrowUp');
      await expect(text).toHaveText(['First', 'Second', 'Third']);
      await editor.press('Alt+ArrowRight');
      await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('First');
      await expect(text).toHaveText(['Nested']);
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(page.locator('.crumb.current')).toHaveAccessibleName('Главная');
      await expect(text).toHaveText(['First', 'Second', 'Third']);

      // Cut folded parent with its hidden children and paste after Third.
      await text.first().click();
      await editor.press('ControlOrMeta+a');
      await editor.press('ControlOrMeta+a');
      await expect(page.locator('.row.selected .text')).toHaveText(['First']);
      await page.keyboard.press('ControlOrMeta+x');
      await expect(text).toHaveText(['Second', 'Third']);
      await text.last().click();
      await editor.press('ControlOrMeta+v');
      await expect(text).toHaveText(['Second', 'Third', 'First', 'Nested']);
      await expect(rows.nth(3)).toHaveAttribute('data-depth', '1');

      // Group selection: Tab/Shift+Tab and Alt+Shift+ArrowUp/Down + Ctrl+A selects all.
      // Hardware-keyboard Shift selection must NOT show the touch SelectionBar.
      await text.nth(0).click();
      await text.nth(1).click({ modifiers: ['Shift'] });
      await expect(page.locator('.row.selected .text')).toHaveText(['Second', 'Third']);
      await expect(page.getByRole('toolbar', { name: 'Выделенные пункты' })).toHaveCount(0);
      await page.keyboard.press('Alt+Shift+ArrowDown');
      await expect(text).toHaveText(['First', 'Nested', 'Second', 'Third']);
      await page.keyboard.press('Tab');
      await expect(rows.nth(2)).toHaveAttribute('data-depth', '1');
      await expect(rows.nth(3)).toHaveAttribute('data-depth', '1');
      await page.keyboard.press('Shift+Tab');
      await expect(rows.nth(2)).toHaveAttribute('data-depth', '0');
      await expect(rows.nth(3)).toHaveAttribute('data-depth', '0');
      await page.keyboard.press('ControlOrMeta+a');
      await expect(page.locator('.row.selected')).toHaveCount(4);
    });

    test('mouse drag across rows selects bullets and dragging a bullet dot reorders them', async ({ page }) => {
      await page.goto('/?db=minimal-mouse-ops&empty');
      const rows = page.locator('.row');
      const text = rows.locator('.text');
      const editor = rows.locator('.text[contenteditable]');
      await text.click();
      await pasteText(editor, 'Alpha\nBeta\nGamma');
      await editor.press('Escape');

      // Drag across two rows promotes to bullet selection.
      const r0 = (await text.nth(0).boundingBox())!;
      const r1 = (await text.nth(1).boundingBox())!;
      await page.mouse.move(r0.x + 12, r0.y + r0.height / 2);
      await page.mouse.down();
      await page.mouse.move(r1.x + 12, r1.y + r1.height / 2, { steps: 6 });
      await page.mouse.up();
      await expect(page.locator('.row.selected .text')).toHaveText(['Alpha', 'Beta']);
      await page.keyboard.press('Escape');

      // Drag bullet dot of Gamma above Alpha.
      const dot2 = (await rows.nth(2).locator('.bullet').boundingBox())!;
      const row0 = (await rows.nth(0).boundingBox())!;
      await page.mouse.move(dot2.x + dot2.width / 2, dot2.y + dot2.height / 2);
      await page.mouse.down();
      await page.mouse.move(row0.x + 20, row0.y + 2, { steps: 8 });
      await expect(page.locator('.drop-line')).toBeVisible();
      await page.mouse.up();
      await expect(text).toHaveText(['Gamma', 'Alpha', 'Beta']);
    });
  });

  test.describe('touch selection bar and drag-and-drop', () => {
    test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

    test('long-pressing a bullet enters selection with SelectionBar and moving drags the item', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.goto('/?db=minimal-touch-ops&empty');
      const rows = page.locator('.row');
      const text = rows.locator('.text');
      const editor = rows.locator('.text[contenteditable]');
      await text.tap();
      await pasteText(editor, 'One\nTwo\nThree');
      await text.nth(1).tap();
      await editor.press('Control+l');
      await editor.press('Escape');

      const dispatchTouchPointer = async (target: Locator, type: 'pointerdown' | 'pointermove' | 'pointerup', dx = 0, dy = 0) => {
        await target.evaluate((el, arg) => {
          const rect = el.getBoundingClientRect();
          const x = rect.left + rect.width / 2 + arg.dx;
          const y = rect.top + rect.height / 2 + arg.dy;
          el.dispatchEvent(new PointerEvent(arg.type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: 'touch',
            isPrimary: true,
            button: 0,
            buttons: arg.type === 'pointerup' ? 0 : 1,
            clientX: x,
            clientY: y,
          }));
        }, { type, dx, dy });
      };

      // Long-press row (not just the tiny dot) without moving enters selection mode and shows SelectionBar.
      const row1 = rows.nth(1);
      await dispatchTouchPointer(row1, 'pointerdown');
      await page.waitForTimeout(260);
      await dispatchTouchPointer(row1, 'pointerup');
      await expect(page.locator('.row.selected .text')).toHaveText(['Two']);
      const bar = page.getByRole('toolbar', { name: 'Выделенные пункты' });
      await expect(bar).toBeVisible();
      const count = bar.locator('.selectionbar-count');
      const done = bar.getByRole('button', { name: 'Готово' });
      await expect(count).toHaveText('1');
      await expect(count).toHaveAttribute('aria-label', 'Выбрано: 1');
      const track = bar.locator('.selectionbar-track');
      await expect(track).toHaveClass(/\bmore\b/);

      // Tapping another row's bullet dot extends selection instead of zooming; SelectionBar actions work.
      const bullet2 = rows.nth(2).locator('.bullet');
      await dispatchTouchPointer(bullet2, 'pointerdown');
      await dispatchTouchPointer(bullet2, 'pointerup');
      await expect(page.locator('.row.selected .text')).toHaveText(['Two', 'Three']);
      await expect(count).toHaveText('2');
      await expect(count).toHaveAttribute('aria-label', 'Выбрано: 2');

      const copy = bar.getByRole('button', { name: 'Копировать' });
      await copy.tap();
      await expect(copy).toHaveClass(/\bcopied\b/);
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('- [ ] Two\n- Three');

      const task = bar.getByRole('button', { name: 'Задача' });
      const checkboxes = page.locator('.row.selected').getByRole('checkbox');
      await expect(checkboxes).toHaveCount(1);
      await expect(task).toHaveAttribute('aria-pressed', 'false');
      await task.tap();
      await expect(checkboxes).toHaveCount(2);
      await expect(task).toHaveAttribute('aria-pressed', 'true');
      await task.tap();
      await expect(checkboxes).toHaveCount(0);
      await expect(task).toHaveAttribute('aria-pressed', 'false');

      await bar.getByRole('button', { name: 'Вложить' }).tap();
      await expect(rows.nth(1)).toHaveAttribute('data-depth', '1');
      await expect(rows.nth(2)).toHaveAttribute('data-depth', '1');
      await bar.getByRole('button', { name: 'Вынести' }).tap();
      await expect(rows.nth(1)).toHaveAttribute('data-depth', '0');

      const doneBeforeScroll = (await done.boundingBox())!.x;
      await bar.getByRole('button', { name: 'Удалить' }).scrollIntoViewIfNeeded();
      await expect(track).not.toHaveClass(/\bmore\b/);
      expect((await done.boundingBox())!.x).toBeCloseTo(doneBeforeScroll, 0);
      await done.tap();
      await expect(page.locator('.row.selected')).toHaveCount(0);

      // Entering selection from EditBar above virtual keyboard also allows tapping another row to select multiple.
      const viewport = page.viewportSize()!;
      await page.setViewportSize({ ...viewport, height: 540 });
      await text.nth(0).tap();
      const editBar = page.getByRole('toolbar', { name: 'Правка пункта' });
      await expect(editBar).toBeVisible();
      const editTrack = editBar.locator('.editbar-main');
      await expect(editTrack).toHaveClass(/\bmore\b/);
      const buttons = editTrack.getByRole('button');
      const trackBox = (await editTrack.boundingBox())!;
      const widths = await buttons.evaluateAll((els) => els.map(el => el.getBoundingClientRect().width));
      expect(Math.min(...widths)).toBeGreaterThanOrEqual(38);
      const tenth = (await buttons.nth(9).boundingBox())!;
      expect(tenth.x + tenth.width).toBeLessThanOrEqual(trackBox.x + trackBox.width);
      await editBar.getByRole('button', { name: 'Вырезать' }).scrollIntoViewIfNeeded();
      await expect(editTrack).not.toHaveClass(/\bmore\b/);
      const copyCurrent = editBar.getByRole('button', { name: 'Копировать' });
      await copyCurrent.tap();
      await expect(copyCurrent).toHaveClass(/\bcopied\b/);
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('- One');
      await expect(editor).toBeFocused();
      await editBar.getByRole('button', { name: 'Выделить' }).tap();
      await page.setViewportSize(viewport);
      await expect(bar).toBeVisible();
      await expect(page.locator('.row.selected .text')).toHaveText(['One']);
      await text.nth(2).tap();
      await expect(page.locator('.row.selected .text')).toHaveText(['One', 'Two', 'Three']);
      await done.tap();
      await expect(page.locator('.row.selected')).toHaveCount(0);

      // Long-press bullet and drag moves Three above One.
      const b2 = (await rows.nth(2).locator('.bullet').boundingBox())!;
      const r0 = (await rows.nth(0).boundingBox())!;
      const dy = (r0.y + 2) - (b2.y + b2.height / 2);
      await dispatchTouchPointer(bullet2, 'pointerdown');
      await page.waitForTimeout(260);
      await dispatchTouchPointer(bullet2, 'pointermove', 0, dy);
      await expect(page.locator('.drop-line')).toBeVisible();
      await dispatchTouchPointer(bullet2, 'pointerup', 0, dy);
      await expect(text).toHaveText(['Three', 'One', 'Two']);
    });
  });

  test('keeps inline formatting colors via CSS.highlights while editing rows and branch titles, and removes branch title underline', async ({ page }) => {
    await page.goto('/?db=minimal-live-highlights&empty');
    const row = page.locator('.row').first();
    const readHighlights = () =>
      page.evaluate(() => {
        const out: Record<string, string[]> = {};
        for (const [name, hl] of CSS.highlights.entries()) {
          if (!name.startsWith('edit-')) continue;
          const texts: string[] = [];
          for (const r of hl as unknown as Iterable<AbstractRange>) {
            const range = new Range();
            range.setStart(r.startContainer, r.startOffset);
            range.setEnd(r.endContainer, r.endOffset);
            texts.push(range.toString());
          }
          out[name] = texts;
        }
        return out;
      });

    await row.locator('.text').click();
    await page.keyboard.type('**жирный** #тег @дом ==g:важно== [[ссылка]]');

    await expect.poll(readHighlights).toEqual({
      'edit-marker': ['**', '**', '==g:', '==', '[[', ']]'],
      'edit-bold': ['жирный'],
      'edit-tag': ['#тег'],
      'edit-tag-at': ['@дом'],
      'edit-hl-g': ['важно'],
      'edit-link': ['ссылка'],
    });

    // Verify computed ::highlight() styles actually apply on the focused editor (not just CSS.highlights registry).
    const appliedColors = await row.locator('.text[contenteditable]').evaluate((el) => ({
      text: getComputedStyle(el).color,
      bold: getComputedStyle(el, '::highlight(edit-bold)').color,
      hlG: getComputedStyle(el, '::highlight(edit-hl-g)').backgroundColor,
    }));
    expect(appliedColors.bold).not.toBe(appliedColors.text);
    expect(appliedColors.hlG).not.toBe('rgba(0, 0, 0, 0)');

    // Breaking the closing link bracket immediately drops the link highlight; restoring brings it back.
    await page.keyboard.press('Backspace');
    await expect.poll(async () => (await readHighlights())['edit-link'] ?? []).toEqual([]);
    await page.keyboard.type(']');
    await expect.poll(async () => (await readHighlights())['edit-link'] ?? []).toEqual(['ссылка']);

    // Leaving edit clears live highlights.
    await page.keyboard.press('Escape');
    await expect.poll(readHighlights).toEqual({});

    // Zoom into the node: branch heading has no bottom border and also keeps live highlights while editing.
    await row.locator('.bullet').click();
    await page.getByRole('tab', { selected: true }).tap();
    const head = page.locator('.minimal-branch-head');
    await expect(head).toBeVisible();
    expect(await head.evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe('0px');

    await page.locator('.minimal-branch-title').click();
    await expect.poll(readHighlights).toEqual({
      'edit-marker': ['**', '**', '==g:', '==', '[[', ']]'],
      'edit-bold': ['жирный'],
      'edit-tag': ['#тег'],
      'edit-tag-at': ['@дом'],
      'edit-hl-g': ['важно'],
      'edit-link': ['ссылка'],
    });

    const titleColors = await page.locator('.minimal-branch-title-edit').evaluate((el) => ({
      text: getComputedStyle(el).color,
      bold: getComputedStyle(el, '::highlight(edit-bold)').color,
      hlG: getComputedStyle(el, '::highlight(edit-hl-g)').backgroundColor,
    }));
    expect(titleColors.bold).not.toBe(titleColors.text);
    expect(titleColors.hlG).not.toBe('rgba(0, 0, 0, 0)');
    await page.keyboard.press('Escape');
    await expect.poll(readHighlights).toEqual({});
  });

  test('typing *, _ or = over selected text wraps it in rows and branch titles', async ({ page }) => {
    await page.goto('/?db=minimal-wrap-selection&empty');
    const row = page.locator('.row').first();
    const editor = row.locator('.text[contenteditable]');
    const selectRange = (locator: typeof editor, start: number, end: number) =>
      locator.evaluate((el, [s, e]) => {
        const range = document.createRange();
        range.setStart(el.firstChild!, s);
        range.setEnd(el.firstChild!, e);
        const sel = getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
      }, [start, end] as const);

    // Row: * -> italic, second * -> bold, Ctrl+Z undoes one wrap step.
    await row.locator('.text').click();
    await editor.fill('слово');
    await selectRange(editor, 0, 5);
    await page.keyboard.type('*');
    await expect.poll(() => editor.textContent()).toBe('*слово*');
    await page.keyboard.type('*');
    await expect.poll(() => editor.textContent()).toBe('**слово**');
    await page.keyboard.press('Control+z');
    await expect.poll(() => editor.textContent()).toBe('*слово*');
    await page.keyboard.press('Escape');
    await expect(row.locator('.md-italic')).toHaveText('слово');

    // Row: trailing space stays outside _ markers.
    await row.locator('.text').click();
    await editor.fill('слово рядом');
    await selectRange(editor, 0, 6);
    await page.keyboard.type('_');
    await expect.poll(() => editor.textContent()).toBe('_слово_ рядом');
    await page.keyboard.press('Escape');
    await expect(row.locator('.md-italic')).toHaveText('слово');

    // Row: single = stays plain text, second = creates highlight.
    await row.locator('.text').click();
    await editor.fill('важно');
    await selectRange(editor, 0, 5);
    await page.keyboard.type('=');
    await expect.poll(() => editor.textContent()).toBe('=важно=');
    await page.keyboard.press('Escape');
    await expect(row.locator('.md-hl')).toHaveCount(0);
    await row.locator('.text').click();
    await selectRange(editor, 1, 6);
    await page.keyboard.type('=');
    await expect.poll(() => editor.textContent()).toBe('==важно==');
    await page.keyboard.press('Escape');
    await expect(row.locator('.md-hl')).toHaveText('важно');

    // Branch title: double * and double = wrap the selection without losing focus or selection.
    await row.locator('.bullet').click();
    await page.getByRole('tab', { selected: true }).tap();
    await page.locator('.minimal-branch-title').click();
    const titleEdit = page.locator('.minimal-branch-title-edit');
    await titleEdit.fill('Заголовок');
    await selectRange(titleEdit, 0, 9);
    await page.keyboard.type('*');
    await expect.poll(() => titleEdit.textContent()).toBe('*Заголовок*');
    await expect(titleEdit).toBeFocused();
    await page.keyboard.type('*');
    await expect.poll(() => titleEdit.textContent()).toBe('**Заголовок**');
    await page.keyboard.type('=');
    await expect.poll(() => titleEdit.textContent()).toBe('**=Заголовок=**');
    await page.keyboard.type('=');
    await expect.poll(() => titleEdit.textContent()).toBe('**==Заголовок==**');
    await page.keyboard.press('Escape');
    await expect(page.locator('.minimal-branch-title .md-bold')).toBeVisible();
    await expect(page.locator('.minimal-branch-title .md-hl')).toHaveText('Заголовок');
  });
});

test('selected nodes form one connected rectangle aligned to the shallowest row', async ({ page }) => {
  await page.goto('/?db=minimal-selection-rect&empty');
  const rows = page.locator('.row');
  const editor = rows.locator('.text[contenteditable]');
  await rows.locator('.text').first().tap();
  await editor.fill('Parent');
  await editor.press('Enter');
  await editor.fill('Child one');
  await editor.press('Tab');
  await editor.press('Enter');
  await editor.fill('Child two');
  await editor.press('Enter');
  await editor.fill('Grandchild');
  await editor.press('Tab');

  await editor.press('Escape');
  // Select Parent (includes Child one, Child two, Grandchild as one subtree).
  await rows.first().locator('.text').tap();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+a');

  await expect(rows).toHaveCount(4);
  await expect(page.locator('.row.selected')).toHaveCount(4);

  const metrics = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('.row')).map((row) => {
      const after = getComputedStyle(row, '::after');
      const rect = row.getBoundingClientRect();
      return {
        classes: Array.from(row.classList),
        depth: row.getAttribute('data-depth'),
        topLeft: after.borderTopLeftRadius,
        topRight: after.borderTopRightRadius,
        bottomLeft: after.borderBottomLeftRadius,
        bottomRight: after.borderBottomRightRadius,
        afterLeft: rect.left + parseFloat(after.left),
        bg: after.backgroundColor,
      };
    });
  });

  // First row: rounded top corners only.
  expect(metrics[0].classes).toContain('selected-first');
  expect(metrics[0].classes).not.toContain('selected-last');
  expect(parseFloat(metrics[0].topLeft)).toBeGreaterThan(0);
  expect(parseFloat(metrics[0].topRight)).toBeGreaterThan(0);
  expect(parseFloat(metrics[0].bottomLeft)).toBe(0);
  expect(parseFloat(metrics[0].bottomRight)).toBe(0);

  // Middle rows: completely square joints.
  for (const middle of [metrics[1], metrics[2]]) {
    expect(middle.classes).not.toContain('selected-first');
    expect(middle.classes).not.toContain('selected-last');
    expect(parseFloat(middle.topLeft)).toBe(0);
    expect(parseFloat(middle.topRight)).toBe(0);
    expect(parseFloat(middle.bottomLeft)).toBe(0);
    expect(parseFloat(middle.bottomRight)).toBe(0);
  }

  // Last row: rounded bottom corners only.
  expect(metrics[3].classes).not.toContain('selected-first');
  expect(metrics[3].classes).toContain('selected-last');
  expect(parseFloat(metrics[3].topLeft)).toBe(0);
  expect(parseFloat(metrics[3].topRight)).toBe(0);
  expect(parseFloat(metrics[3].bottomLeft)).toBeGreaterThan(0);
  expect(parseFloat(metrics[3].bottomRight)).toBeGreaterThan(0);

  // All selected rows share the exact same left edge (aligned to shallowest row).
  const expectedLeft = metrics[0].afterLeft;
  for (const m of metrics) {
    expect(Math.abs(m.afterLeft - expectedLeft)).toBeLessThan(0.5);
  }

  // Single selected row gets both classes and all four rounded corners.
  await page.keyboard.press('Escape');
  await rows.nth(3).locator('.text').tap();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.row.selected')).toHaveCount(1);
  const single = await page.evaluate(() => {
    const row = document.querySelector('.row.selected')!;
    const after = getComputedStyle(row, '::after');
    return {
      classes: Array.from(row.classList),
      topLeft: parseFloat(after.borderTopLeftRadius),
      topRight: parseFloat(after.borderTopRightRadius),
      bottomLeft: parseFloat(after.borderBottomLeftRadius),
      bottomRight: parseFloat(after.borderBottomRightRadius),
    };
  });
  expect(single.classes).toContain('selected-first');
  expect(single.classes).toContain('selected-last');
  expect(single.topLeft).toBeGreaterThan(0);
  expect(single.topRight).toBeGreaterThan(0);
  expect(single.bottomLeft).toBeGreaterThan(0);
  expect(single.bottomRight).toBeGreaterThan(0);
});

test('active row with caret has a subtle background highlight distinct from selection', async ({ page }) => {
  await page.goto('/?db=minimal-active-row&empty');
  const rows = page.locator('.row');
  const editor = rows.locator('.text[contenteditable]');
  await rows.locator('.text').first().tap();
  await editor.fill('First row');
  await editor.press('Enter');
  await editor.fill('Second row');

  await expect(rows.nth(1)).toHaveClass(/\bfocused\b/);
  await expect(rows.nth(0)).not.toHaveClass(/\bfocused\b/);

  const activeBg = await rows.nth(1).evaluate((row) => getComputedStyle(row, '::after').backgroundColor);
  expect(activeBg).not.toBe('rgba(0, 0, 0, 0)');
  expect(activeBg).not.toBe('transparent');

  // ArrowUp moves the highlight to the first row.
  await editor.press('ArrowUp');
  await expect(rows.nth(0)).toHaveClass(/\bfocused\b/);
  await expect(rows.nth(1)).not.toHaveClass(/\bfocused\b/);

  // Selection uses a distinct color from active row highlight.
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+a');
  await expect(rows.nth(0)).toHaveClass(/\bselected\b/);
  const selectedBg = await rows.nth(0).evaluate((row) => getComputedStyle(row, '::after').backgroundColor);
  expect(selectedBg).not.toBe(activeBg);

  // Escape removes selection and focus highlight.
  await page.keyboard.press('Escape');
  await expect(page.locator('.row.focused')).toHaveCount(0);
  await expect(page.locator('.row.selected')).toHaveCount(0);
  const idleBg = await rows.nth(0).evaluate((row) => getComputedStyle(row, '::after').backgroundColor);
  expect(idleBg).toBe('rgba(0, 0, 0, 0)');
});

test('closing markdown marker clears italic overhang', async ({ page }) => {
  await page.goto('/?db=minimal-italic-marker&empty');
  const rows = page.locator('.row');
  const editor = rows.locator('.text[contenteditable]');
  await rows.locator('.text').first().tap();
  await editor.fill('*2027*');
  await editor.press('Escape');

  const margins = await rows.first().locator('.md-marker').evaluateAll((els) =>
    els.map((el) => parseFloat(getComputedStyle(el).marginLeft)),
  );
  expect(margins).toHaveLength(2);
  expect(margins[0]).toBe(0);
  expect(margins[1]).toBeGreaterThan(0);
});
