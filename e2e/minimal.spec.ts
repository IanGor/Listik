import { expect, test, type Page } from '@playwright/test';
import pkg from '../package.json' with { type: 'json' };

const menu = 'Меню документа';

test('default view, empty branch, keyboard and menu items', async ({ page }) => {
  await page.goto('/?db=e2e-minimal&empty');
  const rows = page.locator('.row');
  const editor = page.locator('.row .text[contenteditable]');
  const home = page.getByRole('button', { name: /Главная|На главную/i });
  const openMenu = () => page.getByRole('button', { name: menu }).first().click();
  await expect(home).toBeVisible();
  await expect(home.locator('svg')).toBeVisible();
  await expect(page.locator('.navigation-sidebar, .workspace-heading, .add')).toHaveCount(0);

  await rows.first().locator('.text').click();
  await editor.fill('Ветка');
  await rows.first().locator('.bullet').click();
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Ветка');
  await expect(page.locator('.minimal-branch-title')).toHaveText('Ветка');
  await expect(rows).toHaveCount(0);
  const addBtn = page.getByRole('button', { name: 'Добавить пункт' });
  await expect(addBtn).toBeVisible();
  await addBtn.click();
  await expect(addBtn).toBeVisible();
  await expect(editor).toBeFocused();
  await editor.fill('Первый пункт');
  // Clicking the quiet + below the last row adds a new row directly.
  await addBtn.click();
  await expect(rows).toHaveCount(2);
  await expect(editor).toBeFocused();
  await editor.press('Backspace');
  await expect(rows).toHaveCount(1);

  // Clicking the parent heading edits it in place and syncs the selected tab.
  await page.locator('.minimal-branch-title').click();
  const titleEdit = page.getByRole('textbox', { name: 'Заголовок ветки' });
  await expect(titleEdit).toBeFocused();
  await titleEdit.fill('Ветка');
  await titleEdit.press('Enter');
  await expect(page.locator('.minimal-branch-title')).toHaveText('Ветка');
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Ветка');
  await page.keyboard.press('Control+k');
  await expect(page.locator('.goto-input')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Поиск и переход' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Поиск и переход' })).toHaveCount(0);
  await rows.first().locator('.text').click({ button: 'right' });
  await expect(page.locator('.row-menu')).toHaveCount(0);

  await openMenu();
  await expect(page.getByRole('menuitem')).toContainText(['Записать в Inbox', 'Прикрепить файл…', 'Google Диск…', 'Резервные копии…', 'Экспорт ветки в HTML', 'Корзина', 'Синхронизация…']);
  await expect(page.getByRole('menuitemcheckbox', { name: /Скрыть выполненные/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /прежнем/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('.navigation-sidebar')).toHaveCount(0);
  await expect(page.locator('.minimal-tab-item.active .minimal-tab-title')).toHaveText('Ветка');
  await expect(rows.first()).toContainText('Первый пункт');
  await home.click();
  await expect(rows.first()).toContainText('Ветка');
  await rows.first().getByRole('button', { name: 'Свернуть пункт' }).click();
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole('button', { name: 'Развернуть пункт' }).click();
  await expect(rows).toHaveCount(2);
});

test('minimal header keeps Home and breadcrumbs left and the menu right', async ({ page }) => {
  await page.goto('/?demo');
  const open = page.getByRole('button', { name: 'Открыть пункт' }).first();
  await open.click();
  await open.click();
  const breadcrumbs = page.getByRole('navigation', { name: 'Путь' });
  const path = breadcrumbs.getByRole('button');
  await expect(path).toHaveCount(2);
  const navToggle = page.getByRole('button', { name: /боковую панель/i });
  const trigger = page.getByRole('button', { name: menu });

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const [toggleBox, navBox, current, box] = await Promise.all([
      navToggle.boundingBox(),
      breadcrumbs.boundingBox(),
      path.last().boundingBox(),
      trigger.boundingBox(),
    ]);
    expect(toggleBox!.x).toBeGreaterThanOrEqual(4);
    expect(navBox!.x).toBeGreaterThanOrEqual(toggleBox!.x + toggleBox!.width);
    expect(current!.x + current!.width).toBeLessThanOrEqual(box!.x + 1);
    expect(width - box!.x - box!.width).toBeGreaterThanOrEqual(4);
    expect(width - box!.x - box!.width).toBeLessThanOrEqual(16);
  }

  await page.setViewportSize({ width: 240, height: 640 });
  const scrollLeft = () => breadcrumbs.evaluate((el) => el.scrollLeft);
  await expect.poll(scrollLeft).toBeGreaterThan(0);
  const end = await scrollLeft();
  await breadcrumbs.hover();
  await page.mouse.wheel(0, -300);
  await expect.poll(scrollLeft).toBeLessThan(end);
});

