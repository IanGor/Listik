import { expect, test } from '@playwright/test';

test.describe('minimal sidebar (calendar + favorites) and editor level toggle', () => {
  test('sidebar shows calendar and favorites without nav tree, supports starring from branch title and unstarring from both', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?demo');

    const nav = page.locator('.minimal-nav');
    const favs = nav.locator('.minimal-favs');

    await expect(nav).toBeVisible();
    // Navigation tree and its controls are removed.
    await expect(nav.locator('[role="tree"]')).toHaveCount(0);
    await expect(nav.locator('.minimal-nav-row')).toHaveCount(0);
    await expect(nav.locator('[data-action="minimal.nav.locate"]')).toHaveCount(0);
    await expect(nav.locator('[data-action="minimal.nav.collapseAll"]')).toHaveCount(0);

    // Empty favorites state shows heading and quiet hint.
    await expect(favs.locator('.minimal-favs-head')).toHaveText('Избранное');
    await expect(favs.locator('.minimal-favs-empty')).toBeVisible();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(0);

    // Zoom into "Том первый" and star it from the branch heading.
    await page.locator('.row', { hasText: 'Том первый' }).first().locator('.bullet').click();
    await expect(page.locator('.minimal-branch-title')).toHaveText('Том первый');
    await page.locator('.minimal-branch-title').click();
    const titleEditor = page.getByRole('textbox', { name: 'Заголовок ветки' });
    await titleEditor.fill('==g:Том первый==');
    await titleEditor.press('Enter');
    await expect(page.locator('.crumb.current')).toHaveText('Том первый');
    await page.keyboard.press('Control+k');
    await expect(page.locator('.omnibox-chip-label')).toHaveText('Том первый');
    await page.keyboard.press('Escape');
    const titleStar = page.locator('[data-action="minimal.branch.favorite"]');
    await expect(titleStar).toHaveAttribute('aria-pressed', 'false');
    await titleStar.click();
    await expect(titleStar).toHaveAttribute('aria-pressed', 'true');

    await expect(favs.locator('.minimal-favs-empty')).toHaveCount(0);
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(1);
    await expect(favs.locator('.minimal-fav-item').first()).toHaveClass(/active/);
    await expect(favs.locator('.minimal-fav-title')).toHaveText(['Том первый']);
    await expect(favs.locator('.minimal-fav-path')).toHaveCount(0);

    // Zoom into nested child "Часть первая" and star it: explicit path appears below its title.
    await page.locator('.row', { hasText: 'Часть первая' }).first().locator('.bullet').click();
    await expect(page.locator('.minimal-branch-title')).toHaveText('Часть первая');
    await titleStar.click();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(2);
    await expect(favs.locator('.minimal-fav-title')).toHaveText(['Том первый', 'Часть первая']);
    await expect(favs.locator('.minimal-fav-item').nth(1).locator('.minimal-fav-path')).toHaveText('Том первый');
    await expect(favs.locator('.minimal-fav-item').nth(1).locator('.minimal-fav-link')).not.toHaveAttribute('title');
    await expect(favs.locator('.minimal-fav-item').nth(1)).toHaveClass(/active/);

    // Zoom deeper and star a grandchild: path goes from nearest parent up to root, without the node itself.
    await page.locator('.row', { hasText: '#салон' }).first().locator('.bullet').click();
    await titleStar.click();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(3);
    await expect(favs.locator('.minimal-fav-item').nth(2).locator('.minimal-fav-path')).toHaveText('Часть первая › Том первый');
    await expect(favs.locator('.minimal-fav-item').nth(2).locator('.minimal-fav-link')).not.toHaveAttribute('title');
    await favs.locator('.minimal-fav-item').nth(2).locator('[data-action="minimal.fav.remove"]').click();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(2);

    // Clicking "Том первый" in favorites navigates back to it.
    await favs.locator('.minimal-fav-item').first().locator('.minimal-fav-link').click();
    await expect(page.locator('.crumb.current')).toHaveText('Том первый');
    await expect(favs.locator('.minimal-fav-item').first()).toHaveClass(/active/);

    // Clicking star button on "Часть первая" in sidebar removes it without navigating away.
    await favs.locator('.minimal-fav-item', { hasText: 'Часть первая' }).locator('[data-action="minimal.fav.remove"]').click();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(1);
    await expect(page.locator('.crumb.current')).toHaveText('Том первый');

    // Unstarring from branch heading clears the last favorite and restores the empty hint.
    await titleStar.click();
    await expect(titleStar).toHaveAttribute('aria-pressed', 'false');
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(0);
    await expect(favs.locator('.minimal-favs-empty')).toBeVisible();

    // Hide and reopen sidebar via header toggle; topbar buttons stay in place and preference persists across reload.
    const navToggle = page.locator('[data-action="minimal.nav.toggle"]');
    const openBox = (await navToggle.boundingBox())!;
    await navToggle.click();
    await expect(nav).toBeHidden();
    const closedBox = (await navToggle.boundingBox())!;
    expect(closedBox.x).toBe(openBox.x);
    await page.reload();
    await expect(nav).toBeHidden();
    await navToggle.click();
    await expect(nav).toBeVisible();
    expect((await navToggle.boundingBox())!.x).toBe(openBox.x);
  });

  test('editor level toggle folds and unfolds first level and hides on leaf-only branch', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?demo');

    const levelToggle = page.locator('[data-action="ZoomHeader.3"]');
    const rows = page.locator('.row');

    // Demo starts fully expanded: 6 visible rows.
    await expect(rows).toHaveCount(6);
    await expect(levelToggle).toBeEnabled();

    // Fold first level in editor.
    await levelToggle.click();
    await expect(rows).toHaveCount(2);

    // Unfold first level in editor.
    await levelToggle.click();
    await expect(rows).toHaveCount(6);

    // Leaf-only branch hides the level toggle so the header stays uncluttered.
    await page.locator('.row', { hasText: 'Часть первая' }).first().locator('.bullet').click();
    await expect(levelToggle).toHaveCount(0);
  });

  test('narrow screen starts closed, opens as overlay drawer and closes on navigation or Escape', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.goto('/?demo');

    const nav = page.locator('.minimal-nav');
    const navToggle = page.locator('[data-action="minimal.nav.toggle"]');

    await expect(nav).toBeHidden();

    // Star "Том первый" and return to root so we can navigate via favorites in overlay drawer.
    await page.locator('.row', { hasText: 'Том первый' }).first().locator('.bullet').click();
    await page.locator('[data-action="minimal.branch.favorite"]').click();
    await page.locator('[data-action="ZoomHeader.1"]').click();

    await navToggle.click();
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(/overlay/);

    // Escape closes overlay drawer.
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();

    // Opening and clicking a favorite zooms and closes drawer.
    await navToggle.click();
    await expect(nav).toBeVisible();
    await nav.locator('.minimal-fav-link', { hasText: 'Том первый' }).click();
    await expect(page.locator('.crumb.current')).toHaveText('Том первый');
    await expect(nav).toBeHidden();
  });

  test('calendar month heading fits iPad and follows the year boundary', async ({ page }) => {
    await page.setViewportSize({ width: 1194, height: 834 });
    await page.clock.install({ time: new Date(2026, 11, 3, 10) });
    await page.goto('/?db=calendar-short-heading&empty');
    const cal = page.locator('.minimal-cal');
    const title = cal.locator('.minimal-cal-title');
    await expect(title).toHaveText('Декабрь’26');
    const fits = () => title.evaluate(el => el.scrollWidth <= el.clientWidth);
    expect(await fits()).toBe(true);
    await cal.getByRole('button', { name: 'Следующий месяц' }).click();
    await expect(title).toHaveText('Январь’27');
    expect(await fits()).toBe(true);
    await cal.getByRole('button', { name: 'Предыдущий месяц' }).click();
    await expect(title).toHaveText('Декабрь’26');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await cal.screenshot({ path: `test-results/calendar-short-${colorScheme}.png` });
    }
  });

  test('sidebar calendar creates structure on demand, tracks active day/week, marks days with entries, and collapses', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?db=minimal-calendar-nav&empty');

    const cal = page.locator('.minimal-cal');
    await expect(cal).toBeVisible();
    await expect(cal.locator('thead th')).toHaveText(['Н', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);

    // Navigate to previous month and click day 15: creates calendar structure and opens that day.
    await cal.getByRole('button', { name: 'Предыдущий месяц' }).click();
    const day15 = cal.locator('.minimal-cal-day:not(.other-month)', { hasText: /^15$/ });
    const date15 = await day15.getAttribute('data-date');
    await day15.click();

    await expect(day15).toHaveClass(/is-active/);
    // New day in minimal contains only a single #daynote child (no time slots or Today mirror).
    await expect(page.locator('.row .text')).toHaveText(['#daynote']);
    // Empty template day should not show the entries dot yet.
    await expect(day15).not.toHaveClass(/has-entries/);
    // Calendar nodes show raw names as written (e.g. @y26, @d15 ...) in crumbs.
    await expect(page.locator('.crumbbar .crumb', { hasText: /^@y\d{2}$/ })).toHaveCount(1);
    await expect(page.locator('.crumb.current')).toContainText('@d15');

    // Typing an entry inside the day lights up the entries dot in the calendar.
    await page.locator('.row .text').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Запись в календаре');
    await page.keyboard.press('Escape');
    await expect(cal.locator(`.minimal-cal-day[data-date="${date15}"]`)).toHaveClass(/has-entries/);

    // Clicking a week opens that week and marks it active.
    const weekBtn = cal.locator('.minimal-cal-week').nth(2);
    await weekBtn.click();
    await expect(weekBtn).toHaveClass(/is-active/);

    // Clicking "Сегодня" jumps back to the current month and opens today with only #daynote.
    await cal.getByRole('button', { name: 'Сегодня' }).click();
    const todayBtn = cal.locator('.minimal-cal-day.is-today');
    await expect(todayBtn).toBeVisible();
    await expect(todayBtn).toHaveClass(/is-active/);
    await expect(page.locator('.row .text')).toHaveText(['#daynote']);

    // Collapsing the calendar persists across reload.
    await cal.getByRole('button', { name: 'Свернуть календарь' }).click();
    await expect(cal.locator('.minimal-cal-grid')).toHaveCount(0);
    await page.reload();
    await expect(cal.locator('.minimal-cal-grid')).toHaveCount(0);
    await cal.getByRole('button', { name: 'Развернуть календарь' }).click();
    await expect(cal.locator('.minimal-cal-grid')).toBeVisible();
  });
});

