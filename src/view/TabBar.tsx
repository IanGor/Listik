import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js';
import { plainText } from '../model/format';
import type { Outliner } from './outliner';
import type { TabEntry, TabsStore } from './tabs';

export interface TabBarProps {
  o: Outliner;
  tabs: TabsStore;
  onSelect: (id: string) => void;
  onNew: () => void;
  onClose: (id: string) => void;
}

export function TabBar(props: TabBarProps) {
  let listEl!: HTMLDivElement;
  const [fadeLeft, setFadeLeft] = createSignal(false);
  const [fadeRight, setFadeRight] = createSignal(false);
  const [overflowing, setOverflowing] = createSignal(false);

  const updateOverflow = () => {
    if (!listEl) return;
    const maxScroll = listEl.scrollWidth - listEl.clientWidth;
    setOverflowing(maxScroll > 2);
    setFadeLeft(listEl.scrollLeft > 4);
    setFadeRight(maxScroll - listEl.scrollLeft > 4);
  };

  onMount(() => {
    updateOverflow();
    const ro = new ResizeObserver(updateOverflow);
    ro.observe(listEl);
    onCleanup(() => ro.disconnect());
  });

  createEffect(() => {
    const active = props.tabs.activeId();
    props.tabs.tabs();
    requestAnimationFrame(() => {
      updateOverflow();
      const el = listEl?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`);
      el?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    });
  });

  const labelOf = (tab: TabEntry): { title: string; isHome: boolean } => {
    if (!tab.zoom) return { title: 'Главная', isHome: true };
    props.o.docVersion();
    if (!props.o.doc.has(tab.zoom) || !props.o.doc.inOutline(tab.zoom)) {
      return { title: 'Главная', isHome: true };
    }
    const text = plainText(props.o.doc.get(tab.zoom).text).trim();
    return { title: text || 'Без названия', isHome: false };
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
        >
          <For each={props.tabs.tabs()}>
            {(tab) => {
              const active = () => props.tabs.activeId() === tab.id;
              const info = () => labelOf(tab);
              const filterText = () => tab.query.trim();
              return (
                <div
                  class="minimal-tab-item"
                  classList={{ active: active() }}
                  data-tab-id={tab.id}
                  role="presentation"
                  onAuxClick={(e) => {
                    if (e.button === 1 && !single()) {
                      e.preventDefault();
                      props.onClose(tab.id);
                    }
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active()}
                    class="minimal-tab-main"
                    title={filterText() ? `${info().title} · ${filterText()}` : info().title}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => props.onSelect(tab.id)}
                  >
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
                    <span class="minimal-tab-title">{info().title}</span>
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
                        props.onClose(tab.id);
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
        <div class="minimal-tab-add-wrap">
          <button
            type="button"
            class="minimal-tab-add"
            data-action="minimal.tab.new"
            aria-label="Новая вкладка"
            title="Новая вкладка (Ctrl/Cmd+T)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onNew()}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">
              <path d="M8 3.2v9.6M3.2 8h9.6" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