test('minimal header menu rests as dots and keeps hover and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 18, right: 24 } });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?db=minimal-menu-header&empty');
  const home = page.getByRole('button', { name: 'Главная', exact: true });
  const trigger = page.getByRole('button', { name: menu });
  await expect(trigger.locator('svg circle')).toHaveCount(3);
  await expect(trigger).toHaveText('');
  await expect(trigger).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(trigger).toHaveCSS('border-style', 'none');

  await home.hover();
  await expect(home).toHaveCSS('background-color', 'rgb(227, 229, 225)');
  await trigger.hover();
  await expect(trigger).toHaveCSS('background-color', 'rgb(227, 229, 225)');
  const radius = await home.evaluate((el) => getComputedStyle(el).borderRadius);
  await expect(trigger).toHaveCSS('border-radius', radius);
  const [homeBox, triggerBox] = await Promise.all([home.boundingBox(), trigger.boundingBox()]);
  expect(triggerBox!.width).toBe(homeBox!.width);
  expect(triggerBox!.height).toBe(homeBox!.height);

  const navToggle = page.getByRole('button', { name: /боковую панель/i });
  const searchBtn = page.getByRole('button', { name: 'Поиск и переход' });
  await page.mouse.move(140, 160);
  await page.keyboard.press('Tab');
  await expect(navToggle).toBeFocused();
  await expect(navToggle).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(home).toBeFocused();
  await expect(home).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(searchBtn).toBeFocused();
  await expect(searchBtn).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveCSS('outline-style', 'solid');
  await expect(trigger).toHaveCSS('outline-width', '2px');
  await page.keyboard.press('Enter');
  const popup = page.getByRole('menu');
  await expect(popup.getByRole('menuitem').first()).toBeFocused();
  await expect(popup.getByText(`Версия ${pkg.version}`, { exact: true })).toBeVisible();
  const box = (await popup.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(18);
  expect(box.x + box.width).toBeLessThanOrEqual(320 - 24);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('iPad fullscreen restores the leading button while windows keep the controls slot', async ({ page }) => {
  await page.setViewportSize({ width: 1376, height: 1032 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 18, right: 24 } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
    Object.defineProperty(navigator, 'standalone', { value: true });
    Object.defineProperty(screen, 'width', { configurable: true, value: 1376 });
    Object.defineProperty(screen, 'height', { configurable: true, value: 1032 });
  });
  await page.goto('/?demo');
  const navToggle = page.getByRole('button', { name: /боковую панель/i });
  const home = page.getByRole('button', { name: 'Главная', exact: true });
  const trigger = page.getByRole('button', { name: menu });
  const fullScreenToggle = (await navToggle.boundingBox())!;
  const fullScreen = (await home.boundingBox())!;
  expect(fullScreenToggle.x).toBe(18 + 6);

  await page.setViewportSize({ width: 600, height: 800 });
  await expect.poll(async () => (await home.boundingBox())?.x).toBeCloseTo(fullScreen.x + 76, 0);
  expect((await navToggle.boundingBox())!.x).toBe(fullScreenToggle.x + 76);
  // Even when iPadOS reports screen dimensions equal to the resized window, the controls inset stays active.
  await page.evaluate(() => {
    Object.defineProperty(screen, 'width', { configurable: true, value: 600 });
    Object.defineProperty(screen, 'height', { configurable: true, value: 800 });
    window.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => (await navToggle.boundingBox())?.x).toBe(fullScreenToggle.x + 76);
  await page.evaluate(() => {
    Object.defineProperty(screen, 'width', { configurable: true, value: 1376 });
    Object.defineProperty(screen, 'height', { configurable: true, value: 1032 });
  });
  const windowed = (await home.boundingBox())!;
  expect(windowed.y + windowed.height).toBeLessThanOrEqual(52);
  const menuBox = (await trigger.boundingBox())!;
  expect(600 - menuBox.x - menuBox.width).toBeGreaterThanOrEqual(24 + 4);
  expect(600 - menuBox.x - menuBox.width).toBeLessThanOrEqual(24 + 16);
  await page.getByRole('button', { name: 'Открыть пункт' }).first().click();
  await expect(home).not.toHaveAttribute('aria-current', 'page');
  await home.click();
  await expect(home).toHaveAttribute('aria-current', 'page');

  for (const viewport of [{ width: 1376, height: 972 }, { width: 1032, height: 1376 }, { width: 1376, height: 1032 }]) {
    await page.setViewportSize(viewport);
    expect((await navToggle.boundingBox())!.x).toBeLessThanOrEqual(18 + 16);
  }
  await expect.poll(() => home.boundingBox()).toEqual(fullScreen);
  // A nearly full-size window is still a window; do not use a 100px width tolerance.
  await page.setViewportSize({ width: 1330, height: 972 });
  await expect.poll(async () => (await navToggle.boundingBox())!.x).toBeGreaterThanOrEqual(18 + 76 + 4);
  // Explicit fullscreen signals also work when reported dimensions are smaller.
  await page.evaluate(() => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.documentElement });
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  await expect.poll(async () => (await navToggle.boundingBox())!.x).toBeLessThanOrEqual(18 + 16);
  await page.evaluate(() => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  await expect.poll(async () => (await navToggle.boundingBox())!.x).toBeGreaterThanOrEqual(18 + 76 + 4);
  // Simulated OS exclusion zone: the sidebar button must remain clickable beside it.
  await page.evaluate(() => {
    const pill = document.createElement('div');
    pill.style.cssText = 'position:fixed;left:18px;top:12px;width:64px;height:28px;border-radius:20px;background:#888;z-index:99999';
    pill.setAttribute('aria-label', 'Simulated iPad window controls');
    document.body.append(pill);
  });
  await navToggle.click();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator('.minimal-topbar').screenshot({ path: `test-results/ipad-controls-${colorScheme}.png` });
  }
  await page.evaluate(() => document.querySelector('[aria-label="Simulated iPad window controls"]')?.remove());
  await page.setViewportSize({ width: 1376, height: 1032 });
  await expect.poll(async () => (await navToggle.boundingBox())!.x).toBeLessThanOrEqual(18 + 16);
  await page.locator('.row .text').first().click();
  await page.setViewportSize({ width: 1376, height: 700 });
  expect((await navToggle.boundingBox())!.x).toBeLessThanOrEqual(18 + 16);
  await page.setViewportSize({ width: 1376, height: 1032 });
  await page.keyboard.press('Escape');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator('.minimal-topbar').screenshot({ path: `test-results/ipad-fullscreen-${colorScheme}.png` });
  }
});