test('weekly notebook keeps 75/25 navigation, ink and a bidirectional portal across reload', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 640 });
  await page.goto('/?db=weekly-notebook&empty');
  const firstText = page.locator('.row .text').first();
  await firstText.click();
  const editor = page.locator('.row .text[contenteditable]');
  await editor.fill('Замысел проекта');
  await editor.press('End');
  await editor.press('Enter');
  await editor.fill('Ветка звонка');
  await editor.press('Escape');
  await page.locator('.row', { hasText: 'Ветка звонка' }).locator('.bullet').click();
  const branch = page.locator('.minimal-branch-title');
  await expect(branch).toHaveText('Ветка звонка');

  const quick = page.getByRole('button', { name: 'Лист текущей недели' });
  const notebook = page.getByRole('region', { name: 'Лист недели' });
  const scroll = notebook.locator('.notebook-scroll');
  const surface = notebook.locator('.notebook-active');
  await quick.click();
  await expect(notebook).toBeVisible();
  await expect(branch).toHaveText('Ветка звонка');
  const left = (await notebook.boundingBox())!;
  const right = (await page.locator('.desk > .main').boundingBox())!;
  const bar = (await page.locator('.minimal-topbar').boundingBox())!;
  expect(left.width / (left.width + right.width)).toBeCloseTo(0.75, 2);
  expect(left.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(left.x + left.width).toBeCloseTo(right.x, 0);

  const sidebar = page.getByRole('complementary', { name: 'Боковая панель' });
  await page.getByRole('button', { name: 'Открыть боковую панель' }).click();
  await expect(sidebar).toBeVisible();
  const markedWeek = sidebar.getByRole('button', { name: /Неделя.*Есть лист/ });
  await expect(markedWeek).toHaveCount(1);
  expect(await markedWeek.evaluate(el => getComputedStyle(el, '::after').width)).toBe('3.5px');
  expect((await notebook.boundingBox())!.width).toBe(left.width);
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();

  const draw = async (x: number, y: number) => {
    const box = (await surface.boundingBox())!;
    await page.mouse.move(box.x + x, box.y + y);
    await page.mouse.down();
    await page.mouse.move(box.x + x + 85, box.y + y + 9, { steps: 9 });
    await page.mouse.up();
  };
  const alphaInTopTile = () => notebook.locator('.notebook-tile').first().evaluate((el: HTMLCanvasElement) => {
    const ctx = el.getContext('2d')!;
    const scale = el.width / el.clientWidth;
    const pixels = ctx.getImageData(150 * scale, 75 * scale, 100 * scale, 20 * scale).data;
    return pixels.some((channel, index) => index % 4 === 3 && channel > 0);
  });

  await draw(155, 80);
  await expect.poll(alphaInTopTile).toBe(true);
  await page.keyboard.press('Control+z');
  await expect.poll(alphaInTopTile).toBe(false);
  await notebook.getByRole('button', { name: 'Повторить штрих' }).click();
  await expect.poll(alphaInTopTile).toBe(true);

  await notebook.getByRole('button', { name: 'Ластик штрихов' }).click();
  const box = (await surface.boundingBox())!;
  await page.mouse.click(box.x + 185, box.y + 83);
  await expect.poll(alphaInTopTile).toBe(false);
  await notebook.getByRole('button', { name: 'Отменить штрих' }).click();
  await expect.poll(alphaInTopTile).toBe(true);
  const marker = notebook.getByRole('button', { name: 'Маркер — задачи' });
  await marker.click();
  await expect(marker).toHaveAttribute('aria-pressed', 'true');

  for (let i = 0; i < 3; i++) {
    await scroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(i * 1024);
    await draw(160, (await scroll.boundingBox())!.height - 24);
  }
  expect(await notebook.locator('.notebook-tile').count()).toBeLessThanOrEqual(4);
  expect(await notebook.locator('.notebook-tile').first().evaluate((el) => parseInt(el.style.top, 10))).toBeGreaterThan(0);

  await notebook.getByRole('button', { name: 'Поставить портал на полях' }).click();
  const margin = (await surface.boundingBox())!;
  const before = await scroll.evaluate((el) => el.scrollTop);
  const y = before + 125;
  await page.mouse.click(margin.x + 18, margin.y + 125);
  const picker = page.getByRole('dialog', { name: 'Выбрать узел для портала' });
  await picker.getByRole('textbox').fill('Замысел проекта');
  await picker.getByRole('textbox').press('Enter');
  const portal = notebook.getByRole('button', { name: 'Замысел проекта' });
  await expect(portal).toBeVisible();
  await notebook.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await page.mouse.click(margin.x + 18, margin.y + 145);
  await picker.getByRole('textbox').fill('Ветка звонка');
  await picker.getByRole('textbox').press('Enter');
  const secondPortal = notebook.getByRole('button', { name: 'Ветка звонка' });
  await expect(secondPortal).toBeVisible();
  const firstBox = (await portal.boundingBox())!;
  const secondBox = (await secondPortal.boundingBox())!;
  expect(secondBox.y - firstBox.y).toBeCloseTo(40, 0);
  await page.mouse.move(0, 0);
  const remove = notebook.locator('.notebook-portal').filter({ hasText: 'Ветка звонка' }).getByRole('button', { name: 'Удалить портал' });
  await expect(remove).toBeVisible();
  const removeBox = (await remove.boundingBox())!;
  expect(removeBox.x).toBeCloseTo(secondBox.x + secondBox.width, 0);
  await remove.click();
  await expect(secondPortal).toHaveCount(0);
  await expect(branch).toHaveText('Ветка звонка');
  await portal.click();
  await expect(page.getByRole('button', { name: 'Связи: 1' })).toBeVisible();
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(before);

  await page.reload();
  await expect(notebook).toHaveCount(0);
  await page.getByRole('button', { name: 'Связи: 1' }).click();
  await page.getByRole('button', { name: /Лист · @w\d+/ }).click();
  await expect(portal).toBeInViewport();
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop + el.clientHeight * 0.3)).toBeCloseTo(y, 0);

  await scroll.evaluate((el) => { el.scrollTop = 0; });
  await expect.poll(alphaInTopTile).toBe(true);
  await notebook.getByRole('button', { name: 'Закрыть лист' }).click();
  await quick.click();
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(y);
  await page.getByRole('button', { name: 'Связи: 1' }).click();
  await page.getByRole('button', { name: /Лист · @w\d+/ }).click();
  await expect(portal).toBeInViewport();
  await notebook.getByRole('button', { name: 'Ластик штрихов' }).click();
  await portal.click();
  await expect(portal).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Связи: 1' })).toHaveCount(0);
});

