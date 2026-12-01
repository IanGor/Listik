import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type Accessor } from 'solid-js';
import { plainText } from '../model/format';
import { pathBetween } from '../model/omnibox';
import type { NodeId } from '../model/types';
import type { Outliner } from './outliner';
import { Star } from './SearchBar';
import { MinimalCalendar } from './SidebarCalendar';
import { tailPath } from './tail-path';

/** Path under a favorite. Measures the row and keeps the nearest ancestors. */
function FavPath(props: { parts: Accessor<string[]> }) {
  let el: HTMLSpanElement | undefined;
  const [shown, setShown] = createSignal(props.parts().join(' › '));

  const layout = () => {
    const node = el;
    if (!node?.isConnected) return;
    const parts = props.parts();
    const full = parts.join(' › ');
    const limit = node.clientWidth;
    if (limit === 0) {
      setShown(full);
      return;
    }
    setShown(tailPath(parts, (text) => textWidth(node, text) <= limit));
  };

  onMount(() => {
    const ro = new ResizeObserver(() => layout());
    ro.observe(el!);
    onCleanup(() => ro.disconnect());
    layout();
  });

  createEffect(() => {
    props.parts();
    queueMicrotask(layout);
  });

  return <span ref={el} class="minimal-fav-path">{shown()}</span>;
}

function textWidth(host: HTMLElement, text: string): number {
  const probe = host.ownerDocument.createElement('span');
  probe.textContent = text;
  probe.style.position = 'absolute';
  probe.style.whiteSpace = 'nowrap';
  probe.style.visibility = 'hidden';
  probe.style.maxWidth = 'none';
  host.appendChild(probe);
  const width = probe.offsetWidth;
  probe.remove();
  return width;
}

export function MinimalSidebar(props: {
  o: Outliner;
  open: Accessor<boolean>;
  overlay: Accessor<boolean>;
  onClose: () => void;
  navId: string;
}) {
  const o = props.o;
  const [docVersion, setDocVersion] = createSignal(0);

  onCleanup(o.doc.subscribe({
    commit: () => setDocVersion((v) => v + 1),
    rollback: () => setDocVersion((v) => v + 1),
  }));

  const favorites = createMemo(() => o.favoriteNodes());

  const activeOrigin = createMemo(() => {
    docVersion();
    const z = o.zoom();
    return z && o.doc.has(z) ? o.doc.origin(z) : null;
  });

  const labelOf = (id: NodeId) => {
    docVersion();
    if (!o.doc.has(id)) return 'Без названия';
    return plainText(o.doc.get(id).text, true).trim() || 'Без названия';
  };

  const pathParts = (id: NodeId) => {
    docVersion();
    if (!o.doc.has(id)) return [];
    return pathBetween(o.doc, id, o.doc.root);
  };

  const go = (id: NodeId) => {
    o.editTitle(null);
    o.setFocus(null);
    o.select(null);
    o.zoomTo(id, true);
    if (props.overlay()) props.onClose();
  };

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !props.open() || !props.overlay()) return;
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    onCleanup(() => document.removeEventListener('keydown', onKeyDown));
  });

  return (
    <>
      <Show when={props.overlay() && props.open()}>
        <div class="minimal-nav-backdrop" aria-hidden="true" onClick={() => props.onClose()} />
      </Show>
      <aside
        id={props.navId}
        class="minimal-nav"
        classList={{ open: props.open(), overlay: props.overlay() }}
        inert={!props.open()}
        aria-label="Боковая панель"
      >
        <MinimalCalendar o={o} open={props.open()} onNavigate={() => { if (props.overlay()) props.onClose(); }} />
        <section class="minimal-favs" aria-label="Избранное">
          <div class="minimal-favs-head">Избранное</div>
          <Show
            when={favorites().length > 0}
            fallback={<p class="minimal-favs-empty">Нажмите ☆ у заголовка ветки, чтобы добавить сюда</p>}
          >
            <div class="minimal-favs-list" role="list">
              <For each={favorites()}>
                {(id) => {
                  const isActive = () => activeOrigin() === id;
                  const title = () => labelOf(id);
                  const parts = () => pathParts(id);
                  const pathText = () => parts().join(' › ');
                  const fullTitle = () => (parts().length ? `${pathText()} › ${title()}` : title());
                  return (
                    <div
                      role="listitem"
                      class="minimal-fav-item"
                      classList={{ active: isActive() }}
                      data-fav-id={id}
                    >
                      <button
                        type="button"
                        class="minimal-fav-link"
                        title={fullTitle()}
                        aria-current={isActive() ? 'page' : undefined}
                        onClick={() => go(id)}
                      >
                        <span class="minimal-fav-title">{title()}</span>
                        <Show when={parts().length > 0}>
                          <FavPath parts={parts} />
                        </Show>
                      </button>
                      <button
                        type="button"
                        class="minimal-fav-star"
                        data-action="minimal.fav.remove"
                        disabled={o.readOnly}
                        aria-label={`Убрать «${title()}» из избранного`}
                        title="Убрать из избранного"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          o.toggleFavorite(id);
                        }}
                      >
                        <Star filled size={15} />
                      </button>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </section>
      </aside>
    </>
  );
}