test('mobile branch title appears once and expands from the selected tab', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?db=minimal-current-crumb&empty');
  const row = page.locator('.row').first();
  const title = 'Подробное название';
  await row.locator('.text').click();
  await row.locator('.text[contenteditable]').fill(title);
  await row.getByRole('button', { name: 'Открыть пункт' }).click();

  const nav = page.getByRole('navigation', { name: 'Путь' });
  await expect(nav.getByRole('button')).toHaveCount(1);
  const tab = page.getByRole('tab', { selected: true });
  await expect(tab).toHaveText(title);
  await expect(page.locator('.minimal-branch-title')).toBeHidden();
  await tab.press('Enter');
  await expect(page.locator('.minimal-branch-title')).toHaveText(title);
  await tab.press('Space');
  await expect(page.locator('.minimal-branch-title')).toBeHidden();
  await page.getByRole('button', { name: 'Главная', exact: true }).click();
  await expect(row).toContainText(title);
});

test('branch heading stays pinned while scrolling its rows', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/?db=minimal-pinned-head&empty');
  const firstRow = page.locator('.row').first();
  await firstRow.locator('.text').click();
  await firstRow.locator('.text[contenteditable]').fill('Длинная ветка');
  await firstRow.getByRole('button', { name: 'Открыть пункт' }).click();
  const head = page.locator('.minimal-branch-head');
  await expect(head).toBeVisible();
  await page.locator('.minimal-empty-add').click();
  for (let i = 1; i <= 30; i++) {
    await page.keyboard.type(`Строка ${i}`);
    if (i < 30) await page.keyboard.press('Enter');
  }
  await page.keyboard.press('Escape');
  const before = (await head.boundingBox())!;
  const scrolled = await page.locator('.scroller').evaluate((el) => {
    el.scrollTop = 300;
    return el.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(100);
  const after = (await head.boundingBox())!;
  expect(after.y).toBe(before.y);
});

// Read the rendered gutter one pixel row at a time so a gap at a row boundary
// is detectable even when the styles on both sides look right in isolation.
async function gutterPixels(page: Page, x: number) {
  const png = await page.screenshot({ clip: { x, y: 0, width: 18, height: 300 } });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    const stride = image.width * 4;
    return Array.from({ length: image.height }, (_, y) => pixels.slice(y * stride, (y + 1) * stride).join());
  }, png.toString('base64'));
}

for (const touch of [false, true]) {
  test.describe(touch ? 'touch guides' : 'mouse guides', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: touch, isMobile: touch });

    test('an expanded branch keeps the start of its guide when its parent wraps', async ({ page }) => {
      await page.goto('/?db=minimal-wrapped-guide&empty');
      const rows = page.locator('.row');
      const editor = rows.locator('.text[contenteditable]');
      const parent = rows.first();
      const child = rows.nth(1);
      const parentText = parent.locator('.text');
      if (touch) await parentText.tap();
      else await parentText.click();
      await editor.press('Enter');
      await editor.fill('Дочерний пункт');
      await editor.press('Tab');
      await editor.press('End');
      await editor.press('Enter');
      await editor.press('Shift+Tab');
      await editor.press('Escape');
      await expect(rows.locator('.text')).toHaveText(['', 'Дочерний пункт', '']);
      await expect(child).toHaveAttribute('data-depth', '1');
      await expect(rows.last()).toHaveAttribute('data-depth', '0');

      const empty = (await parent.boundingBox())!;
      if (touch) expect(empty.height).toBe(30);
      const x = Math.floor(empty.x);
      const start = Math.round(empty.y + empty.height);
      const initial = await gutterPixels(page, x);
      const blank = initial[start - 2];
      const guide = initial[start + 4];
      expect(guide).not.toBe(blank);
      expect(initial[start - 1]).toBe(blank);
      expect(initial[start]).toBe(guide);

      if (touch) await parentText.tap();
      else await parentText.click();
      await editor.fill('Длинная строка с переносом '.repeat(5).trimEnd());
      await editor.press('Escape');
      const wrapped = (await parent.boundingBox())!;
      expect(wrapped.height).toBeGreaterThan(empty.height);
      const descendant = (await child.boundingBox())!;
      const end = Math.round(descendant.y + descendant.height);
      const expanded = await gutterPixels(page, x);
      expect(expanded[start - 1]).toBe(blank);
      expect(expanded.slice(start, end).findIndex((pixel) => pixel !== guide)).toBe(-1);
      expect(expanded[end + 2]).toBe(blank);

      const fold = parent.getByRole('button', { name: 'Свернуть пункт' });
      if (touch) await fold.tap();
      else await fold.click();
      await expect(rows).toHaveCount(2);
      const collapsed = await gutterPixels(page, x);
      expect(collapsed.slice(start, Math.round(wrapped.y + wrapped.height)).every((pixel) => pixel === blank)).toBe(true);
    });
  });
}

