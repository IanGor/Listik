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

    // Keep the accessible name without repeating it above the links.
    await expect(favs).toHaveAccessibleName('Избранное');
    await expect(favs.locator('.minimal-favs-head')).toHaveCount(0);
    await expect(favs.locator('.minimal-favs-empty')).toBeVisible();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(0);

    // Zoom into "Том первый" and star it from the branch heading.
    await page.locator('.row', { hasText: 'Том первый' }).first().locator('.bullet').click();
    await expect(page.locator('.minimal-branch-title')).toHaveText('Том первый');
    await page.locator('.minimal-branch-title').click();
    const titleEditor = page.getByRole('textbox', { name: 'Заголовок ветки' });
    await titleEditor.fill('==g:Том первый==');
    await titleEditor.press('Enter');
    await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Том первый');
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
    const heights = await favs.locator('.minimal-fav-link').evaluateAll(links => links.map(link => link.clientHeight));
    expect(heights).toEqual([52, 52, 52]);
    await expect(favs.locator('.minimal-fav-item').nth(2).locator('.minimal-fav-path')).toHaveText('Часть первая › Том первый');
    await expect(favs.locator('.minimal-fav-item').nth(2).locator('.minimal-fav-link')).not.toHaveAttribute('title');
    await favs.locator('.minimal-fav-item').nth(2).locator('[data-action="minimal.fav.remove"]').click();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(2);

    // Clicking "Том первый" in favorites navigates back to it.
    await favs.locator('.minimal-fav-item').first().locator('.minimal-fav-link').click();
    await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Том первый');
    await expect(favs.locator('.minimal-fav-item').first()).toHaveClass(/active/);

    // Clicking star button on "Часть первая" in sidebar removes it without navigating away.
    await favs.locator('.minimal-fav-item', { hasText: 'Часть первая' }).locator('[data-action="minimal.fav.remove"]').click();
    await expect(favs.locator('.minimal-fav-item')).toHaveCount(1);
    await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Том первый');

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

  test.describe('editor level toggle', () => {
    test.use({ hasTouch: true });

    test('resets descendants to one or two visible levels at Home and inside a branch', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/?db=minimal-level-toggle&empty');
      await page.locator('.row .text').click();
      await page.locator('.row .text[contenteditable]').evaluate((element) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', 'Alpha\n  Alpha child\n    Alpha grandchild\n      Alpha great-grandchild\n  Alpha leaves\n    Alpha leaf\nBeta\n  Beta child\n    Beta grandchild\n      Beta great-grandchild\nSingle leaf');
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      });
      await page.keyboard.press('Escape');

      const text = page.locator('.row .text');
      const row = (title: string) => page.locator('.row').filter({ has: page.locator('.text', { hasText: new RegExp(`^${title}$`) }) });
      const levelToggle = page.locator('[data-action="ZoomHeader.3"]');
      const homeLevel1 = ['Alpha', 'Beta', 'Single leaf'];
      const homeLevel2 = ['Alpha', 'Alpha child', 'Alpha leaves', 'Beta', 'Beta child', 'Single leaf'];

      await expect(text).toHaveCount(11);
      // Some descendants were hidden before the toolbar resets the whole scope.
      await row('Alpha child').locator('.toggle').click();
      await row('Beta').locator('.toggle').click();
      await expect(text).toHaveCount(6);
      await expect(levelToggle).toHaveAccessibleName('Свернуть до 1 уровня');
      await levelToggle.click();
      await expect(text).toHaveText(homeLevel1);
      await expect(levelToggle).toHaveAccessibleName('Развернуть до 2 уровней');
      await levelToggle.press('Space');
      await expect(text).toHaveText(homeLevel2);
      await expect(levelToggle).toHaveAccessibleName('Свернуть до 1 уровня');
      await row('Alpha child').locator('.toggle').click();
      await expect(text).toHaveText(['Alpha', 'Alpha child', 'Alpha grandchild', 'Alpha leaves', 'Beta', 'Beta child', 'Single leaf']);

      // Touch activation also restores exactly two levels, even after manual expansion.
      await levelToggle.tap();
      await expect(text).toHaveText(homeLevel1);
      await levelToggle.tap();
      await expect(text).toHaveText(homeLevel2);

      await row('Alpha').locator('.bullet').click();
      await expect(page.locator('.minimal-branch-title')).toHaveText('Alpha');
      await expect(text).toHaveText(['Alpha child', 'Alpha leaves']);
      await expect(levelToggle).toHaveAccessibleName('Развернуть до 2 уровней');
      await levelToggle.press('Enter');
      await expect(text).toHaveText(['Alpha child', 'Alpha grandchild', 'Alpha leaves', 'Alpha leaf']);
      await levelToggle.click();
      await expect(text).toHaveText(['Alpha child', 'Alpha leaves']);
      await levelToggle.tap();
      await expect(text).toHaveText(['Alpha child', 'Alpha grandchild', 'Alpha leaves', 'Alpha leaf']);

      // Changing Alpha's scope leaves Beta's deeper descendants folded.
      await page.locator('[data-action="ZoomHeader.1"]').click();
      await expect(text).toHaveText(['Alpha', 'Alpha child', 'Alpha grandchild', 'Alpha leaves', 'Alpha leaf', 'Beta', 'Beta child', 'Single leaf']);
      await page.reload();
      await expect(text).toHaveText(['Alpha', 'Alpha child', 'Alpha grandchild', 'Alpha leaves', 'Alpha leaf', 'Beta', 'Beta child', 'Single leaf']);
      await row('Alpha leaves').locator('.bullet').click();
      await expect(text).toHaveText(['Alpha leaf']);
      await expect(levelToggle).toHaveCount(0);
    });
  });

  test('narrow screen starts closed, opens as overlay drawer and closes on navigation or Escape', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.goto('/?demo');

    const nav = page.locator('.minimal-nav');
    const navToggle = page.locator('[data-action="minimal.nav.toggle"]');

    await expect(nav).toBeHidden();

    // Star "Том первый" and return to root so we can navigate via favorites in overlay drawer.
    await page.locator('.row', { hasText: 'Том первый' }).first().locator('.bullet').click();
    await page.getByRole('tab', { selected: true }).click();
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
    await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Том первый');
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
    for (let i = 0; i < 3; i++) await cal.getByRole('button', { name: 'Предыдущий месяц' }).click();
    await expect(title).toHaveText('Сентябрь’26');
    expect(await fits()).toBe(true);
    const head = cal.locator('.minimal-cal-head');
    expect(await head.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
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
    await expect(page.locator('.row .text')).toHaveText(['#daynote', '#notes', '📅']);
    // Empty template day should not show the entries dot yet.
    await expect(day15).not.toHaveClass(/has-entries/);
    // Calendar nodes show raw names as written (e.g. @y26, @d15 ...) in crumbs.
    await expect(page.locator('.crumbbar .crumb', { hasText: /^@y\d{2}$/ })).toHaveCount(1);
    await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toContainText('@d15');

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

    // Clicking "Сегодня" jumps back to the current month and opens today with the same template.
    await cal.getByRole('button', { name: 'Сегодня' }).click();
    const todayBtn = cal.locator('.minimal-cal-day.is-today');
    await expect(todayBtn).toBeVisible();
    await expect(todayBtn).toHaveClass(/is-active/);
    await expect(page.locator('.row .text')).toHaveText(['#daynote', '#notes', '📅']);

    await expect(todayBtn).not.toHaveClass(/has-entries/);
    await page.locator('.row .text').last().click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Встреча');
    await page.keyboard.press('Escape');
    await expect(todayBtn).toHaveClass(/has-entries/);

    // Collapsing the calendar persists across reload.
    await cal.getByRole('button', { name: 'Свернуть календарь' }).click();
    await expect(cal.locator('.minimal-cal-grid')).toHaveCount(0);
    await page.reload();
    await expect(cal.locator('.minimal-cal-grid')).toHaveCount(0);
    await cal.getByRole('button', { name: 'Развернуть календарь' }).click();
    await expect(cal.locator('.minimal-cal-grid')).toBeVisible();
  });
});