test('weekly notebook follows its week through rename, trash and restore', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.goto('/?db=notebook-restore&empty');
  const quick = page.getByRole('button', { name: 'Лист текущей недели' });
  const notebook = page.getByRole('region', { name: 'Лист недели' });
  await quick.click();
  const paper = notebook.locator('.notebook-active');
  await expect(paper).toBeVisible();
  const box = (await paper.boundingBox())!;
  await page.mouse.click(box.x + 180, box.y + 120);
  await expect(notebook.getByRole('button', { name: 'Отменить штрих' })).toBeEnabled();

  const sidebar = page.getByRole('complementary', { name: 'Боковая панель' });
  await page.getByRole('button', { name: 'Открыть боковую панель' }).click();
  await sidebar.getByRole('button', { name: /Неделя.*Есть лист/ }).click();
  await expect(sidebar).toBeHidden();
  const weekButton = page.getByRole('button', { name: 'Лист этой недели', exact: true });
  await expect(weekButton).toHaveAttribute('aria-pressed', 'true');
  await weekButton.click();
  await expect(notebook).toHaveCount(0);

  const branch = page.locator('.minimal-branch-title');
  await branch.click({ position: { x: 65, y: 12 } });
  const title = page.getByRole('textbox', { name: 'Заголовок ветки' });
  await title.fill('Переименованная неделя');
  await title.press('Enter');
  await quick.click();
  await expect(notebook.locator('.notebook-title')).toHaveText('Переименованная неделя');

  await page.locator('.crumbs .crumb').nth(-2).click();
  const week = page.locator('.row .text', { hasText: 'Переименованная неделя' });
  await week.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(week).toHaveCount(0);
  await expect(notebook).toHaveCount(0);

  await page.getByRole('button', { name: 'Меню документа' }).click();
  await page.getByRole('menuitem', { name: /Корзина/ }).click();
  const trash = page.locator('.trash');
  await expect(trash).toContainText('Переименованная неделя');
  await trash.getByRole('button', { name: 'Вернуть' }).first().click();
  await expect(week).toBeVisible();
  await quick.click();
  await expect(notebook.locator('.notebook-title')).toHaveText('Переименованная неделя');
  await expect.poll(() => notebook.locator('.notebook-tile').first().evaluate((tile: HTMLCanvasElement) => {
    const scale = tile.width / tile.clientWidth;
    return tile.getContext('2d')!.getImageData(180 * scale, 120 * scale, 1, 1).data[3];
  })).toBeGreaterThan(0);

  const reader = await page.context().newPage();
  try {
    await reader.goto('/?db=notebook-restore&empty');
    await expect(reader.getByText('Документ уже открыт в другой вкладке', { exact: false })).toBeVisible();
    await reader.getByRole('button', { name: 'Лист текущей недели' }).click();
    const readonly = reader.getByRole('region', { name: 'Лист недели' });
    await expect(readonly.locator('.notebook-title')).toHaveText('Переименованная неделя');
    await expect(readonly.getByRole('button', { name: 'Перо', exact: true })).toHaveCount(0);
  } finally {
    await reader.close();
  }
});

