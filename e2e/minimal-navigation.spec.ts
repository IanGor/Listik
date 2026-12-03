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
