import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { plainText } from '../model/format';
import { favoriteOmniboxLimit, favoriteOmniboxNodes, searchOmnibox, type OmniboxHit } from '../model/omnibox';
import { nodeOf, type RowKey } from '../model/rows';
import { decorate, parseQuery } from '../model/search';
import type { NodeId } from '../model/types';
import { plural } from '../util/plural';
import type { Outliner } from './outliner';
import { Star } from './TopBar';

export interface OmniboxRequest {
  scope: NodeId | null;
  query: string;
  /** When set, picking a node physically moves these rows into it instead of navigating. */
  moveIds?: RowKey[];
  onPickNode?: (id: NodeId) => void;
}

type Entry =
  | { kind: 'filter'; count: number }
  | { kind: 'favorite'; hit: OmniboxHit }
  | { kind: 'node'; hit: OmniboxHit }
  | { kind: 'create'; text: string };

const shortPath = (path: string[]) => (path.length > 2 ? ['…', ...path.slice(-2)] : path).join(' › ');
const viewportHeight = () => window.visualViewport?.height ?? window.innerHeight;

function HitTitle(props: { text: string; terms: string[] }) {
  const pieces = createMemo(() => decorate(props.text, props.terms));
  return (
    <span class="omnibox-title">
      <For each={pieces()}>
        {(p) => (p.marker ? null : p.hit ? <mark>{p.text}</mark> : p.text)}
      </For>
    </span>
  );
}

/**
 * Unified jump-to-node and scoped search omnibox for the minimal interface.
 * - Default scope is the current branch (shown as a removable chip).
 * - Typing ranks all matching nodes (in scope first, then the rest of the doc).
 * - Enter on a node jumps to it; Tab (or the scope button) narrows search inside that node.
 * - Enter on the filter row shows all matches and their children inside the chosen scope.
 */