test('weekly notebook opens under the tabs with infinite width, guides, zoom <= 100%, and bidirectional portals', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 640 });
  await page.goto('/?db=weekly-notebook&empty');
  const firstText = page.locator('.row .text').first();
  await firstText.click();
  const editor = page.locator('.row .text[contenteditable]');
  await editor.fill('Замысел проекта');
  await editor.press('End');
  await editor.press('Enter');
  await editor.fill('Подзадача замысла');
  await editor.press('Tab');
  await editor.press('Enter');
  await editor.press('Shift+Tab');
  await editor.fill('Ветка звонка');
  await editor.press('Escape');
  await page.locator('.row', { hasText: 'Ветка звонка' }).locator('.bullet').click();
  const branch = page.locator('.minimal-branch-title');
  await expect(branch).toHaveText('Ветка звонка');

  const quick = page.getByRole('button', { name: 'Лист текущей недели' });
  const notebook = page.getByRole('region', { name: 'Лист недели' });
  const scroll = notebook.locator('.notebook-scroll');
  const surface = notebook.locator('.notebook-active');
  const panX = () => scroll.evaluate((el) => Number(el.dataset.panX));
  const panY = () => scroll.evaluate((el) => Number(el.dataset.panY));
  const zoomLevel = () => scroll.evaluate((el) => Number(el.dataset.zoom));

  await quick.click();
  await expect(notebook).toBeVisible();
  await expect(page.locator('.desk .scroller')).toBeHidden();
  const sheetBox = (await notebook.boundingBox())!;
  const bar = (await page.locator('.minimal-tabbar').boundingBox())!;
  expect(sheetBox.x).toBeCloseTo(bar.x, 0);
  expect(sheetBox.width).toBeCloseTo(bar.width, 0);
  expect(sheetBox.y).toBeCloseTo(bar.y + bar.height, 0);
  await expect(notebook.getByRole('button', { name: 'Закрыть лист' })).toHaveCount(0);

  // Margin band and right column guide are anchored in world coordinates (0..112 and 812).
  const marginBand = (await notebook.locator('.notebook-margin-band').boundingBox())!;
  const rightGuide = (await notebook.locator('.notebook-right-guide').boundingBox())!;
  expect(marginBand.width).toBeCloseTo(112, 0);
  expect(rightGuide.x - marginBand.x).toBeCloseTo(812, 0);

  const sidebar = page.getByRole('complementary', { name: 'Боковая панель' });
  await expect(sidebar).toBeVisible();
  const markedWeek = sidebar.getByRole('button', { name: /Неделя.*Есть лист/ });
  await expect(markedWeek).toHaveCount(1);
  expect(await markedWeek.evaluate(el => getComputedStyle(el, '::after').width)).toBe('3.5px');
  expect(sheetBox.x).toBeCloseTo((await sidebar.boundingBox())!.width, 0);
  await expect(page.locator('.minimal-nav-backdrop')).toHaveCount(0);

  const draw = async (x: number, y: number) => {
    const box = (await surface.boundingBox())!;
    await page.mouse.move(box.x + x, box.y + y);
    await page.mouse.down();
    await page.mouse.move(box.x + x + 85, box.y + y + 9, { steps: 9 });
    await page.mouse.up();
  };
  const alphaInTile = (tileKey: string, wx: number, wy: number, w = 100, h = 20) => notebook
    .locator(`.notebook-tile[data-tile="${tileKey}"]`)
    .evaluate((el: HTMLCanvasElement, r) => {
      const ctx = el.getContext('2d')!;
      const scale = el.width / el.clientWidth;
      const originX = parseInt(el.style.left, 10);
      const originY = parseInt(el.style.top, 10);
      const pixels = ctx.getImageData((r.wx - originX) * scale, (r.wy - originY) * scale, r.w * scale, r.h * scale).data;
      return pixels.some((channel, index) => index % 4 === 3 && channel > 0);
    }, { wx, wy, w, h });
  const hasTopTileInk = async () => (await notebook.locator('.notebook-tile[data-tile="0:0"]').count()) > 0
    && alphaInTile('0:0', 150, 75);

  await draw(155, 80);
  await expect.poll(hasTopTileInk).toBe(true);
  await page.keyboard.press('Control+z');
  await expect.poll(hasTopTileInk).toBe(false);
  await notebook.getByRole('button', { name: 'Повторить штрих' }).click();
  await expect.poll(hasTopTileInk).toBe(true);

  await notebook.getByRole('button', { name: 'Ластик штрихов' }).click();
  const box = (await surface.boundingBox())!;
  await page.mouse.click(box.x + 185, box.y + 83);
  await expect.poll(hasTopTileInk).toBe(false);
  await notebook.getByRole('button', { name: 'Отменить штрих' }).click();
  await expect.poll(hasTopTileInk).toBe(true);

  // Pan left into negative X and draw in tile -1:0, then return home to margins.
  await notebook.getByRole('button', { name: 'Перо', exact: true }).click();
  await page.mouse.move(box.x + 400, box.y + 200);
  await page.mouse.wheel(-500, 0);
  await expect.poll(panX).toBeLessThan(-400);
  await draw(120, 90);
  await expect(notebook.locator('.notebook-tile[data-tile="-1:0"]')).toHaveCount(1);

  // Ctrl+wheel zooms out (< 1) but never zooms above 100%, and allows drawing while zoomed out.
  await scroll.dispatchEvent('wheel', { deltaY: 160, ctrlKey: true, clientX: box.x + 400, clientY: box.y + 200 });
  await expect.poll(zoomLevel).toBeLessThan(0.9);
  const zoomPill = notebook.getByRole('button', { name: 'Масштаб 100%' });
  await expect(zoomPill).toBeVisible();
  await draw(220, 140);
  await zoomPill.click();
  await expect.poll(zoomLevel).toBe(1);
  // Attempting to zoom in past 100% clamps at 1.
  await scroll.dispatchEvent('wheel', { deltaY: -300, ctrlKey: true, clientX: box.x + 400, clientY: box.y + 200 });
  expect(await zoomLevel()).toBe(1);

  const marker = notebook.getByRole('button', { name: 'Маркер — задачи' });
  await marker.click();
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await notebook.getByRole('button', { name: 'К полям' }).click();
  await expect.poll(panX).toBe(0);

  for (let i = 0; i < 3; i++) {
    await page.mouse.move(box.x + 400, box.y + 200);
    await page.mouse.wheel(0, 1100);
    await expect.poll(panY).toBeGreaterThan(i * 1024);
    await draw(160, box.height - 24);
  }
  expect(await notebook.locator('.notebook-tile').count()).toBeLessThanOrEqual(4);

  await notebook.getByRole('button', { name: 'Поставить портал на полях' }).click();
  const margin = (await surface.boundingBox())!;
  const before = await panY();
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
  // Multi-line wrapped pills stay separated by at least the 4px screen-space gap.
  expect(secondBox.y).toBeGreaterThanOrEqual(firstBox.y + firstBox.height + 3.5);
  expect(secondBox.y - firstBox.y).toBeGreaterThanOrEqual(40);
  await page.mouse.move(0, 0);
  const remove = notebook.locator('.notebook-portal').filter({ hasText: 'Ветка звонка' }).getByRole('button', { name: 'Удалить портал' });
  await expect(remove).toBeVisible();
  const removeBox = (await remove.boundingBox())!;
  expect(removeBox.x).toBeCloseTo(secondBox.x + secondBox.width, 0);
  await remove.click();
  await expect(secondPortal).toHaveCount(0);

  // Following a portal reveals the target while keeping the sheet tab open.
  await portal.click();
  await expect(page.getByRole('tab', { name: /Неделя \d+/ })).toHaveAttribute('aria-selected', 'false');
  await expect(notebook).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Связи: 1' })).toBeVisible();

  await page.reload();
  await expect(notebook).toHaveCount(0);
  await page.getByRole('button', { name: 'Связи: 1' }).click();
  await page.getByRole('button', { name: /Лист · @w\d+/ }).click();
  await expect(portal).toBeInViewport();
  await expect.poll(() => scroll.evaluate((el) => Number(el.dataset.panY) + el.clientHeight * 0.3)).toBeCloseTo(y, 0);

  // Return home to margins goes to the bottom of the sheet (same as opening).
  await page.mouse.move(box.x + 400, box.y + 200);
  await page.mouse.wheel(-400, 0);
  await expect.poll(panX).toBeLessThan(-200);
  await notebook.getByRole('button', { name: 'К полям' }).click();
  await expect.poll(panX).toBe(0);
  await expect.poll(panY).toBeGreaterThan(y);

  // Table of contents lists active portals with real node hierarchy (indented sub-items) and jumps straight to them.
  await notebook.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await page.mouse.click(margin.x + 18, margin.y + 80);
  await picker.getByRole('textbox').fill('Подзадача замысла');
  await picker.getByRole('textbox').press('Enter');
  await page.mouse.move(box.x + 400, box.y + 200);
  await page.mouse.wheel(-350, 0);
  await scroll.dispatchEvent('wheel', { deltaY: 140, ctrlKey: true, clientX: box.x + 400, clientY: box.y + 200 });
  await expect.poll(zoomLevel).toBeLessThan(0.9);
  const tocBtn = notebook.getByRole('button', { name: 'Оглавление листа' });
  await expect(tocBtn).toBeVisible();
  await tocBtn.click();
  const tocMenu = page.getByRole('menu', { name: 'Оглавление листа' });
  await expect(tocMenu).toBeVisible();
  const parentItem = tocMenu.getByRole('menuitem', { name: 'Замысел проекта' });
  const childItem = tocMenu.getByRole('menuitem', { name: 'Подзадача замысла' });
  await expect(parentItem).toHaveAttribute('data-depth', '0');
  await expect(childItem).toHaveAttribute('data-depth', '1');
  const parentPad = await parentItem.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  const childPad = await childItem.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(childPad).toBeGreaterThan(parentPad);
  await parentItem.click();
  await expect(tocMenu).toHaveCount(0);
  await expect.poll(panX).toBe(0);
  await expect.poll(zoomLevel).toBe(1);
  await expect.poll(() => scroll.evaluate((el) => Number(el.dataset.panY) + el.clientHeight * 0.3)).toBeCloseTo(y, 0);
  await expect(portal).toBeInViewport();

  // Navigate back to the portals and erase them.
  await notebook.getByRole('button', { name: 'Ластик штрихов' }).click();
  await portal.click();
  await expect(portal).toHaveCount(0);
  await tocBtn.click();
  await tocMenu.getByRole('menuitem', { name: 'Подзадача замысла' }).click();
  const childPortal = notebook.getByRole('button', { name: 'Подзадача замысла' });
  await expect(childPortal).toBeInViewport();
  await childPortal.click();
  await expect(childPortal).toHaveCount(0);
  await expect(tocBtn).toHaveCount(0);
  await page.getByRole('button', { name: /Закрыть вкладку «Неделя \d+»/ }).click();
  await expect(page.getByRole('button', { name: 'Связи: 1' })).toHaveCount(0);

  // Deleting a portal's target node removes the entire portal (no orphan delete button).
  await quick.click();
  await notebook.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await page.mouse.click(margin.x + 18, margin.y + 125);
  await picker.getByRole('textbox').fill('Ветка звонка');
  await picker.getByRole('textbox').press('Enter');
  await expect(notebook.locator('.notebook-portal')).toHaveCount(1);
  await page.getByRole('button', { name: /Закрыть вкладку «Неделя \d+»/ }).click();
  await page.getByRole('button', { name: 'Главная' }).click();
  const deletedTarget = page.locator('.row .text', { hasText: 'Ветка звонка' });
  await deletedTarget.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(deletedTarget).toHaveCount(0);
  await quick.click();
  await expect(notebook.locator('.notebook-portal')).toHaveCount(0);
  await expect(notebook.getByRole('button', { name: 'Удалить портал' })).toHaveCount(0);
  await page.reload();
  await expect(notebook).toBeVisible();
  await expect(notebook.locator('.notebook-portal')).toHaveCount(0);
});