test.describe('touch', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

  test('the bullet and its collapsed halo clear the first symbol on a phone', async ({ page }) => {
    await page.goto('/?db=e2e-mobile-bullet&empty');
    const row = page.locator('.row').first();
    await row.locator('.text').tap();
    const editor = page.locator('.row .text[contenteditable]');
    await editor.fill('📥 Inbox');
    await editor.press('End');
    await editor.press('Enter');
    await editor.fill('Вложенный пункт');
    await editor.press('Tab');

    const bullet = row.getByRole('button', { name: 'Открыть пункт' });
    const text = row.locator('.text');
    const expectGap = async (pseudo: '::before' | '::after') => {
      const bulletRight = await bullet.evaluate((element, part) => {
        const style = getComputedStyle(element, part);
        return element.getBoundingClientRect().left + parseFloat(style.left) + parseFloat(style.width) / 2;
      }, pseudo);
      expect((await text.boundingBox())!.x - bulletRight).toBeGreaterThanOrEqual(4);
    };

    await expectGap('::after');
    await row.getByRole('button', { name: 'Свернуть пункт' }).tap();
    await expect(bullet).toHaveClass(/collapsed/);
    await expectGap('::before');
  });

  test('a tap in an empty branch creates and focuses one row', async ({ page }) => {
    await page.goto('/?demo');
    await page.locator('.row .bullet').last().tap();
    await expect(page.locator('.row')).toHaveCount(0);
    await page.locator('.scroller').tap({ position: { x: 30, y: 80 } });
    await expect(page.locator('.row')).toHaveCount(1);
    await expect(page.locator('.row .text[contenteditable]')).toBeFocused();
    await expect(page.locator('.editbar, .row-menu, .navigation-sidebar')).toHaveCount(0);
  });
});

test('fresh document starts with Inbox and Calendar only (no PARA)', async ({ page }) => {
  await page.goto('/?db=e2e-minimal-fresh');
  const texts = page.locator('.row .text');
  await expect(texts).toHaveText(['📥 Inbox', 'Calendar']);
});

test('the calm palette follows system appearance and preserves quiet editing focus', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?db=minimal-calm-theme&empty');
  const viewport = page.locator('meta[name="viewport"]');
  await expect(viewport).toHaveAttribute('content', /viewport-fit=cover/);
  const row = page.locator('.row').first();
  await row.locator('.text').click();
  const editor = row.locator('.text[contenteditable]');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(editor).toHaveCSS('box-shadow', 'none');
  await expect(editor).toHaveCSS('border-bottom-style', 'none');
  const bulletColor = await row.locator('.bullet').evaluate((el) => getComputedStyle(el, '::after').backgroundColor);
  expect(bulletColor).toBe('rgb(87, 90, 85)');

  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 251, 249)');
  await editor.press('Control+l');
  const checkbox = row.getByRole('checkbox');
  await checkbox.click();
  const tick = checkbox.locator('svg');
  await expect(tick).toHaveCSS('stroke', 'rgb(247, 245, 240)');

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(27, 29, 30)');
  await expect(tick).toHaveCSS('stroke', 'rgb(31, 30, 28)');
  await expect.poll(() => row.locator('.bullet').evaluate((el) => getComputedStyle(el, '::after').backgroundColor)).toBe('rgb(167, 175, 173)');
});

test.describe('appearance', () => {
  test.use({ hasTouch: true, viewport: { width: 1180, height: 780 } });

  test('system and explicit themes persist and repaint the open weekly sheet', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/?db=appearance&empty');
    const trigger = page.getByRole('button', { name: menu });
    const option = (name: string) => page.getByRole('menuitemradio', { name });
    const chrome = page.locator('meta[name="theme-color"]');
    const outline = page.locator('.minimal-outline');
    await trigger.tap();
    await expect(option('Авто')).toBeChecked();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(outline).toHaveCSS('background-color', 'rgb(27, 29, 30)');
    await option('Светлая').press('Space');
    await expect(option('Светлая')).toBeChecked();
    await page.reload();
    await expect(outline).toHaveCSS('background-color', 'rgb(250, 251, 249)');
    await expect(chrome).toHaveAttribute('content', '#edeeeb');
    await expect(page.getByRole('tab')).toHaveCount(1);
    await page.locator('.minimal-tab-add:visible').tap();
    await page.locator('.minimal-tab-add:visible').tap();
    await page.locator('.notebook-header-toggle').tap();
    const paper = page.locator('.notebook-active');
    const box = (await paper.boundingBox())!;
    await page.mouse.click(box.x + 180, box.y + 120);
    const red = () => page.locator('.notebook-tile[data-tile="0:0"]').evaluate((tile: HTMLCanvasElement) => {
      const scale = tile.width / tile.clientWidth;
      const pixel = tile.getContext('2d')!.getImageData(180 * scale, 120 * scale, 1, 1).data;
      return pixel[3] ? pixel[0] : -1;
    });
    await expect.poll(red).toBeGreaterThan(0);
    expect(await red()).toBeLessThan(100);
    await trigger.tap();
    await option('Тёмная').tap();
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(chrome).toHaveAttribute('content', '#2b2e2f');
    await expect.poll(red).toBeGreaterThan(160);
    await option('Авто').click();
    await expect.poll(red).toBeLessThan(100);
    await page.keyboard.press('Escape');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(red).toBeGreaterThan(160);
    const toggle = page.getByRole('button', { name: /боковую панель/i });
    await toggle.tap();
    await expect(paper).toBeVisible();
    await toggle.tap();
    await page.setViewportSize({ width: 375, height: 660 });
    await expect(page.getByRole('tab', { selected: true })).toBeInViewport({ ratio: 0.95 });
    await expect(paper).toBeVisible();
  });
});

