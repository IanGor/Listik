import { narrow } from './screen';
import { navigationTitle } from './navigationTitle';
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { NotebookIcon } from './WeeklyNotebook';
import { plainText } from '../model/format';
import type { Outliner } from './outliner';
import { createTabDrag } from './tabDrag';
import type { TabEntry, TabsStore } from './tabs';

export interface TabBarProps {
  o: Outliner;
  tabs: TabsStore;
  titleOpen: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: (id: string) => void;
}

export function TabBar(props: TabBarProps) {
  let listEl!: HTMLDivElement;
  const [fadeLeft, setFadeLeft] = createSignal(false);
  const [fadeRight, setFadeRight] = createSignal(false);
  const [overflowing, setOverflowing] = createSignal(false);
  const drag = createTabDrag(() => listEl, props.tabs);

  const updateOverflow = () => {
    if (!listEl) return;
    const maxScroll = listEl.scrollWidth - listEl.clientWidth;
    setOverflowing(maxScroll > 2);
    setFadeLeft(listEl.scrollLeft > 4);
    setFadeRight(maxScroll - listEl.scrollLeft > 4);
  };

  onMount(() => {
    updateOverflow();
    const ro = new ResizeObserver(() => {
      listEl.querySelector('.minimal-tab-item.active')?.scrollIntoView({
        block: 'nearest', inline: 'nearest', behavior: 'instant',
      });
      updateOverflow();
    });
    ro.observe(listEl);
    onCleanup(() => ro.disconnect());
  });

  createEffect(() => {
    const active = props.tabs.activeId();
    const frame = requestAnimationFrame(() => {
      const el = listEl?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
      el?.scrollIntoView({
        inline: 'nearest',
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  createEffect(() => {
    props.tabs.tabs();
    const frame = requestAnimationFrame(updateOverflow);
    onCleanup(() => cancelAnimationFrame(frame));
  });

  const labelOf = (tab: TabEntry): { title: string; isHome: boolean } => {
    if (tab.sheet) return { title: `Неделя ${tab.sheet.number}`, isHome: false };
    if (!tab.zoom) return { title: 'Главная', isHome: true };
    props.o.docVersion();
    if (!props.o.doc.has(tab.zoom) || !props.o.doc.inOutline(tab.zoom)) {
      return { title: 'Главная', isHome: true };
    }
    const text = plainText(props.o.doc.get(tab.zoom).text, true).trim();
    return { title: navigationTitle(props.o.doc, tab.zoom, text) || 'Без названия', isHome: false };
  };

  const single = () => props.tabs.tabs().length <= 1;

  return (
    <div class="minimal-tabbar" role="region" aria-label="Вкладки">
      <div class="minimal-tab-scroll-wrap">
        <div
          ref={listEl}
          class="minimal-tab-list"
          classList={{
            'single-tab': single(),
            overflowing: overflowing(),
            'fade-left': fadeLeft(),
            'fade-right': fadeRight(),
          }}
          role="tablist"
          aria-label="Открытые вкладки"
          onScroll={updateOverflow}
          on:pointerdown={drag.resetClick}
          on:click={{ handleEvent: drag.onClick, capture: true }}
        >
          <For each={props.tabs.tabs().map((tab) => tab.id)}>
            {(id) => {
              let item!: HTMLDivElement;
              const tab = createMemo(() => props.tabs.tabs().find((tab) => tab.id === id));
              const active = () => props.tabs.activeId() === id;
              const info = () => {
                const entry = tab();
                return entry ? labelOf(entry) : { title: '', isHome: false };
              };
              const hasChevron = () => narrow() && !info().isHome && !tab()?.sheet;
              const expandable = () => hasChevron() && active();
              const filterText = () => tab()?.query.trim() ?? '';
              return (
                <div
                  ref={item}
                  class="minimal-tab-item"
                  classList={{ active: active() }}
                  data-tab-id={id}
                  role="presentation"
                  onAuxClick={(e) => {
                    if (e.button === 1 && !single()) {
                      e.preventDefault();
                      props.onClose(id);
                    }
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active()}
                    aria-expanded={expandable() ? props.titleOpen : undefined}
                    aria-description={expandable() ? 'Нажмите для показа или скрытия заголовка и действий ветки' : undefined}
                    class="minimal-tab-main"
                    title={filterText() ? `${info().title} · ${filterText()}` : info().title}
                    onMouseDown={(e) => e.preventDefault()}
                    on:pointerdown={(e) => drag.start(e, id, item)}
                    onContextMenu={(e) => { if (!single()) e.preventDefault(); }}
                    onClick={() => props.onSelect(id)}
                  >
                    <Show when={tab()?.sheet}><NotebookIcon size={15} /></Show>
                    <Show when={info().isHome}>
                      <svg
                        class="minimal-tab-home-icon"
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 10.5 12 3l9 7.5" />
                        <path d="M5.5 9.5V20h13V9.5" />
                      </svg>
                    </Show>
                    <span class="minimal-tab-title" data-title={info().title}>{info().title}</span>
                    <Show when={hasChevron()}>
                      <svg
                        class="tab-chevron"
                        classList={{ 'is-hidden': !active() }}
                        width="12"
                        height="12"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        aria-hidden="true"
                      >
                        <path d="m2 4 4 4 4-4" />
                      </svg>
                    </Show>
                    <Show when={filterText()}>
                      {(q) => (
                        <span
                          class="minimal-tab-filter"
                          classList={{ 'is-at': q().startsWith('@') }}
                        >
                          {q()}
                        </span>
                      )}
                    </Show>
                  </button>
                  <Show when={!single()}>
                    <button
                      type="button"
                      class="minimal-tab-close"
                      aria-label={`Закрыть вкладку «${info().title}»`}
                      title="Закрыть вкладку (Ctrl/Cmd+W)"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onClose(id);
                      }}
                    >
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                        <path d="M3 3l6 6M9 3 3 9" />
                      </svg>
                    </button>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
        <div class="minimal-tab-add-wrap"><NewTabButton onNew={props.onNew} /></div>
      </div>
    </div>
  );
}

export function NewTabButton(props: { onNew: () => void }) {
  return (
    <button type="button" class="minimal-tab-add" data-action="minimal.tab.new"
      aria-label="Новая вкладка" title="Новая вкладка (Ctrl/Cmd+T)"
      onMouseDown={(e) => e.preventDefault()} onClick={props.onNew}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 5v14M5 12h14" />
      </svg>
    </button>
  );
}