test('weekly notebook tabs keep independent cameras and tools, order and last text destination', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?db=notebook-tabs&empty');
  const quick = page.getByRole('button', { name: 'Лист текущей недели' });
  const sheets = page.getByRole('tab', { name: /Неделя \d+/ });
  const tabs = page.getByRole('tab');
  const paper = page.locator('.notebook-scroll');
  const camera = () => paper.evaluate(el => [el.dataset.panX, el.dataset.panY, el.dataset.zoom]);
  const marker = page.getByRole('button', { name: 'Маркер — задачи' });
  await expect(quick).toBeEnabled();
  await page.keyboard.press('Alt+KeyT');
  await expect(tabs).toHaveCount(2);
  const textId = await page.locator('.minimal-tab-item.active').getAttribute('data-tab-id');
  await quick.click();
  await expect(sheets).toHaveCount(1);
  const current = await sheets.first().innerText();
  await marker.click();
  await paper.dispatchEvent('wheel', { deltaY: 160, ctrlKey: true, clientX: 600, clientY: 300 });
  await paper.dispatchEvent('wheel', { deltaX: 450, deltaY: 800 });
  await expect.poll(async () => Number((await camera())[1])).toBeGreaterThan(500);
  const saved = await camera();
  expect(Number(saved[0])).toBeGreaterThan(0);
  expect(Number(saved[2])).toBeLessThan(1);

  await page.locator('.minimal-cal-week:not(.has-sheet)').first().click();
  await expect(page.locator('.minimal-tab-item.active')).toHaveAttribute('data-tab-id', textId!);
  await page.locator('[data-action="minimal.branch.favorite"]').click();
  await page.getByRole('button', { name: 'Создать лист недели', exact: true }).click();
  await expect(sheets).toHaveCount(2);
  await expect(sheets.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Перо', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(camera).toEqual(['0', '0', '1.000']);
  await quick.click();
  await expect(sheets.first()).toHaveAttribute('aria-selected', 'true');
  await expect.poll(camera).toEqual(saved);
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await quick.click();
  await expect(sheets).toHaveCount(2);
  await expect(paper).toBeVisible();
  await page.keyboard.press('Alt+Shift+PageDown');
  await expect(tabs.last()).toHaveText(current);
  await page.reload();
  await expect(sheets).toHaveCount(2);
  await expect(tabs.last()).toHaveText(current);
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await expect(paper).toBeVisible();

  // The favorite already matches the underlying branch, so zoom alone cannot detect this navigation.
  await page.locator('.minimal-fav-title').click();
  await expect(page.locator('.minimal-tab-item.active')).toHaveAttribute('data-tab-id', textId!);
  await expect(paper).toHaveCount(0);
  await expect(sheets).toHaveCount(2);
  await page.keyboard.press('Alt+Digit9');
  await expect(paper).toBeVisible();
  await marker.focus();
  await page.keyboard.press('Alt+KeyW');
  await expect(sheets).toHaveCount(1);
  await expect(sheets.first()).not.toHaveText(current);
});