test('calendar Today, sidebar toggle, tabbar New Tab and nav history buttons work cleanly', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?db=flat-buttons&empty');

  const navToggle = page.getByRole('button', { name: /боковую панель/i });
  const todayBtn = page.locator('.minimal-cal-today');
  await expect(navToggle).toBeVisible();
  if ((await navToggle.getAttribute('aria-expanded')) === 'false') await navToggle.click();
  await expect(navToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(navToggle).toHaveCSS('box-shadow', 'none');
  await expect(todayBtn).toBeVisible();
  await expect(todayBtn).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(todayBtn).toHaveCSS('box-shadow', 'none');

  const backBtn = page.locator('[data-action="minimal.nav.back"]');
  const forwardBtn = page.locator('[data-action="minimal.nav.forward"]');
  await expect(backBtn).toBeVisible();
  await expect(forwardBtn).toBeVisible();
  await expect(backBtn).toBeDisabled();
  await expect(forwardBtn).toBeDisabled();

  // Put cursor in a root row, zoom into Today, then step back and forward with cursor restore.
  const firstText = page.locator('.row .text').first();
  await firstText.click();
  await page.keyboard.type('Заметка');
  await todayBtn.click();
  await expect(page.locator('.minimal-cal-day.is-today.is-active')).toBeVisible();
  await expect(backBtn).toBeEnabled();
  await expect(forwardBtn).toBeDisabled();
  await backBtn.click();
  await expect(page.locator('.row .text').first()).toHaveText('Заметка');
  await expect(page.locator('.row .text[contenteditable]').first()).toBeFocused();
  await expect(forwardBtn).toBeEnabled();
  await forwardBtn.click();
  await expect(page.locator('.minimal-cal-day.is-today.is-active')).toBeVisible();
  await expect(backBtn).toBeEnabled();

  // New Tab lives in TabBar immediately after the last tab on both desktop and narrow screens.
  await expect(page.locator('.crumbbar .minimal-tab-add')).toHaveCount(0);
  const tabbarNewTab = page.locator('.minimal-tabbar .minimal-tab-add');
  await expect(tabbarNewTab).toBeVisible();
  await expect(tabbarNewTab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(tabbarNewTab).toHaveCSS('box-shadow', 'none');
  const lastTabBox = (await page.locator('.minimal-tab-item').last().boundingBox())!;
  const newTabBox = (await tabbarNewTab.boundingBox())!;
  expect(newTabBox.x).toBeGreaterThanOrEqual(lastTabBox.x + lastTabBox.width - 1);
  expect(newTabBox.x - (lastTabBox.x + lastTabBox.width)).toBeLessThanOrEqual(24);

  await expect(page.getByRole('tab')).toHaveCount(1);
  await tabbarNewTab.click();
  await expect(page.getByRole('tab')).toHaveCount(2);

  await page.setViewportSize({ width: 420, height: 800 });
  await expect(tabbarNewTab).toBeVisible();
  await expect(tabbarNewTab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(tabbarNewTab).toHaveCSS('box-shadow', 'none');
  await tabbarNewTab.click();
  await expect(page.getByRole('tab')).toHaveCount(3);
});

test.describe('touch swipe delete and iPad editbar layout', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });

  test('swipe left deletes a row with undo toast and swipe right toggles task checkbox', async ({ page }) => {
    await page.goto('/?db=swipe-delete&empty');
    const row = page.locator('.row').first();
    const text = row.locator('.text');
    await text.tap();
    await page.keyboard.type('Удалить свайпом');
    await page.keyboard.press('Escape');
    await expect(text).toHaveText('Удалить свайпом');

    const cdp = await page.context().newCDPSession(page);
    const swipeRow = async (startX: number, endX: number, y: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y }] });
      const steps = 6;
      for (let i = 1; i <= steps; i++) {
        const x = startX + ((endX - startX) * i) / steps;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    const box = (await row.boundingBox())!;
    const y = box.y + box.height / 2;
    // Swipe right toggles checkbox on.
    await swipeRow(box.x + 80, box.x + box.width * 0.65, y);
    await expect(row.getByRole('checkbox')).toBeVisible();
    await expect(row).not.toHaveClass(/\bsettling\b/);

    // Swipe left deletes row to Trash and shows undo toast.
    await swipeRow(box.x + box.width * 0.7, box.x + 40, y);
    const toast = page.locator('.toast');
    await expect(toast).toContainText('Удалено');
    await expect(page.locator('.row')).toHaveCount(1);
    await expect(page.locator('.row .text').first()).toHaveText('');
    await toast.getByRole('button', { name: 'Отменить' }).tap();
    await expect(page.locator('.row .text').first()).toHaveText('Удалить свайпом');
  });

  test('iPad editbar has no bottom safe-area gap and shows all buttons without scrolling', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 20 } });
    await page.goto('/?db=ipad-editbar&empty');
    await page.locator('.row .text').first().tap();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: 460 },
        offsetTop: { configurable: true, value: 0 },
      });
      viewport.dispatchEvent(new Event('resize'));
    });
    const toolbar = page.getByRole('toolbar', { name: 'Правка пункта' });
    await expect(toolbar).toBeVisible();
    const barBox = (await toolbar.boundingBox())!;
    expect(barBox.height).toBe(53); // 52px content height + 1px border-top, no bottom safe-area gap.
    expect(barBox.y + barBox.height).toBeCloseTo(460, 0);
    const track = toolbar.locator('.editbar-main');
    await expect(track).not.toHaveClass(/\bmore\b/);
    const overflow = await track.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

