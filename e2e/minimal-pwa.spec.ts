import { expect, test } from '@playwright/test';
import pkg from '../package.json' with { type: 'json' };
import { readFile } from 'node:fs/promises';

test('the production app downloads a standalone HTML snapshot offline', async ({ page, context }) => {
  await page.goto('/?db=production-export&empty');
  await page.locator('.row .text').click();
  await page.locator('.row .text[contenteditable]').fill('Экспорт без сети');
  await page.keyboard.press('Escape');
  await context.setOffline(true);
  await page.getByRole('button', { name:'Меню документа' }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('menuitem', { name:'Экспорт ветки в HTML', exact:true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('Главная.html');
  const html = await readFile((await download.path())!, 'utf8');
  expect(html).toContain('Экспорт без сети');
  expect(html).toContain('<title>Главная</title>');
  expect(html).not.toContain('contenteditable');
});

test('the new interface preserves edits offline and follows the system appearance', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?db=minimal-offline&empty');
  const row = page.locator('.minimal-outline .row .text');
  await row.click();
  const editor = page.locator('.row .text[contenteditable]');
  await editor.fill('Доступно без сети');
  await editor.press('Escape');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 251, 249)');

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(row).toHaveText('Доступно без сети');

  await context.setOffline(true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(27, 29, 30)');
  await page.reload();
  await expect(row).toHaveText('Доступно без сети');
  await row.click();
  await editor.fill('Правка без сети');
  await editor.press('Escape');
  await expect(row).toHaveText('Правка без сети');
  await page.getByRole('button', { name: 'Меню документа' }).click();
  await expect(page.getByRole('menu').getByText(`Версия ${pkg.version}`, { exact: true })).toBeVisible();
});

test('the installed build can reopen and write in the weekly notebook offline', async ({ page, context }) => {
  await page.goto('/?db=production-notebook&empty');
  await page.getByRole('button', { name: 'Меню документа' }).click();
  await page.getByRole('menuitemradio', { name: 'Тёмная' }).click();
  await page.keyboard.press('Escape');
  const quick = page.getByRole('button', { name: 'Лист текущей недели' });
  await quick.click();
  await expect(page.getByRole('region', { name: 'Лист недели' })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.minimal-outline')).toHaveCSS('background-color', 'rgb(27, 29, 30)');

  await quick.click();
  const notebook = page.getByRole('region', { name: 'Лист недели' });
  const surface = notebook.locator('.notebook-active');
  await expect(surface).toBeVisible();
  const box = (await surface.boundingBox())!;
  await page.mouse.click(box.x + 160, box.y + 80);
  await expect(notebook.getByRole('button', { name: 'Отменить штрих' })).toBeEnabled();
});

test('the installed app bypasses its offline cache for same-origin notebook requests', async ({ page }) => {
  await page.goto('/?db=notebook-cache&empty');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const servedFromCache = await page.evaluate(async () => {
    const path = '/docs/cache-test/notebooks/week';
    // Simulate an encrypted sheet left in the cache by a previous build.
    const cache = await caches.open('test-stale-notebook');
    await cache.put(path, new Response('stale revision'));
    try {
      const response = await fetch(path, { headers: { Authorization: 'Bearer test' } });
      return (await response.text()) === 'stale revision';
    } finally {
      await caches.delete('test-stale-notebook');
    }
  });
  expect(servedFromCache).toBe(false);
});