test('weekly notebook can be dragged and navigates to a new text tab when none remain', async ({ page }) => {
  await page.goto('/?db=notebook-only&empty');
  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  const sheet = page.getByRole('tab', { name: /Неделя / });
  const home = page.getByRole('tab', { name: 'Главная' });
  await expect(page.locator('.notebook-scroll')).toBeVisible();
  await sheet.dragTo(home, { targetPosition: { x: 2, y: 10 } });
  await expect(page.getByRole('tab').first()).toHaveText(/Неделя /);
  await home.click({ button: 'middle' });
  await expect(page.getByRole('tab')).toHaveCount(1);
  await page.locator('.minimal-cal-week.has-sheet').click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(sheet).toHaveAttribute('aria-selected', 'false');
  await expect(page.locator('.minimal-branch-title')).toHaveText(/@w/);
});

test('weekly notebook falls back to the outline if the stored sheet list fails to load', async ({ page }) => {
  await page.goto('/?db=notebook-read-error&empty');
  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  await expect(page.locator('.notebook-scroll')).toBeVisible();
  await page.addInitScript(() => {
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'notebooks') throw new Error('simulated notebook read error');
      return getAll.apply(this, args);
    };
  });
  await page.reload();
  await expect(page.getByText('Не удалось загрузить список листов')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Главная' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.scroller')).toBeVisible();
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
  await sidebar.getByRole('button', { name: /Неделя.*Есть лист/ }).click();
  await expect(notebook).toHaveCount(0);
  const weekButton = page.getByRole('button', { name: 'Лист этой недели', exact: true });
  await expect(weekButton).toHaveAttribute('aria-pressed', 'false');

  const branch = page.locator('.minimal-branch-title');
  await branch.click();
  await page.getByRole('button', { name: 'Сбросить фильтр' }).click();
  const tag = (await branch.locator('[data-tag]').boundingBox())!;
  await page.mouse.click(tag.x + tag.width + 10, tag.y + tag.height / 2);
  const title = page.getByRole('textbox', { name: 'Заголовок ветки' });
  await title.fill('Переименованная неделя');
  await title.press('Enter');
  await quick.click();
  await expect(notebook.locator('.notebook-title')).toHaveText('Переименованная неделя');

  await page.locator('.crumbs .crumb').last().click();
  await expect(notebook).toHaveCount(0);
  const week = page.locator('.row .text', { hasText: 'Переименованная неделя' });
  await week.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await expect(week).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Неделя \d+/ })).toHaveCount(0);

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