test('dragging a row into a collapsed or empty parent keeps the parent closed', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/?db=drag-keep-collapsed&empty');
  const rows = page.locator('.row');
  const editor = page.locator('.row .text[contenteditable]');

  await rows.first().locator('.text').click();
  await editor.fill('Узел 1');
  await editor.press('Enter');
  await editor.fill('Элемент 1');
  await editor.press('Tab');
  await editor.press('Enter');
  await editor.fill('Элемент 2');
  await editor.press('Enter');
  await editor.fill('Узел 2');
  await editor.press('Shift+Tab');
  await editor.press('Enter');
  await editor.fill('Вложенный 2');
  await editor.press('Tab');
  await editor.press('Enter');
  await editor.fill('Узел 3');
  await editor.press('Shift+Tab');
  await editor.press('Escape');

  // Collapse Узел 2.
  const branch2 = rows.filter({ hasText: 'Узел 2' });
  await branch2.getByRole('button', { name: 'Свернуть пункт' }).click();
  await expect(rows.locator('.text')).toHaveText(['Узел 1', 'Элемент 1', 'Элемент 2', 'Узел 2', 'Узел 3']);
  await expect(branch2.locator('.bullet')).toHaveClass(/\bcollapsed\b/);

  const dragInto = async (src: ReturnType<typeof page.locator>, target: ReturnType<typeof page.locator>) => {
    const sb = (await src.locator('.bullet').boundingBox())!;
    const tb = (await target.boundingBox())!;
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
    await page.mouse.down();
    await page.mouse.move(tb.x + 120, tb.y + tb.height - 2, { steps: 10 });
    await expect(page.locator('.drop-line')).toBeVisible();
    await page.mouse.up();
  };

  // Drag Элемент 1 from Узел 1 into collapsed Узел 2 -> Узел 2 stays collapsed.
  await dragInto(rows.filter({ hasText: 'Элемент 1' }), branch2);
  await expect(rows.locator('.text')).toHaveText(['Узел 1', 'Элемент 2', 'Узел 2', 'Узел 3']);
  await expect(branch2.locator('.bullet')).toHaveClass(/\bcollapsed\b/);

  // Drag Элемент 2 from Узел 1 into empty (leaf) Узел 3 -> Узел 3 stays closed (collapsed).
  const branch3 = rows.filter({ hasText: 'Узел 3' });
  await dragInto(rows.filter({ hasText: 'Элемент 2' }), branch3);
  await expect(rows.locator('.text')).toHaveText(['Узел 1', 'Узел 2', 'Узел 3']);
  await expect(branch3.locator('.bullet')).toHaveClass(/\bcollapsed\b/);

  // Expand both targets and confirm moved children landed inside.
  await branch2.getByRole('button', { name: 'Развернуть пункт' }).click();
  await branch3.getByRole('button', { name: 'Развернуть пункт' }).click();
  await expect(rows.locator('.text')).toHaveText(['Узел 1', 'Узел 2', 'Элемент 1', 'Вложенный 2', 'Узел 3', 'Элемент 2']);
});

test.describe('touch drag into closed parent', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });

  test('touch-dragging a child into an empty or collapsed parent keeps the parent closed', async ({ page }) => {
    await page.goto('/?db=touch-drag-keep-closed&empty');
    const rows = page.locator('.row');
    const editor = page.locator('.row .text[contenteditable]');

    await rows.first().locator('.text').tap();
    await editor.fill('Ветка А');
    await editor.press('Enter');
    await editor.fill('Задача А');
    await editor.press('Tab');
    await editor.press('Enter');
    await editor.fill('Ветка Б');
    await editor.press('Shift+Tab');
    await editor.press('Escape');

    const dispatchTouch = async (target: ReturnType<typeof page.locator>, type: string, dx = 0, dy = 0) => {
      await target.evaluate((el, { type, dx, dy }) => {
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0,
          clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2 + dy,
        }));
      }, { type, dx, dy });
    };

    const srcBullet = rows.filter({ hasText: 'Задача А' }).locator('.bullet');
    const targetRow = rows.filter({ hasText: 'Ветка Б' });
    const sb = (await srcBullet.boundingBox())!;
    const tb = (await targetRow.boundingBox())!;
    const dx = (tb.x + 140) - (sb.x + sb.width / 2);
    const dy = (tb.y + tb.height - 2) - (sb.y + sb.height / 2);

    await dispatchTouch(srcBullet, 'pointerdown');
    await page.waitForTimeout(260);
    await dispatchTouch(srcBullet, 'pointermove', dx, dy);
    await expect(page.locator('.drop-line')).toBeVisible();
    await dispatchTouch(srcBullet, 'pointerup', dx, dy);

    await expect(rows.locator('.text')).toHaveText(['Ветка А', 'Ветка Б']);
    await expect(targetRow.locator('.bullet')).toHaveClass(/\bcollapsed\b/);

    await targetRow.getByRole('button', { name: 'Развернуть пункт' }).tap();
    await expect(rows.locator('.text')).toHaveText(['Ветка А', 'Ветка Б', 'Задача А']);
  });
});

