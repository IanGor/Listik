import { expect, test } from '@playwright/test';

test.describe('minimal navigation tree and editor level toggle', () => {
  test('shows all nodes, keeps tree folds independent from editor, supports locate and collapse-all', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?demo');

    const nav = page.locator('.minimal-nav');
    const items = nav.locator('.minimal-nav-row');
    const locateBtn = nav.locator('[data-action="minimal.nav.locate"]');
    const collapseAllBtn = nav.locator('[data-action="minimal.nav.collapseAll"]');

    await expect(nav).toBeVisible();
    // No redundant close button or "Дерево" heading inside the sidebar.
    await expect(nav.locator('[data-action="minimal.nav.close"]')).toHaveCount(0);
    await expect(nav.locator('.minimal-nav-title')).toHaveCount(0);
    // Demo doc: "Том первый" (branch) and "Том второй" (leaf) — both show in the tree.
    await expect(items.locator('.minimal-nav-label')).toHaveText(['Главная', 'Том первый', 'Том второй']);
    await expect(locateBtn).toBeDisabled();
    await expect(collapseAllBtn).toBeDisabled();

    // Expand "Том первый" in tree — both "Часть первая" (with chevron for its leaves) and leaf "Часть вторая" appear.
    await items.nth(1).locator('.minimal-nav-chev').click();
    await expect(items.locator('.minimal-nav-label')).toHaveText(['Главная', 'Том первый', 'Часть первая', 'Часть вторая', 'Том второй']);
    await expect(items.nth(2).locator('.minimal-nav-chev')).toHaveCount(1);
    await expect(items.nth(3).locator('.minimal-nav-chev')).toHaveCount(0);
    await expect(collapseAllBtn).toBeEnabled();

    // Navigate to "Часть первая" via tree click.
    await items.nth(2).click();
    await expect(page.locator('.crumb.current')).toHaveText('Часть первая');
    await expect(items.nth(2)).toHaveClass(/active/);
    await expect(locateBtn).toBeEnabled();

    // Collapse all in tree — editor stays zoomed into "Часть первая" with its 2 rows intact.
    await collapseAllBtn.click();
    await expect(items.locator('.minimal-nav-label')).toHaveText(['Главная', 'Том первый', 'Том второй']);
    await expect(page.locator('.crumb.current')).toHaveText('Часть первая');
    await expect(page.locator('.row')).toHaveCount(2);
    await expect(collapseAllBtn).toBeDisabled();

    // Locate current branch — expands path back to "Часть первая".
    await locateBtn.click();
    await expect(items.locator('.minimal-nav-label')).toHaveText(['Главная', 'Том первый', 'Часть первая', 'Часть вторая', 'Том второй']);
    await expect(items.nth(2)).toHaveClass(/active/);
    await expect(collapseAllBtn).toBeEnabled();

    // Hide and reopen tree via header toggle; topbar buttons stay in place and preference persists across reload.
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

  test('editor level toggle folds and unfolds first level independently of tree', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?demo');

    const nav = page.locator('.minimal-nav');
    const levelToggle = page.locator('[data-action="ZoomHeader.3"]');
    const rows = page.locator('.row');

    // Expand tree branch first to verify editor level toggle does not touch tree folds.
    await nav.locator('.minimal-nav-chev').first().click();
    await expect(nav.locator('.minimal-nav-row')).toHaveCount(5);

    // Demo starts fully expanded: 6 visible rows.
    await expect(rows).toHaveCount(6);
    await expect(levelToggle).toBeEnabled();

    // Fold first level in editor.
    await levelToggle.click();
    await expect(rows).toHaveCount(2);
    // Tree stays expanded independently.
    await expect(nav.locator('.minimal-nav-row')).toHaveCount(5);

    // Unfold first level in editor.
    await levelToggle.click();
    await expect(rows).toHaveCount(6);

    // Leaf-only branch hides the level toggle so the header stays uncluttered.
    await nav.locator('.minimal-nav-row', { hasText: 'Часть первая' }).click();
    await expect(levelToggle).toHaveCount(0);
  });

  test('narrow screen starts closed, opens as overlay drawer and closes on navigation or Escape', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.goto('/?demo');

    const nav = page.locator('.minimal-nav');
    const navToggle = page.locator('[data-action="minimal.nav.toggle"]');

    await expect(nav).toBeHidden();
    await navToggle.click();
    await expect(nav).toBeVisible();
    await expect(nav).toHaveClass(/overlay/);

    // Escape closes overlay drawer.
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();

    // Opening and clicking a branch zooms and closes drawer.
    await navToggle.click();
    await expect(nav).toBeVisible();
    await nav.locator('.minimal-nav-row', { hasText: 'Том первый' }).click();
    await expect(page.locator('.crumb.current')).toHaveText('Том первый');
    await expect(nav).toBeHidden();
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
    // Calendar nodes show raw names as written (e.g. @y26, @d15 ...) in both crumbs and sidebar tree, including empty days.
    const nav = page.locator('.minimal-nav');
    await expect(page.locator('.crumbbar .crumb', { hasText: /^@y\d{2}$/ })).toHaveCount(1);
    await expect(page.locator('.crumb.current')).toContainText('@d15');
    await expect(nav.locator('.minimal-nav-label', { hasText: /^@y\d{2}$/ })).toHaveCount(1);
    // Sibling untouched days (empty leaves) also appear in the expanded week in the tree.
    await expect(nav.locator('.minimal-nav-label', { hasText: /@d\d{2}/ }).count()).resolves.toBeGreaterThan(1);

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