test('weekly notebook opens under the tabs on iPad Pro 11 with guides fitting portrait and landscape', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 834, height: 1210 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto('/?db=notebook-tree-gutter&empty');
    await page.locator('.row .text').click();
    const editor = page.locator('.row .text[contenteditable]');
    await editor.evaluate((element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'План\n  Идея');
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await page.keyboard.press('Escape');
    const quick = page.getByRole('button', { name: 'Лист текущей недели' });
    await quick.click();
    const notebook = page.getByRole('region', { name: 'Лист недели' });
    const tree = page.locator('.desk .scroller');
    const surface = notebook.locator('.notebook-active');
    const tabbar = page.locator('.minimal-tabbar');
    const sidebar = page.getByRole('complementary', { name: 'Боковая панель' });
    const picker = page.getByRole('dialog', { name: 'Выбрать узел для портала' });

    for (const viewport of [{ width: 834, height: 1210 }, { width: 1210, height: 834 }]) {
      await page.setViewportSize(viewport);
      await expect(notebook).toBeVisible();
      await expect(tree).toBeHidden();
      const sheetBox = (await notebook.boundingBox())!;
      const bar = (await tabbar.boundingBox())!;
      expect(sheetBox.y).toBeCloseTo(bar.y + bar.height, 0);
      expect(sheetBox.width).toBeCloseTo(bar.width, 0);

      // Both margin band and right writing guide fit physically inside 11" iPad Pro M4 portrait (834px).
      const marginBox = (await notebook.locator('.notebook-margin-band').boundingBox())!;
      const rightGuideBox = (await notebook.locator('.notebook-right-guide').boundingBox())!;
      expect(marginBox.x).toBeGreaterThanOrEqual(sheetBox.x);
      expect(rightGuideBox.x + rightGuideBox.width).toBeLessThanOrEqual(sheetBox.x + sheetBox.width);

      if (viewport.width < 1024) {
        expect(sheetBox.width).toBeCloseTo(viewport.width, 0);
        await page.getByRole('button', { name: 'Открыть боковую панель' }).tap();
        await expect(sidebar).toBeVisible();
        await expect(page.locator('.minimal-nav-backdrop')).toBeVisible();
        expect((await notebook.boundingBox())!.width).toBe(sheetBox.width);
        await page.touchscreen.tap(sheetBox.x + sheetBox.width - 15, sheetBox.y + 75);
      } else {
        await expect(sidebar).toBeVisible();
        await expect(page.locator('.minimal-nav-backdrop')).toHaveCount(0);
        expect(sheetBox.x).toBeCloseTo((await sidebar.boundingBox())!.width, 0);
        await page.getByRole('button', { name: 'Скрыть боковую панель' }).tap();
        expect((await notebook.boundingBox())!.width).toBeCloseTo(viewport.width, 0);
      }
      await expect(sidebar).toBeHidden();

      const place = notebook.getByRole('button', { name: 'Поставить портал на полях' });
      await place.tap();
      await expect(place).toHaveAttribute('aria-pressed', 'true');
      const paper = (await surface.boundingBox())!;
      expect(await surface.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.x + 18, box.y + 55) === el;
      })).toBe(true);
      await page.mouse.click(paper.x + 18, paper.y + 55);
      await picker.getByRole('textbox').fill('План');
      await picker.getByRole('textbox').press('Enter');
      const portal = notebook.getByRole('button', { name: 'План' });
      await expect(portal).toBeInViewport();
      await portal.click();
      await expect(notebook).toHaveCount(0);
      await expect(page.locator('.minimal-branch-title')).toHaveText('План');
      await page.getByRole('tab', { name: /Неделя \d+/ }).tap();
      await expect(portal).toBeVisible();
      await notebook.getByRole('button', { name: 'Удалить портал' }).click();
      await expect(portal).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});