export function MinimalOmnibox(props: {
  o: Outliner;
  request: OmniboxRequest | null;
  onClose: () => void;
}) {
  const o = props.o;
  const [scope, setScope] = createSignal<NodeId | null>(null);
  const [query, setQuery] = createSignal('');
  const [active, setActive] = createSignal(0);
  const [favLimit, setFavLimit] = createSignal(favoriteOmniboxLimit(viewportHeight()));
  let input!: HTMLInputElement;

  createEffect(() => {
    const req = props.request;
    if (!req) return;
    setScope(req.scope);
    setQuery(req.query);
    setActive(0);
    const updateLimit = () => setFavLimit(favoriteOmniboxLimit(viewportHeight()));
    updateLimit();
    window.addEventListener('resize', updateLimit);
    window.visualViewport?.addEventListener('resize', updateLimit);
    onCleanup(() => {
      window.removeEventListener('resize', updateLimit);
      window.visualViewport?.removeEventListener('resize', updateLimit);
    });
    queueMicrotask(() => {
      input?.focus();
      input?.select();
    });
  });

  const scopeTitle = createMemo(() => {
    const id = scope();
    if (!id || !o.doc.has(id)) return null;
    return plainText(o.doc.content(id).text, true).trim() || 'Без названия';
  });

  const parsed = createMemo(() => parseQuery(query().trim()));

  const moveIds = () => props.request?.moveIds ?? null;
  const isMove = () => !!moveIds()?.length;
  const isPortal = () => !!props.request?.onPickNode;
  const pickOnly = () => isMove() || isPortal();
  const moveOrigins = createMemo(() => {
    const ids = moveIds();
    if (!ids?.length) return new Set<NodeId>();
    const set = new Set<NodeId>();
    for (const k of ids) {
      const nid = nodeOf(k);
      if (o.doc.has(nid)) set.add(o.doc.origin(nid));
    }
    return set;
  });
  const canMoveInto = (target: NodeId) => {
    const origins = moveOrigins();
    if (!origins.size || !o.doc.has(target)) return true;
    for (const src of origins) {
      if (target === src || o.doc.within(target, src)) return false;
    }
    return true;
  };

  const results = createMemo(() => {
    o.rowsVersion();
    const q = query().trim();
    if (!q) return null;
    const res = searchOmnibox(o.doc, o.tags, o.text, q, isMove() ? null : scope());
    if (!isMove()) return res;
    return {
      ...res,
      inScope: res.inScope.filter((h) => canMoveInto(h.id)),
      outside: res.outside.filter((h) => canMoveInto(h.id)),
    };
  });

  const favorites = createMemo(() => {
    o.rowsVersion();
    if (query().trim()) return [];
    const list = favoriteOmniboxNodes(o.doc, o.favoriteNodes(), favLimit());
    return isMove() ? list.filter((h) => canMoveInto(h.id)) : list;
  });

  const recents = createMemo(() => {
    o.rowsVersion();
    if (query().trim()) return [];
    const seen = new Set(favorites().map((h) => h.id));
    const current = o.zoom();
    if (current) seen.add(current);
    const ids = o.recentPlaces().filter((id) => !seen.has(id) && (!isMove() || canMoveInto(id)));
    return favoriteOmniboxNodes(o.doc, ids, 3);
  });

  const canCreate = () => !o.readOnly && query().trim().length > 0;
  const hasResultHits = () => {
    const r = results();
    return !!r && (r.inScope.length > 0 || r.outside.length > 0);
  };
  const showFilterRow = () => !pickOnly() && (hasResultHits() || !canCreate());

  const entries = createMemo<Entry[]>(() => {
    const r = results();
    if (!r) {
      return [
        ...favorites().map((hit): Entry => ({ kind: 'favorite', hit })),
        ...recents().map((hit): Entry => ({ kind: 'favorite', hit })),
      ];
    }
    const list: Entry[] = [];
    if (showFilterRow()) list.push({ kind: 'filter', count: r.scopeTotal });
    for (const hit of r.inScope) list.push({ kind: 'node', hit });
    for (const hit of r.outside) list.push({ kind: 'node', hit });
    if (canCreate()) list.push({ kind: 'create', text: query().trim() });
    return list;
  });

  createEffect(() => {
    const len = entries().length;
    if (active() >= len) setActive(Math.max(0, len - 1));
  });

  const applyFilter = () => {
    const q = query().trim();
    if (!q) return;
    const targetScope = scope();
    if (targetScope !== o.zoom()) o.zoomTo(targetScope, false);
    o.setQuery(q, true, true);
    props.onClose();
  };

  const jump = (id: NodeId) => {
    o.jumpToNode(id);
    props.onClose();
  };

  const openFavorite = (id: NodeId) => {
    o.settleTitle();
    o.setFocus(null);
    o.select(null);
    o.zoomTo(id, true);
    props.onClose();
  };

  const scopeInto = (id: NodeId) => {
    setScope(id);
    setQuery('');
    setActive(0);
    input?.focus();
  };

  const pickTarget = (id: NodeId, mode: 'node' | 'favorite' | 'recent') => {
    const pick = props.request?.onPickNode;
    if (pick) {
      pick(id);
      props.onClose();
      return;
    }
    const moving = moveIds();
    if (moving?.length) {
      o.moveRowsTo(moving, id);
      props.onClose();
      return;
    }
    if (mode === 'node') jump(id);
    else openFavorite(id);
  };

  const createInInbox = () => {
    const text = query().trim();
    if (!text || o.readOnly) return;
    const id = o.createInInbox(text);
    if (!id) return;
    pickTarget(id, 'node');
  };

  const activate = (entry: Entry | undefined) => {
    if (!entry) return;
    if (entry.kind === 'filter') applyFilter();
    else if (entry.kind === 'create') createInInbox();
    else pickTarget(entry.hit.id, entry.kind === 'favorite' ? 'favorite' : 'node');
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const list = entries();
    if (e.key === 'Escape') {
      e.preventDefault();
      return props.onClose();
    }
    if (e.key === 'Backspace' && !query() && scope() !== null) {
      e.preventDefault();
      setScope(null);
      setActive(0);
      return;
    }
    if (e.key === 'ArrowDown' && list.length) {
      e.preventDefault();
      setActive((i) => (i + 1) % list.length);
      return;
    }
    if (e.key === 'ArrowUp' && list.length) {
      e.preventDefault();
      setActive((i) => (i - 1 + list.length) % list.length);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      activate(list[active()]);
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey && !pickOnly()) {
      const cur = list[active()];
      if (cur && cur.kind !== 'filter' && cur.kind !== 'create') {
        e.preventDefault();
        scopeInto(cur.hit.id);
      }
    }
  };

  // Close on Escape even if focus drifted inside the modal.
  createEffect(() => {
    if (!props.request) return;
    const onWinKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onWinKey);
    onCleanup(() => window.removeEventListener('keydown', onWinKey));
  });

  const renderNodeRow = (hit: OmniboxHit, idx: () => number, mode: 'node' | 'favorite' | 'recent' = 'node') => (
    <div
      role="option"
      class="omnibox-item"
      classList={{ active: active() === idx() }}
      aria-selected={active() === idx()}
      onPointerMove={() => active() !== idx() && setActive(idx())}
      onClick={() => pickTarget(hit.id, mode)}
    >
      <Show when={mode === 'favorite'}>
        <span class="omnibox-fav-icon" aria-hidden="true"><Star filled size={13} /></span>
      </Show>
      <Show when={mode === 'recent'}>
        <svg class="omnibox-recent-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      </Show>
      <Show when={mode === 'node'}>
        <span class="omnibox-dot" classList={{ branch: hit.hasChildren }} aria-hidden="true" />
      </Show>
      <span class="omnibox-main">
        <HitTitle text={hit.title} terms={parsed().terms} />
        <Show when={hit.path.length}>
          <span class="omnibox-path">{mode === 'node' ? shortPath(hit.path) : hit.path.join(' › ')}</span>
        </Show>
      </span>
      <Show when={!pickOnly()}>
      <button
        type="button"
        class="omnibox-scope-btn"
        title={`Искать внутри «${hit.title}» (Tab)`}
        aria-label={`Искать внутри «${hit.title}»`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          scopeInto(hit.id);
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      </button>
      </Show>
    </div>
  );

  return (
    <Show when={props.request}>
      <div class="omnibox-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
        <div class="omnibox" role="dialog" aria-modal="true" aria-label={isPortal() ? 'Выбрать узел для портала' : isMove() ? 'Переместить в узел' : 'Поиск и переход'}>
          <div class="omnibox-input-row">
            <svg class="omnibox-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <Show when={isMove()} fallback={
              <Show when={scopeTitle()}>
                {(title) => (
                  <span class="omnibox-chip">
                    <span class="omnibox-chip-label">{title()}</span>
                    <button
                      type="button"
                      class="omnibox-chip-clear"
                      aria-label="Искать по всему документу"
                      title="Искать по всему документу"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setScope(null);
                        setActive(0);
                        input?.focus();
                      }}
                    >×</button>
                  </span>
                )}
              </Show>
            }>
              <span class="omnibox-chip">
                <span class="omnibox-chip-label">
                  {(moveIds()?.length ?? 0) > 1 ? `Переместить (${moveIds()!.length})` : 'Переместить'}
                </span>
              </span>
            </Show>
            <input
              ref={input}
              class="omnibox-input"
              type="text"
              value={query()}
              placeholder={isPortal() ? 'Найти узел для портала…' : isMove() ? 'Куда переместить…' : scopeTitle() ? 'Поиск внутри узла или переход…' : 'Перейти к узлу или найти…'}
              aria-label={isPortal() ? 'Узел для портала' : isMove() ? 'Выбрать узел назначения' : 'Поиск и переход к узлу'}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
            />
            <Show when={query()}>
              <button
                type="button"
                class="omnibox-clear"
                aria-label="Очистить запрос"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery('');
                  setActive(0);
                  input?.focus();
                }}
              >×</button>
            </Show>
          </div>

          <div class="omnibox-list" role="listbox" aria-label="Результаты поиска">
            <Show when={results()} fallback={
              <Show when={favorites().length || recents().length} fallback={<p class="omnibox-empty">Введите слово или #тег</p>}>
                <For each={favorites()}>{(hit, i) => renderNodeRow(hit, i, 'favorite')}</For>
                <Show when={favorites().length && recents().length}>
                  <div class="omnibox-divider" role="separator" />
                </Show>
                <For each={recents()}>{(hit, i) => renderNodeRow(hit, () => favorites().length + i(), 'recent')}</For>
              </Show>
            }>
              {(r) => (
                <>
                  <Show when={showFilterRow()}>
                    <div
                      role="option"
                      class="omnibox-item omnibox-action"
                      classList={{ active: active() === 0 }}
                      aria-selected={active() === 0}
                      onPointerMove={() => active() !== 0 && setActive(0)}
                      onClick={applyFilter}
                    >
                      <svg class="omnibox-action-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                      </svg>
                      <span class="omnibox-action-label">
                        {scopeTitle() ? `Показать совпадения в «${scopeTitle()}»` : 'Показать все совпадения'}
                      </span>
                      <span class="omnibox-count">
                        {r().scopeTotal} {plural(r().scopeTotal, 'пункт', 'пункта', 'пунктов')}
                      </span>
                    </div>
                  </Show>

                  <Show when={r().inScope.length}>
                    <Show when={!pickOnly()}>
                      <div class="omnibox-section">{scopeTitle() ? `Внутри «${scopeTitle()}»` : 'Перейти к узлу'}</div>
                    </Show>
                    <For each={r().inScope}>{(hit, i) => renderNodeRow(hit, () => (showFilterRow() ? i() + 1 : i()))}</For>
                  </Show>

                  <Show when={r().outside.length}>
                    <Show when={!pickOnly()}>
                      <div class="omnibox-section">В остальном документе</div>
                    </Show>
                    <For each={r().outside}>{(hit, i) => renderNodeRow(hit, () => (showFilterRow() ? i() + 1 + r().inScope.length : i() + r().inScope.length))}</For>
                  </Show>

                  <Show when={canCreate()}>
                    {(() => {
                      const idx = () => (showFilterRow() ? 1 : 0) + r().inScope.length + r().outside.length;
                      return (
                        <>
                          <Show when={hasResultHits()}>
                            <div class="omnibox-divider" role="separator" />
                          </Show>
                          <div
                            role="option"
                            class="omnibox-item omnibox-action omnibox-create"
                            classList={{ active: active() === idx() }}
                            aria-selected={active() === idx()}
                            onPointerMove={() => active() !== idx() && setActive(idx())}
                            onClick={createInInbox}
                          >
                            <svg class="omnibox-action-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="M12 5v14M5 12h14" />
                            </svg>
                            <span class="omnibox-action-label">Создать «{query().trim()}»</span>
                            <span class="omnibox-count">в Inbox</span>
                          </div>
                        </>
                      );
                    })()}
                  </Show>

                  <Show when={!hasResultHits() && !canCreate()}>
                    <p class="omnibox-empty">Ничего не найдено</p>
                  </Show>
                </>
              )}
            </Show>
          </div>

          <div class="omnibox-footer" aria-hidden="true">
            <Show when={pickOnly()} fallback={
              <>
                <span>Enter — перейти / фильтр</span>
                <span>Tab — искать внутри узла</span>
                <span>Esc — закрыть</span>
              </>
            }>
              <span>{isPortal() ? 'Enter — поставить портал' : 'Enter — переместить сюда'}</span>
              <span>Esc — отмена</span>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