test('weekly notebook separates Pencil input from finger scrolling in a portrait viewport', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 820, height: 1050 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto('/?db=notebook-portrait&empty');
    await page.getByRole('button', { name: 'Лист текущей недели' }).click();
    const notebook = page.getByRole('region', { name: 'Лист недели' });
    const undo = notebook.getByRole('button', { name: 'Отменить штрих' });
    const paper = notebook.locator('.notebook-active');
    await expect(paper).toBeVisible();

    const cdp = await context.newCDPSession(page);
    const box = (await paper.boundingBox())!;
    const x = Math.round(box.x + 200);
    const y = Math.round(box.y + 180);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y + 100 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => notebook.locator('.notebook-scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(undo).toBeDisabled();

    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force: 0.3 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 120, y: y + 10, button: 'left', buttons: 1, pointerType: 'pen', force: 0.8 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 120, y: y + 10, button: 'left', clickCount: 1, pointerType: 'pen' });
    await expect(undo).toBeEnabled();
  } finally {
    await context.close();
  }
});

test('weekly notebook rejects palm contact, short drags and touches around Pencil strokes', async ({ page }) => {
  await page.goto('/?db=notebook-palm&empty');
  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  const paper = page.locator('.notebook-active');
  await expect(paper).toBeVisible();
  expect(await paper.evaluate((canvas) => ({
    selection: getComputedStyle(canvas).userSelect,
    contextMenu: canvas.dispatchEvent(new Event('contextmenu', { cancelable: true, bubbles: true })),
    selectStart: canvas.dispatchEvent(new Event('selectstart', { cancelable: true, bubbles: true })),
  }))).toEqual({ selection: 'none', contextMenu: false, selectStart: false });

  const cdp = await page.context().newCDPSession(page);
  const box = (await paper.boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const drag = async (radius: number, distance: number) => {
    const contact = { x, y, radiusX: radius, radiusY: radius };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [contact] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...contact, y: y - distance }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const top = () => page.locator('.notebook-scroll').evaluate((el) => el.scrollTop);
  const initial = await top();
  await drag(24, 80);
  await drag(3, 10);
  expect(await top()).toBe(initial);

  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen' });
  await drag(3, 80);
  expect(await top()).toBe(initial);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, pointerType: 'pen' });
  await drag(3, 80);
  expect(await top()).toBe(initial);
  await expect.poll(async () => { await drag(3, 80); return top(); }).toBeGreaterThan(initial);
});