test('notebook strokes cannot extend a native selection into the header', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 834, height: 1210 });
  await page.goto('/?db=notebook-pencil-selection&empty');
  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  const paper = page.locator('.notebook-active');
  await expect(paper).toBeVisible();
  const header = page.locator('.minimal-topbar');
  const selectionStyle = (el: HTMLElement) => getComputedStyle(el).userSelect;
  const beginSelection = (el: HTMLElement) => el.dispatchEvent(new Event('selectstart', { cancelable: true, bubbles: true }));
  const startTouch = (el: HTMLElement) => el.dispatchEvent(new TouchEvent('touchstart', { cancelable: true, bubbles: true }));
  expect(await header.evaluate(selectionStyle)).toBe('none');
  expect(await header.evaluate(beginSelection)).toBe(false);
  const nativeSelection = () => page.evaluate(() => window.getSelection()!.toString());
  const box = (await paper.boundingBox())!;
  const x = Math.round(box.x + 180);
  const y = Math.round(box.y + 80);
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force: 0.3 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 60, y: 25, button: 'left', buttons: 1, pointerType: 'pen', force: 0.5 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 60, y: 25, button: 'left', clickCount: 1, pointerType: 'pen' });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(60, 25);
    await page.mouse.up();
  }
  await expect.poll(nativeSelection).toBe('');
  expect(await header.evaluate(selectionStyle)).toBe('none');
  expect(await header.evaluate(beginSelection)).toBe(false);
  await expect(page.getByRole('button', { name: 'Отменить штрих' })).toBeEnabled();
  expect(await paper.evaluate(startTouch)).toBe(false);
});

test('weekly notebook scrolls by the midpoint of two fingers and lets Pencil draw', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 820, height: 1050 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.goto('/?db=notebook-portrait');
    await page.getByRole('button', { name: 'Лист текущей недели' }).click();
    const notebook = page.getByRole('region', { name: 'Лист недели' });
    const undo = notebook.getByRole('button', { name: 'Отменить штрих' });
    const paper = notebook.locator('.notebook-active');
    await expect(paper).toBeVisible();
    const scroll = notebook.locator('.notebook-scroll');
    await expect(scroll).toHaveCSS('touch-action', 'none');

    const cdp = await context.newCDPSession(page);
    const box = (await paper.boundingBox())!;
    const x = Math.round(box.x + 200);
    const y = Math.round(box.y + 180);
    const top = () => scroll.evaluate((el) => Number(el.dataset.panY));
    const left = () => scroll.evaluate((el) => Number(el.dataset.panX));
    const zoomLevel = () => scroll.evaluate((el) => Number(el.dataset.zoom));
    const first = { id: 1, x, y };
    const second = { id: 2, x: x + 70, y };
    const initial = await top();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...first, y: y - 100 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await top()).toBe(initial);
    await expect(undo).toBeDisabled();

    // Keep input times deterministic even when Playwright assertions take more than one frame.
    const time = Date.now() / 1000 - 0.1;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: time, touchPoints: [first, second] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: time + 0.02, touchPoints: [{ ...first, y: y - 60 }, { ...second, y: y - 20 }] });
    await expect.poll(top).toBe(initial + 40);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: time + 0.04, touchPoints: [{ ...first, y: y - 140 }, { ...second, y: y - 100 }] });
    await expect.poll(top).toBe(initial + 120);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: time + 0.06, touchPoints: [] });
    await expect.poll(top).toBeGreaterThan(initial + 120);
    await expect(undo).toBeDisabled();

    // Two-finger pinch zooms out (< 1) and never zooms above 100%.
    const pTime = Date.now() / 1000 - 0.1;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: pTime, touchPoints: [{ id: 1, x: x - 80, y }, { id: 2, x: x + 120, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: pTime + 0.02, touchPoints: [{ id: 1, x: x - 30, y }, { id: 2, x: x + 70, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: pTime + 0.04, touchPoints: [] });
    await expect.poll(zoomLevel).toBeCloseTo(2 / 3, 1);
    await notebook.getByRole('button', { name: 'Масштаб 100%' }).click();
    await expect.poll(zoomLevel).toBe(1);

    // Two-finger horizontal pan moves into negative X, and "К полям" returns to panX = 0.
    const hTime = Date.now() / 1000 - 0.1;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: hTime, touchPoints: [first, second] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: hTime + 0.02, touchPoints: [{ ...first, x: first.x + 120 }, { ...second, x: second.x + 120 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: hTime + 0.12, touchPoints: [] });
    await expect.poll(left).toBeLessThan(-100);
    await notebook.getByRole('button', { name: 'К полям' }).click();
    await expect.poll(left).toBe(0);

    const placePortal = notebook.getByRole('button', { name: 'Поставить портал на полях' });
    await placePortal.click();
    await expect(placePortal).toHaveAttribute('aria-pressed', 'true');
    const marginFinger = { ...first, x: Math.round(box.x + 18) };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [marginFinger] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const picker = page.getByRole('dialog', { name: 'Выбрать узел для портала' });
    await expect(picker).toBeVisible();
    await picker.getByRole('textbox').fill('Calendar');
    await picker.getByRole('textbox').press('Enter');
    const portal = notebook.getByRole('button', { name: 'Calendar' });
    await expect(portal).toBeInViewport();
    const portalBox = (await portal.boundingBox())!;
    const portalFinger = { ...first, x: Math.round(portalBox.x + portalBox.width / 2), y: Math.round(portalBox.y + portalBox.height / 2) };
    const portalTop = await top();
    const portalPair = [portalFinger, { ...second, y: portalFinger.y }];
    const held = Date.now() / 1000 - 0.2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', timestamp: held, touchPoints: portalPair });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', timestamp: held + 0.02, touchPoints: portalPair.map((finger) => ({ ...finger, y: finger.y - 60 })) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', timestamp: held + 0.14, touchPoints: [] });
    await expect(notebook).toBeVisible();
    await expect.poll(top).toBe(portalTop + 60);
    const followedBox = (await portal.boundingBox())!;
    const followFinger = { ...portalFinger, y: Math.round(followedBox.y + followedBox.height / 2) };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [followFinger] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(notebook).toHaveCount(0);
    await expect(page.locator('.minimal-branch-title')).toHaveText('Calendar');

    await page.getByRole('button', { name: 'Лист текущей недели' }).click();
    await expect(paper).toBeVisible();
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force: 0.3 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 120, y: y + 10, button: 'left', buttons: 1, pointerType: 'pen', force: 0.8 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 120, y: y + 10, button: 'left', clickCount: 1, pointerType: 'pen' });
    await expect(undo).toBeEnabled();
  } finally {
    await context.close();
  }
});

