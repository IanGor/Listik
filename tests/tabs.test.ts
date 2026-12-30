// @vitest-environment happy-dom
import { createEffect, createRoot, createSignal } from 'solid-js';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NodeId } from '../src/model/types';
import { createTabsStore, readStoredTabs, tabDropIndex, TABS_STORAGE_KEY } from '../src/view/tabs';

describe('local tabs store', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('starts with a single tab and persists it locally', () => {
    const store = createTabsStore({ zoom: null, query: '' });
    expect(store.tabs()).toHaveLength(1);
    expect(store.activeTab().zoom).toBeNull();
    expect(store.activeTab().query).toBe('');
    expect(readStoredTabs()?.tabs).toHaveLength(1);
  });

  it('opens new tabs on Home, saves scrollTop, and switches between tabs', () => {
    const store = createTabsStore({ zoom: 'n1' as NodeId, query: '#work' });
    const firstId = store.activeId();

    const second = store.openNew(340);
    expect(store.tabs()).toHaveLength(2);
    expect(store.activeId()).toBe(second.id);
    expect(second.zoom).toBeNull();
    expect(second.query).toBe('');
    expect(store.tabs()[0].scrollTop).toBe(340);

    store.syncActive({ zoom: 'n2' as NodeId, query: '@igor' });
    expect(store.activeTab().zoom).toBe('n2');
    expect(store.activeTab().query).toBe('@igor');

    const back = store.activate(firstId, 120);
    expect(back?.id).toBe(firstId);
    expect(back?.zoom).toBe('n1');
    expect(back?.query).toBe('#work');
    expect(back?.scrollTop).toBe(340);
    expect(store.tabs()[1].scrollTop).toBe(120);
  });

  it('supports 1-based index switching with 9 jumping to the last tab', () => {
    const store = createTabsStore({ zoom: null, query: '' });
    const t2 = store.openNew();
    const t3 = store.openNew();
    const t4 = store.openNew();

    expect(store.activateByIndex(1)?.id).toBe(store.tabs()[0].id);
    expect(store.activateByIndex(2)?.id).toBe(t2.id);
    expect(store.activateByIndex(9)?.id).toBe(t4.id);
    expect(store.activateByIndex(3)?.id).toBe(t3.id);
    expect(store.activateByIndex(8)).toBeNull();
  });

  it('moves whole tab entries and restores their new order and active id from storage', () => {
    const store = createTabsStore({ zoom: 'alpha', query: '#work' });
    const first = store.activeId();
    expect(store.move(first, 9)).toBe(false);
    const second = store.openNew(340).id;
    const third = store.openNew().id;
    store.syncActive({ zoom: 'beta', query: '@team', scrollTop: 120 });
    const [alpha, home, beta] = store.tabs();

    expect(store.move('missing', 0)).toBe(false);
    expect(store.move(first, NaN)).toBe(false);
    expect(store.move(first, 999)).toBe(true);
    expect(store.tabs()).toEqual([home, beta, alpha]);
    expect(store.activeId()).toBe(third);
    expect(store.moveActive(-1)).toBe(true);
    expect(store.moveActive(-1)).toBe(false);
    expect(store.move(second, -999)).toBe(true);
    expect(store.moveActive(1)).toBe(true);

    const restored = createTabsStore({ zoom: null, query: '' });
    expect(restored.tabs()).toEqual([home, alpha, beta]);
    expect(restored.activeId()).toBe(third);
    expect(restored.activateByIndex(2)?.id).toBe(first);
  });

  it('only syncs the active tab when the outline context changes', () => {
    const first = { zoom: 'n1', query: '#work' };
    const second = { zoom: 'n2', query: '@igor' };
    const store = createTabsStore(first);
    const firstId = store.activeId();
    const secondId = store.openNew(340).id;
    store.syncActive(second);
    const [context, setContext] = createSignal(second);
    const dispose = createRoot((dispose) => {
      createEffect(() => store.syncActive(context()));
      return dispose;
    });

    try {
      store.activate(firstId, 120);
      expect(store.activeTab()).toEqual({ id: firstId, ...first, scrollTop: 340 });
      setContext({ ...first, query: '#updated' });
      expect(readStoredTabs()?.tabs).toEqual([
        { id: firstId, zoom: first.zoom, query: '#updated', scrollTop: 340 },
        { id: secondId, ...second, scrollTop: 120 },
      ]);
    } finally {
      dispose();
    }
  });

  it('reuses each weekly sheet and restores the last text destination across reordering and reload', () => {
    const store = createTabsStore({ zoom: null, query: '' });
    const text = store.openNew();
    store.syncActive({ zoom: 'project', query: '#work' });
    const sheet = { week: 'week-a', number: 50 };
    const first = store.openSheet(sheet, 230);
    store.openSheet({ week: 'week-b', number: 51 });
    expect(store.openSheet(sheet).id).toBe(first.id);
    store.moveActive(1);
    store.syncActive({ zoom: 'hidden', query: 'hidden' });
    store.saveActiveScroll(900);

    const restored = createTabsStore({ zoom: 'project', query: '' });
    expect(restored.tabs()).toHaveLength(4);
    expect(restored.tabs().at(-1)).toEqual(first);
    expect(restored.activeTab()).toEqual(first);
    expect(restored.lastText()).toEqual({ ...text, zoom: 'project', query: '#work', scrollTop: 230 });
    restored.close(text.id);
    expect(restored.lastText()?.id).toBe(store.tabs()[0].id);
    restored.close(store.tabs()[0].id);
    expect(restored.lastText()).toBeUndefined();
  });

  it('protects the last tab from closing and activates neighbor when active tab closes', () => {
    const store = createTabsStore({ zoom: null, query: '' });
    const t1 = store.activeId();
    expect(store.close(t1)).toEqual({ closed: false, nextActive: null });

    const t2 = store.openNew();
    const t3 = store.openNew();
    expect(store.activeId()).toBe(t3.id);

    // Close inactive tab: active stays unchanged
    const res1 = store.close(t1);
    expect(res1.closed).toBe(true);
    expect(res1.nextActive).toBeNull();
    expect(store.activeId()).toBe(t3.id);

    // Close active last tab: falls back to previous neighbor
    const res2 = store.close(t3.id);
    expect(res2.closed).toBe(true);
    expect(res2.nextActive?.id).toBe(t2.id);
    expect(store.activeId()).toBe(t2.id);
    expect(store.tabs()).toHaveLength(1);
  });

  it('prunes deleted node ids back to Home and recovers from malformed storage', () => {
    const store = createTabsStore({ zoom: 'alive' as NodeId, query: '' });
    store.openNew();
    store.syncActive({ zoom: 'deleted' as NodeId });

    store.pruneDeleted((id) => id === 'alive');
    expect(store.tabs()[0].zoom).toBe('alive');
    expect(store.tabs()[1].zoom).toBeNull();

    // Restore persisted tabs in a new store instance
    const restored = createTabsStore({ zoom: null, query: '' });
    expect(restored.tabs()).toHaveLength(2);
    expect(restored.tabs()[0].zoom).toBe('alive');

    // Recover cleanly from corrupt JSON
    localStorage.setItem(TABS_STORAGE_KEY, '{broken');
    const recovered = createTabsStore({ zoom: 'n5' as NodeId, query: '' });
    expect(recovered.tabs()).toHaveLength(1);
    expect(recovered.activeTab().zoom).toBe('n5');
  });

  it('opens a node in a background tab appended at the end without switching active tab', () => {
    const store = createTabsStore({ zoom: 'home-a' as NodeId, query: '' });
    const first = store.activeTab().id;
    const bg1 = store.openBackground('n1' as NodeId);
    const bg2 = store.openBackground('n2' as NodeId);

    expect(store.activeId()).toBe(first);
    expect(store.tabs().map((t) => t.id)).toEqual([first, bg1.id, bg2.id]);
    expect(bg1.zoom).toBe('n1');
    expect(bg1.query).toBe('');
    expect(bg2.zoom).toBe('n2');

    const restored = createTabsStore({ zoom: null, query: '' });
    expect(restored.activeId()).toBe(first);
    expect(restored.tabs().map((t) => t.zoom)).toEqual(['home-a', 'n1', 'n2']);
  });
});

describe('tab drop position', () => {
  it('crosses neighboring centers in either direction, including across unequal widths', () => {
    const centers = [50, 165, 310, 480];
    expect(tabDropIndex(centers, 1, 50, 150)).toBe(1);
    expect(tabDropIndex(centers, 1, 49, 149)).toBe(0);
    expect(tabDropIndex(centers, 1, 210, 310)).toBe(1);
    expect(tabDropIndex(centers, 1, 211, 311)).toBe(2);
    expect(tabDropIndex(centers, 1, 400, 500)).toBe(3);
    expect(tabDropIndex(centers, 3, -100, 40)).toBe(0);
    expect(tabDropIndex([50], 0, 999, 1100)).toBe(0);
  });
});