test('daily Google Drive auto-backup runs once per day and supports manual backup and rollback', async ({ page }) => {
  await page.addInitScript(() => {
    const KEY = '__test_drive_backups__';
    const load = () => {
      try { return JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch { return []; }
    };
    const save = (list: unknown[]) => sessionStorage.setItem(KEY, JSON.stringify(list));
    (window as unknown as {
      __listikDriveBackups: {
        uploadBackup(name: string, content: string): Promise<{ id: string; name: string; modifiedTime: string; size: number }>;
        listBackups(): Promise<{ id: string; name: string; modifiedTime: string; size: number }[]>;
        downloadBackup(id: string): Promise<string>;
      };
    }).__listikDriveBackups = {
      async uploadBackup(name: string, content: string) {
        const list = load();
        const file = {
          id: `b-${list.length + 1}`,
          name,
          modifiedTime: new Date().toISOString(),
          size: content.length,
          content,
        };
        list.unshift(file);
        save(list);
        return { id: file.id, name: file.name, modifiedTime: file.modifiedTime, size: file.size };
      },
      async listBackups() {
        return load().map(({ id, name, modifiedTime, size }: { id: string; name: string; modifiedTime: string; size: number }) => ({
          id, name, modifiedTime, size,
        }));
      },
      async downloadBackup(id: string) {
        const found = load().find((f: { id: string }) => f.id === id);
        if (!found) throw new Error('Backup not found');
        return found.content;
      },
    };
  });

  await page.goto('/?db=gdrive-backups&empty');
  const countBackups = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('__test_drive_backups__') || '[]').length);
  await expect.poll(countBackups).toBe(1);

  // Reloading on the same day must not create another automatic backup.
  await page.reload();
  await expect(page.locator('.row').first()).toBeVisible();
  await page.waitForTimeout(200);
  expect(await countBackups()).toBe(1);

  // Write initial text and create a manual backup.
  const firstText = page.locator('.row .text').first();
  await firstText.click();
  await page.keyboard.type('Версия 1');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: menu }).click();
  await page.getByRole('menuitem', { name: 'Резервные копии…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Резервные копии' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Создать бэкап сейчас' }).click();
  await expect(dialog.locator('.minimal-backup-item')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Закрыть' }).click();

  // Change text, then roll back to the manual backup.
  await firstText.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Версия 2');
  await page.keyboard.press('Escape');
  await expect(firstText).toHaveText('Версия 2');

  await page.getByRole('button', { name: menu }).click();
  await page.getByRole('menuitem', { name: 'Резервные копии…' }).click();
  await expect(dialog).toBeVisible();
  await dialog.locator('.minimal-backup-item').first().getByRole('button', { name: 'Откатиться' }).click();
  await dialog.getByRole('button', { name: 'Подтвердить откат' }).click();
  await expect(dialog).toBeHidden();
  await expect(firstText).toHaveText('Версия 1');
});

test('missing Drive auth shows menu badge and uploads daily backup immediately after sign-in', async ({ page }) => {
  const uploaded: { id: string; name: string; modifiedTime: string; size: number }[] = [];

  await page.addInitScript(() => {
    (window as unknown as {
      google: {
        accounts: {
          oauth2: {
            initTokenClient: (cfg: { callback: (r: { access_token: string; expires_in: number }) => void }) => {
              requestAccessToken: (opts?: { prompt?: string }) => void;
            };
          };
        };
      };
    }).google = {
      accounts: {
        oauth2: {
          initTokenClient(cfg) {
            return {
              requestAccessToken() {
                cfg.callback({ access_token: 'mock-access-token', expires_in: 3600 });
              },
            };
          },
        },
      },
    };
  });

  await page.route('https://www.googleapis.com/**', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/upload/drive/v3/files')) {
      const body = req.postData() ?? '';
      const nameMatch = body.match(/listik-backup-\d{4}-\d{2}-\d{2}\.json/);
      const file = {
        id: `up-${uploaded.length + 1}`,
        name: nameMatch ? nameMatch[0] : 'listik-backup-today.json',
        modifiedTime: new Date().toISOString(),
        size: body.length,
      };
      uploaded.unshift(file);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(file) });
      return;
    }
    if (req.method() === 'POST' && url.includes('/drive/v3/files')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'folder-1' }) });
      return;
    }
    if (url.includes('orderBy=modifiedTime')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ files: uploaded }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ files: [] }) });
  });

  await page.goto('/?db=gdrive-auth-badge&empty');
  const menuBtn = page.getByRole('button', { name: menu, exact: true });
  await expect(menuBtn.locator('.menu-badge[data-backup-issue="auth"]')).toBeVisible();

  await menuBtn.click();
  const backupsItem = page.getByRole('menuitem', { name: /Резервные копии/ });
  await expect(backupsItem).toContainText('Нужен вход');
  await backupsItem.click();

  const dialog = page.getByRole('dialog', { name: 'Резервные копии' });
  await expect(dialog).toBeVisible();
  const authBtn = dialog.getByRole('button', { name: 'Войти в Google Диск' });
  await expect(authBtn).toBeVisible();

  await authBtn.click();
  await expect.poll(() => uploaded.length).toBe(1);
  await expect(dialog.locator('.minimal-backup-item')).toHaveCount(1);
  await expect(dialog.locator('.minimal-backup-name').first()).toContainText(/^listik-backup-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(authBtn).toBeHidden();
  await expect(menuBtn.locator('.menu-badge')).toHaveCount(0);
});

