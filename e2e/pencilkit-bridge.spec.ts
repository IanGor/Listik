import { expect, test } from '@playwright/test';

interface RecordedMessage {
  type: string;
  sheetId?: string;
  rect?: { x: number; y: number; width: number; height: number };
  obscured?: boolean;
  tool?: string;
  panX?: number;
  panY?: number;
  zoom?: number;
  animated?: boolean;
  strokes?: Array<{ id: string; ink: string; color?: string; points: number[][] }>;
  portals?: Array<{ id: string; y: number; title: string }>;
}

test('native PencilKit bridge mounts, syncs strokes/camera/overlays, and persists to IndexedDB', async ({ page }) => {
  await page.addInitScript(() => {
    const messages: unknown[] = [];
    (window as unknown as { __recordedPencil: unknown[] }).__recordedPencil = messages;
    (window as unknown as { webkit: unknown }).webkit = {
      messageHandlers: {
        listikPencil: {
          postMessage(body: unknown) {
            messages.push(typeof body === 'string' ? JSON.parse(body) : body);
          },
        },
      },
    };
  });

  const db = `pencil-bridge-${Date.now()}`;
  await page.goto(`/?db=${db}&empty`);

  await page.getByRole('button', { name: 'Лист текущей недели' }).click();
  const notebook = page.getByRole('region', { name: 'Лист недели' });
  await expect(notebook).toBeVisible();

  const messages = () =>
    page.evaluate(() => (window as unknown as { __recordedPencil: RecordedMessage[] }).__recordedPencil);

  await expect.poll(async () => (await messages()).some((m) => m.type === 'mount')).toBe(true);
  const mountMsg = (await messages()).find((m) => m.type === 'mount')!;
  expect(mountMsg.sheetId).toBeTruthy();
  expect(mountMsg.rect!.width).toBeGreaterThan(100);
  expect(mountMsg.rect!.height).toBeGreaterThan(100);
  expect(mountMsg.obscured).toBe(false);
  expect(mountMsg.tool).toBe('pen');
  const sheetId = mountMsg.sheetId!;

  // 1. Native PencilKit mode removes .notebook-toolbar and mounts compact controls in .minimal-topbar
  const topbar = page.locator('.minimal-topbar');
  await expect(notebook.locator('.notebook-toolbar')).toHaveCount(0);
  await expect(topbar.getByRole('button', { name: 'Маркер — важное' })).toHaveCount(0);
  await topbar.getByRole('button', { name: 'Инструменты Apple Pencil' }).click();
  await expect.poll(async () => (await messages()).some((m) => m.type === 'togglePicker' && m.sheetId === sheetId)).toBe(true);

  await topbar.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await expect.poll(async () => (await messages()).some((m) => m.type === 'tool' && m.tool === 'portal')).toBe(true);
  await topbar.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await expect.poll(async () => (await messages()).some((m) => m.type === 'tool' && m.tool === 'pen')).toBe(true);

  // 2. Opening document menu obscures the canvas; closing restores it
  await page.getByRole('button', { name: 'Меню документа' }).click();
  await expect.poll(async () => (await messages()).at(-1)?.obscured).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await messages()).at(-1)?.obscured).toBe(false);

  // 3. Swift sends drawn stroke with custom color -> PWA commits to NotebookInk
  await page.evaluate((sid) => {
    const bridge = (window as unknown as {
      __listikPencil: {
        onStrokeChange: (p: { sheetId: string; add: Array<{ id: string; ink: string; color?: string; points: number[][] }>; remove: string[] }) => void;
      };
    }).__listikPencil;
    bridge.onStrokeChange({
      sheetId: sid,
      add: [{ id: 'pk-test-1', ink: 'pen', color: '#2563eb', points: [[140, 120, 4.5], [190, 140, 4.5]] }],
      remove: [],
    });
  }, sheetId);

  // 4. Swift reports zoom & pan -> PWA topbar reflects 50% zoom pill & Home button
  await page.evaluate((sid) => {
    const bridge = (window as unknown as {
      __listikPencil: { onCameraChange: (p: { sheetId: string; panX: number; panY: number; zoom: number }) => void };
    }).__listikPencil;
    bridge.onCameraChange({ sheetId: sid, panX: 200, panY: 300, zoom: 0.5 });
  }, sheetId);
  await expect(topbar.getByRole('button', { name: 'Масштаб 100%' })).toHaveText('50%');
  await expect(topbar.getByRole('button', { name: 'К полям' })).toBeVisible();

  // Clicking "К полям" sends animated camera reset back to Swift
  await topbar.getByRole('button', { name: 'К полям' }).click();
  await expect.poll(async () =>
    (await messages()).some((m) => m.type === 'camera' && m.panX === 0 && m.zoom === 1 && m.animated === true),
  ).toBe(true);

  // 5. Tool change callback from Swift (exiting portal mode via PKToolPicker) updates topbar pressed state
  await topbar.getByRole('button', { name: 'Поставить портал на полях' }).click();
  await expect(topbar.getByRole('button', { name: 'Поставить портал на полях' })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate((sid) => {
    const bridge = (window as unknown as {
      __listikPencil: { onToolChange: (p: { sheetId: string; tool: string }) => void };
    }).__listikPencil;
    bridge.onToolChange({ sheetId: sid, tool: 'pen' });
  }, sheetId);
  await expect(topbar.getByRole('button', { name: 'Поставить портал на полях' })).toHaveAttribute('aria-pressed', 'false');

  // 6. Reload verifies colored stroke persisted in IndexedDB and is re-sent in mount
  await page.reload();
  await expect(page.getByRole('region', { name: 'Лист недели' })).toBeVisible();
  await expect.poll(async () => {
    const m = (await messages()).find((msg) => msg.type === 'mount');
    return m?.strokes?.some((s) => s.id === 'pk-test-1' && s.color === '#2563eb') ?? false;
  }).toBe(true);

  // 7. System tap Undo/Redo callback from Swift sends authoritative strokes update back to Swift
  await page.evaluate((sid) => {
    const bridge = (window as unknown as {
      __listikPencil: {
        onStrokeChange: (p: { sheetId: string; add: Array<{ id: string; ink: string; color?: string; points: number[][] }>; remove: string[] }) => void;
        onUndoRedo: (p: { sheetId: string; redo: boolean }) => void;
      };
    }).__listikPencil;
    bridge.onStrokeChange({
      sheetId: sid,
      add: [{ id: 'pk-test-2', ink: 'yellow', points: [[200, 200, 13], [260, 200, 13]] }],
      remove: [],
    });
    bridge.onUndoRedo({ sheetId: sid, redo: false });
  }, sheetId);
  await expect.poll(async () =>
    (await messages()).some((m) => m.type === 'strokes' && m.strokes?.every((s) => s.id !== 'pk-test-2')),
  ).toBe(true);
});