test('weekly notebook leaves a gap between Pencil strokes during preview and after reload', async ({ page }) => {
  await page.goto('/?db=notebook-ink-gap&empty');
  const open = page.getByRole('button', { name: 'Лист текущей недели' });
  await open.click();
  const paper = page.locator('.notebook-active');
  const tile = page.locator('.notebook-tile').first();
  const pixel = (layer: typeof paper, x: number) => layer.evaluate((canvas: HTMLCanvasElement, x) => {
    const scale = canvas.width / canvas.clientWidth;
    return canvas.getContext('2d')!.getImageData(Math.round(x * scale), Math.round(80 * scale), 1, 1).data[3];
  }, x);
  const send = (type: string, x: number, buttons: number, forecast?: number) => paper.evaluate(
    (canvas: HTMLCanvasElement, { type, x, buttons, forecast }) => {
      // These deliberately malformed samples cannot be sent by CDP.
      canvas.setPointerCapture = () => {};
      const rect = canvas.getBoundingClientRect();
      const point = (at: number) => ({ pointerId: 7, pointerType: 'pen', pressure: 0.6,
        buttons, clientX: rect.left + at, clientY: rect.top + 80, bubbles: true });
      const event = new PointerEvent(type, point(x));
      if (forecast !== undefined) {
        const prediction = new PointerEvent(type, point(forecast));
        Object.defineProperty(prediction, 'timeStamp', { value: event.timeStamp + 8 });
        Object.defineProperty(event, 'getPredictedEvents', {
          value: () => [prediction],
        });
      }
      canvas.dispatchEvent(event);
    }, { type, x, buttons, forecast });

  await send('pointerdown', 70, 1);
  await send('pointermove', 82, 1, 96);
  await expect.poll(() => pixel(paper, 86)).toBeGreaterThan(0);
  await send('pointermove', 84, 1, 280);
  await expect.poll(() => pixel(paper, 74)).toBeGreaterThan(0);
  await expect.poll(() => pixel(paper, 86)).toBe(0);
  expect(await pixel(paper, 130)).toBe(0);
  await send('pointerup', 280, 0);
  await send('pointerdown', 280, 1);
  await send('pointermove', 296, 1);
  await send('pointerup', 296, 0);

  const checkInk = async () => {
    await expect.poll(() => pixel(tile, 74)).toBeGreaterThan(0);
    expect(await pixel(tile, 83)).toBeGreaterThan(0);
    await expect.poll(() => pixel(tile, 284)).toBeGreaterThan(0);
    expect(await pixel(tile, 130)).toBe(0);
  };
  await checkInk();
  await page.reload();
  await expect(paper).toBeVisible();
  await checkInk();
});

test('weekly notebook rejects palm contact and pairs of touches around Pencil strokes', async ({ page }) => {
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
  const drag = async (radius: number, paired = true) => {
    const contacts = [{ id: 1, x, y, radiusX: radius, radiusY: radius }];
    if (paired) contacts.push({ id: 2, x: x + 65, y, radiusX: 3, radiusY: 3 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: contacts });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: contacts.map((contact) => ({ ...contact, y: y - 80 })) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const top = () => page.locator('.notebook-scroll').evaluate((el) => Number(el.dataset.panY));
  const initial = await top();
  await drag(24, false);
  expect(await top()).toBe(initial);

  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen' });
  await drag(24);
  expect(await top()).toBe(initial);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, pointerType: 'pen' });
  await drag(3);
  expect(await top()).toBe(initial);
  await expect.poll(async () => { await drag(3); return top(); }).toBeGreaterThan(initial);
});

test('weekly notebook preserves Pencil strokes across Safari cancel, missing down/up, and zero-buttons coalesced events', async ({ page }) => {
  await page.goto('/?db=notebook-safari-resilience&empty');
  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  const paper = page.locator('.notebook-active');
  const tile = page.locator('.notebook-tile').first();
  await expect(paper).toBeVisible();

  const pixel = (x: number, y: number) => tile.evaluate((canvas: HTMLCanvasElement, pos) => {
    const scale = canvas.width / canvas.clientWidth;
    return canvas.getContext('2d')!.getImageData(Math.round(pos.x * scale), Math.round(pos.y * scale), 1, 1).data[3];
  }, { x, y });

  await paper.evaluate((canvas: HTMLCanvasElement) => {
    canvas.setPointerCapture = () => {};
    const rect = canvas.getBoundingClientRect();
    const fire = (type: string, id: number, x: number, y: number, opts: Partial<PointerEventInit> = {}, coalesced?: [number, number][]) => {
      const event = new PointerEvent(type, {
        pointerId: id, pointerType: 'pen', pressure: 0.6, buttons: 0,
        clientX: rect.left + x, clientY: rect.top + y, bubbles: true, ...opts,
      });
      if (coalesced) {
        const list = coalesced.map(([cx, cy], i) => {
          const sub = new PointerEvent(type, {
            pointerId: 0, pointerType: 'pen', pressure: 0.6, buttons: 0,
            clientX: rect.left + cx, clientY: rect.top + cy,
          });
          Object.defineProperty(sub, 'timeStamp', { value: event.timeStamp + i });
          return sub;
        });
        Object.defineProperty(event, 'getCoalescedEvents', { value: () => list });
      }
      canvas.dispatchEvent(event);
    };

    // 1. Stroke with zero-buttons coalesced events terminated by pointercancel (must still save).
    fire('pointerdown', 11, 70, 60, { buttons: 1 });
    fire('pointermove', 11, 120, 60, { buttons: 0 }, [[95, 60], [120, 60]]);
    fire('pointercancel', 11, 120, 60);

    // 2. Stroke missing pointerup followed immediately by a new stroke (both must save).
    fire('pointerdown', 12, 70, 100, { buttons: 1 });
    fire('pointermove', 12, 120, 100, { buttons: 1 });
    fire('pointerdown', 13, 70, 140, { buttons: 1 });
    fire('pointermove', 13, 120, 140, { buttons: 1 });
    fire('pointerup', 13, 120, 140);

    // 3. Stroke missing pointerdown (starts directly on pointermove with pressure > 0).
    fire('pointermove', 14, 70, 180, { buttons: 0, pressure: 0.5 });
    fire('pointermove', 14, 120, 180, { buttons: 0, pressure: 0.5 });
    fire('pointerup', 14, 120, 180);
  });

  await expect.poll(() => pixel(95, 60)).toBeGreaterThan(0);
  await expect.poll(() => pixel(95, 100)).toBeGreaterThan(0);
  await expect.poll(() => pixel(95, 140)).toBeGreaterThan(0);
  await expect.poll(() => pixel(95, 180)).toBeGreaterThan(0);
});

