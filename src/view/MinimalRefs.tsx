import type { NotebookState } from './notebook-state';
import { For, Show, createEffect, createMemo, onCleanup } from 'solid-js';
import { plainText } from '../model/format';
import { backlinks } from '../model/links';
import { pathBetween } from '../model/omnibox';
import type { NodeId } from '../model/types';
import { plural } from '../util/plural';
import type { Outliner } from './outliner';

export interface RefPopoverRequest {
  id: NodeId;
  x: number;
  y: number;
}

/** Other live mirror copies of `id` and incoming `[[links]]` to its origin. */
export function nodeRefs(o: Outliner, id: NodeId): { origin: NodeId; copies: NodeId[]; links: NodeId[] } {
  if (!o.doc.has(id) || !o.doc.inOutline(id)) return { origin: id, copies: [], links: [] };
  const origin = o.doc.origin(id);
  const copies = o.doc.copies(origin).filter((c) => c !== id && o.doc.inOutline(c));
  const links = backlinks(o.doc, o.text, origin);
  return { origin, copies, links };
}

function reversePathOf(o: Outliner, id: NodeId): string {
  const parts = [...pathBetween(o.doc, id, o.doc.root)].reverse();
  return parts.length ? parts.join(' › ') : 'Главная';
}

/** Quiet `↗ N` counter shown on any node (row or branch title) that has other mirror copies or incoming links. */
export function RefBadge(props: {
  o: Outliner;
  id: NodeId;
  inTitle?: boolean;
  notebook?: NotebookState;
  onOpen: (req: RefPopoverRequest) => void;
}) {
  const total = createMemo(() => {
    props.o.docVersion();
    props.o.rowsVersion();
    const { copies, links } = nodeRefs(props.o, props.id);
    return copies.length + links.length + (props.notebook?.backlinks(props.id).length ?? 0);
  });

  return (
    <Show when={total() > 0}>
      <button
        type="button"
        class="minimal-ref-badge"
        classList={{ 'in-title': !!props.inTitle }}
        data-action="minimal.refs"
        aria-label={`Связи: ${total()}`}
        title={`${total()} ${plural(total(), 'связь', 'связи', 'связей')}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          props.onOpen({ id: props.id, x: rect.right, y: rect.bottom + 6 });
        }}
      >
        <span class="minimal-ref-badge-arrow" aria-hidden="true">↗</span>
        <span>{total()}</span>
      </button>
    </Show>
  );
}

/** Compact popover listing other mirror placements and incoming `[[links]]` without cluttering the outline. */
export function RefPopover(props: {
  o: Outliner;
  request: RefPopoverRequest | null;
  notebook?: NotebookState;
  onClose: () => void;
}) {
  const o = props.o;

  createEffect(() => {
    if (!props.request) return;
    const onPointer = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.minimal-ref-popover, .minimal-ref-badge')) {
        props.onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    });
  });

  const data = createMemo(() => {
    const req = props.request;
    if (!req) return null;
    o.docVersion();
    o.rowsVersion();
    const { origin, copies, links } = nodeRefs(o, req.id);
    const portals = props.notebook?.backlinks(req.id) ?? [];
    if (!copies.length && !links.length && !portals.length) return null;
    return {
      origin,
      portals,
      copies: copies.map((cid) => ({
        id: cid,
        where: reversePathOf(o, cid),
      })),
      links: links.map((lid) => ({
        id: lid,
        title: plainText(o.doc.content(lid).text, true).trim() || 'Без названия',
        where: reversePathOf(o, lid),
      })),
    };
  });

  const openCopy = (copyId: NodeId) => {
    if (!o.doc.has(copyId) || !o.doc.inOutline(copyId)) return;
    const parent = o.doc.get(copyId).parent;
    o.zoomTo(parent === o.doc.root ? null : parent, false);
    const key = o.rows.locate(copyId);
    if (key) o.setFocus({ id: key, caret: 0 });
    props.onClose();
  };

  const openLink = (srcId: NodeId, origin: NodeId) => {
    o.goToBacklink(srcId, origin);
    props.onClose();
  };

  const style = () => {
    const req = props.request;
    if (!req) return {};
    const width = Math.min(340, window.innerWidth - 16);
    const left = Math.max(8, Math.min(req.x - width, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(req.y, window.innerHeight - 240));
    return { left: `${left}px`, top: `${top}px`, width: `${width}px` };
  };

  return (
    <Show when={props.request && data()}>
      {(d) => (
        <div
          class="minimal-ref-popover"
          role="dialog"
          aria-label="Связи узла"
          style={style()}
          onMouseDown={(e) => e.preventDefault()}
        >
          <Show when={d().copies.length}>
            <For each={d().copies}>
              {(copy) => (
                <button
                  type="button"
                  class="minimal-ref-item"
                  onClick={() => openCopy(copy.id)}
                >
                  <span class="minimal-ref-diamond" aria-hidden="true" />
                  <span class="minimal-ref-main">
                    <span class="minimal-ref-title">{copy.where}</span>
                  </span>
                </button>
              )}
            </For>
          </Show>
          <Show when={d().copies.length && d().links.length}>
            <div class="omnibox-divider" role="separator" />
          </Show>
          <Show when={d().links.length}>
            <For each={d().links}>
              {(link) => (
                <button
                  type="button"
                  class="minimal-ref-item"
                  onClick={() => openLink(link.id, d().origin)}
                >
                  <span class="minimal-ref-arrow" aria-hidden="true">↗</span>
                  <span class="minimal-ref-main">
                    <span class="minimal-ref-title">{link.title}</span>
                    <span class="minimal-ref-path">{link.where}</span>
                  </span>
                </button>
              )}
            </For>
          </Show>
          <Show when={d().portals.length}>
            <Show when={d().copies.length || d().links.length}><div class="omnibox-divider" role="separator" /></Show>
            <For each={d().portals}>
              {(portal) => (
                <button type="button" class="minimal-ref-item" onClick={() => {
                  props.notebook?.openBacklink(portal);
                  props.onClose();
                }}>
                  <span class="minimal-ref-arrow" aria-hidden="true">↗</span>
                  <span class="minimal-ref-main">
                    <span class="minimal-ref-title">Лист · {props.notebook?.title(portal.week)}</span>
                  </span>
                </button>
              )}
            </For>
          </Show>
        </div>
      )}
    </Show>
  );
}