test('calendar days use editable daynote_template #template node created at root', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?db=daynote-template-e2e');

  const navToggle = page.getByRole('button', { name: /боковую панель/i });
  await expect(navToggle).toBeVisible();
  if ((await navToggle.getAttribute('aria-expanded')) === 'false') await navToggle.click();

  // Opening Today creates daynote_template #template at root and seeds Today with default 3 rows.
  await page.locator('.minimal-cal-today').click();
  await expect(page.locator('.minimal-cal-day.is-today.is-active')).toBeVisible();
  await expect(page.locator('.row .text')).toHaveText(['#daynote', '#notes', '📅']);

  // Go home and customize daynote_template #template.
  await page.getByRole('button', { name: 'Главная', exact: true }).click();
  const tplRow = page.locator('.row', { hasText: 'daynote_template' });
  await expect(tplRow).toBeVisible();
  await tplRow.locator('.bullet').click();
  await expect(page.locator('.row .text')).toHaveText(['#daynote', '#notes', '📅']);
  await page.locator('.row .text').first().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Утро');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Фокус');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');

  // Open another day in the same month: it receives the updated nested template.
  const otherDay = page.locator('.minimal-cal-day:not(.other-month):not(.is-today)').first();
  await otherDay.click();
  await expect(page.locator('.row .text')).toHaveText(['Утро', 'Фокус', '#notes', '📅']);

  // Today keeps its previously created rows intact.
  await page.locator('.minimal-cal-today').click();
  await expect(page.locator('.row .text')).toHaveText(['#daynote', '#notes', '📅']);
});

test('expanding a node by chevron keeps the parent pinned without jumping to focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/?db=chevron-scroll-pin-e2e');

  const firstText = page.locator('.row .text').first();
  await firstText.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Верх 1');
  for (let i = 2; i <= 30; i++) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(`Строка ${i}`);
  }

  // Turn row 22 into a collapsed parent with 5 children.
  const parentText = page.locator('.row .text', { hasText: /^Строка 22$/ });
  await parentText.click();
  for (let c = 1; c <= 5; c++) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(`Ребёнок ${c}`);
    if (c === 1) await page.keyboard.press('Tab');
  }
  const parentRow = page.locator('.row', { hasText: /^Строка 22$/ });
  await parentRow.locator('.toggle').click();
  await expect(page.locator('.row .text', { hasText: /^Ребёнок 1$/ })).toHaveCount(0);

  // 1) Put caret in the very first row, scroll down so it is above the viewport, then expand parent.
  const scroller = page.locator('.scroller');
  await scroller.evaluate((el) => { el.scrollTop = 0; });
  await page.locator('.row .text', { hasText: /^Верх 1$/ }).click();
  await parentRow.scrollIntoViewIfNeeded();
  await scroller.evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 120); });
  await page.waitForTimeout(100);

  const before1 = await page.evaluate(() => {
    const s = document.querySelector('.scroller')!;
    const rows = Array.from(document.querySelectorAll('.row'));
    const p = rows.find((r) => r.querySelector('.text')?.textContent === 'Строка 22')!;
    return {
      scrollTop: s.scrollTop,
      parentTop: p.getBoundingClientRect().top,
      firstTop: rows[0].getBoundingClientRect().top,
      scrollerTop: s.getBoundingClientRect().top,
    };
  });
  expect(before1.scrollTop).toBeGreaterThan(200);
  expect(before1.firstTop).toBeLessThan(before1.scrollerTop);

  await parentRow.locator('.toggle').click();
  await expect(page.locator('.row .text', { hasText: /^Ребёнок 1$/ })).toBeVisible();
  await page.waitForTimeout(150);

  const after1 = await page.evaluate(() => {
    const s = document.querySelector('.scroller')!;
    const p = Array.from(document.querySelectorAll('.row')).find((r) => r.querySelector('.text')?.textContent === 'Строка 22')!;
    const c = Array.from(document.querySelectorAll('.row')).find((r) => r.querySelector('.text')?.textContent === 'Ребёнок 1')!;
    return {
      scrollTop: s.scrollTop,
      parentTop: p.getBoundingClientRect().top,
      childTop: c.getBoundingClientRect().top,
    };
  });
  expect(Math.abs(after1.scrollTop - before1.scrollTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(after1.parentTop - before1.parentTop)).toBeLessThanOrEqual(1);
  expect(after1.childTop).toBeGreaterThan(after1.parentTop);

  // Collapse again, then 2) put caret in a row below the parent and expand it.
  await parentRow.locator('.toggle').click();
  await expect(page.locator('.row .text', { hasText: /^Ребёнок 1$/ })).toHaveCount(0);

  const belowText = page.locator('.row .text', { hasText: /^Строка 25$/ });
  await belowText.click();
  await page.waitForTimeout(100);

  const before2 = await page.evaluate(() => {
    const s = document.querySelector('.scroller')!;
    const p = Array.from(document.querySelectorAll('.row')).find((r) => r.querySelector('.text')?.textContent === 'Строка 22')!;
    return { scrollTop: s.scrollTop, parentTop: p.getBoundingClientRect().top };
  });

  await parentRow.locator('.toggle').click();
  await expect(page.locator('.row .text', { hasText: /^Ребёнок 5$/ })).toBeVisible();
  await page.waitForTimeout(150);

  const after2 = await page.evaluate(() => {
    const s = document.querySelector('.scroller')!;
    const p = Array.from(document.querySelectorAll('.row')).find((r) => r.querySelector('.text')?.textContent === 'Строка 22')!;
    return { scrollTop: s.scrollTop, parentTop: p.getBoundingClientRect().top };
  });
  expect(Math.abs(after2.scrollTop - before2.scrollTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(after2.parentTop - before2.parentTop)).toBeLessThanOrEqual(1);
});