test('middle-click and Ctrl/Cmd+click on a bullet open it in a background tab at the end', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?demo');

  const tabs = page.locator('.minimal-tab-item');
  await expect(tabs).toHaveCount(1);

  const firstBullet = page.locator('.row', { hasText: 'Том первый' }).first().locator('.bullet');
  await firstBullet.click({ button: 'middle' });
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(0)).toHaveClass(/active/);
  await expect(tabs.nth(1).locator('.minimal-tab-title')).toHaveText('Том первый');

  const secondBullet = page.locator('.row', { hasText: 'Часть первая' }).first().locator('.bullet');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await secondBullet.click({ modifiers: [mod] });
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(0)).toHaveClass(/active/);
  await expect(tabs.nth(2).locator('.minimal-tab-title')).toHaveText('Часть первая');
});

test('tab widths stay stable when switching active tab on desktop and narrow viewports', async ({ page }) => {
  for (const size of [{ width: 1280, height: 800 }, { width: 420, height: 800 }]) {
    await page.setViewportSize(size);
    await page.goto('/?demo');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const tabs = page.locator('.minimal-tab-item');
    await page.locator('.row', { hasText: 'Том первый' }).first().locator('.bullet').click({ button: 'middle' });
    await page.locator('.row', { hasText: 'Часть первая' }).first().locator('.bullet').click({ button: 'middle' });
    await expect(tabs).toHaveCount(3);

    const measure = () => tabs.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
    const before = await measure();
    await tabs.nth(1).locator('.minimal-tab-main').click();
    await expect(tabs.nth(1)).toHaveClass(/active/);
    const afterFirst = await measure();
    await tabs.nth(2).locator('.minimal-tab-main').click();
    await expect(tabs.nth(2)).toHaveClass(/active/);
    const afterSecond = await measure();

    for (let i = 0; i < before.length; i++) {
      expect(Math.abs(afterFirst[i] - before[i])).toBeLessThanOrEqual(0.5);
      expect(Math.abs(afterSecond[i] - before[i])).toBeLessThanOrEqual(0.5);
    }
  }
});

test('weekly notebook TOC opens under its button, passes through bar clicks, swallows canvas click, and preserves camera across tab switches', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?db=notebook-toc-camera&empty');

  await page.locator('.row .text').click();
  await page.keyboard.type('Alpha note');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  const notebook = page.getByRole('region', { name: 'Лист недели' });
  await expect(notebook).toBeVisible();
  const scroller = notebook.locator('.notebook-scroll');

  // Scroll the canvas down and verify camera persists across switching tabs.
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + 320, box.y + 240);
  await page.mouse.wheel(40, 260);
  await expect.poll(async () => Number(await scroller.getAttribute('data-pan-y'))).toBeGreaterThan(200);
  const savedPanX = Number(await scroller.getAttribute('data-pan-x'));
  const savedPanY = Number(await scroller.getAttribute('data-pan-y'));

  await page.locator('.minimal-tab-item').first().locator('.minimal-tab-main').click();
  await expect(notebook).toBeHidden();
  await page.locator('.minimal-tab-item').nth(1).locator('.minimal-tab-main').click();
  await expect(notebook).toBeVisible();
  await expect.poll(async () => Number(await scroller.getAttribute('data-pan-y'))).toBe(savedPanY);
  await expect.poll(async () => Number(await scroller.getAttribute('data-pan-x'))).toBe(savedPanX);

  // Place a portal so the TOC button appears.
  await notebook.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await page.mouse.click(box.x + 40, box.y + 120);
  const pickInput = page.locator('.omnibox-input');
  await expect(pickInput).toBeVisible();
  await pickInput.fill('Alpha');
  await page.locator('.omnibox-item', { hasText: 'Alpha note' }).first().click();

  const tocBtn = notebook.getByRole('button', { name: 'Оглавление листа' });
  await expect(tocBtn).toBeVisible();
  await tocBtn.click();

  const popover = page.locator('.notebook-toc-popover');
  await expect(popover).toBeVisible();
  const btnRect = (await tocBtn.boundingBox())!;
  const popRect = (await popover.boundingBox())!;
  expect(popRect.y).toBeGreaterThanOrEqual(btnRect.y + btnRect.height);

  // Clicking on the canvas closes TOC without drawing a stroke.
  await page.mouse.click(box.x + 360, box.y + 300);
  await expect(popover).toBeHidden();
  await expect(notebook.locator('.notebook-tile')).toHaveCount(0);

  // Reopen TOC and click a toolbar button: TOC closes and the button action fires immediately.
  await tocBtn.click();
  await expect(popover).toBeVisible();
  const portalTool = notebook.getByRole('button', { name: 'Поставить портал на полях' });
  await portalTool.click();
  await expect(popover).toBeHidden();
  await expect(portalTool).toHaveAttribute('aria-pressed', 'true');
});
