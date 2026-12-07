import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { nanoid } from 'nanoid';
import { erases, inkPoint, makeStroke, NotebookInk, PEN_RADIUS, smoothStrokePoints, TILE_HEIGHT, tilesFor, type Ink, type InkPoint, type NotebookPortal, type Sample, type Stroke, type StrokeChange } from '../model/notebook';
import { drawInk, type InkPalette } from './notebook-draw';
import { NotebookTouch } from './notebook-touch';

type Tool = Ink | 'eraser' | 'portal';
type Gesture = {
  id: number;
  pointerType: string;
  tool: Exclude<Tool, 'portal'>;
  points: InkPoint[];
  predicted: InkPoint[];
  lastSample?: Sample;
  erased: Set<Stroke>;
};

const MIN_COAST_SPEED = 0.06;
const COAST_DECAY_MS = 140;
const MAX_PREDICTION_MS = 32;
const MAX_PREDICTION_DISTANCE = 28;

const tools: { id: Tool; title: string; path: string }[] = [
  { id: 'pen', title: 'Перо', path: 'm4 20 4-1 12-12-3-3L5 16l-1 4M14 7l3 3' },
  { id: 'yellow', title: 'Маркер — важное', path: '' },
  { id: 'red', title: 'Маркер — задачи', path: '' },
  { id: 'green', title: 'Маркер — решения', path: '' },
  { id: 'eraser', title: 'Ластик штрихов', path: 'm8 20-5-5a2 2 0 0 1 0-3l8-8a2 2 0 0 1 3 0l6 6a2 2 0 0 1 0 3l-7 7H8m0-12 8 8m-3 4h8' },
  { id: 'portal', title: 'Поставить портал на полях', path: 'M8 16l8-8m-7 0h7v7 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0' },
];

export function NotebookIcon(props: { filled?: boolean; size?: number }) {
  return (
    <svg width={props.size ?? 19} height={props.size ?? 19} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="5" y="3" width="15" height="18" rx="2" fill={props.filled ? 'currentColor' : 'none'} />
      <path d="M5 8H3m2 4H3m2 4H3" />
      <path d="M10 8h6m-6 4h4" classList={{ 'notebook-icon-cutout': !!props.filled }} />
    </svg>
  );
}

interface NotebookProps {
  title: string;
  ink: NotebookInk;
  inkRevision: number;
  portals: NotebookPortal[];
  readOnly: boolean;
  position: { y?: number };
  portalTitle: (portal: NotebookPortal) => string | null;
  onInk: (change: StrokeChange) => void;
  onPlacePortal: (y: number) => void;
  onFollowPortal: (portal: NotebookPortal) => void;
  onRemovePortal: (portal: NotebookPortal) => void;
  onEngage?: () => void;
  onClose: () => void;
}

export function WeeklyNotebook(props: NotebookProps) {
  const ink = props.ink;
  const [tool, setTool] = createSignal<Tool>('pen');
  const [revision, redrawTiles] = createSignal(0);
  const [erased, setErased] = createSignal<ReadonlySet<Stroke>>(new Set());
  const [size, setSize] = createSignal({ width: 0, height: 0, scale: 1 });
  const [top, setTop] = createSignal(0);
  const [extent, setExtent] = createSignal(0);
  const theme = matchMedia('(prefers-color-scheme: dark)');
  const [palette, setPalette] = createSignal<InkPalette>({ pen: '', yellow: '', red: '', green: '', dark: theme.matches });
  let scroller!: HTMLDivElement;
  let overlay!: HTMLCanvasElement;
  let margin!: HTMLDivElement;
  let probe!: HTMLDivElement;
  let gesture: Gesture | undefined;
  let penId: number | undefined;
  let ignoreTouchUntil = 0;
  let overlayDirty: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  let overlayState = { width: 0, height: 0, scale: 0, top: -1 };
  const touch = new NotebookTouch();
  let touchButton: HTMLButtonElement | null = null;
  let touchTop = 0;
  let momentumFrame = 0;

  const surfaceInUse = () => penId !== undefined || !!gesture || touch.active;
  const clearSelection = () => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  };

  const end = createMemo(() => {
    revision();
    props.inkRevision;
    return props.portals.reduce((max, portal) => Math.max(max, portal.y), ink.end);
  });
  const visibleTiles = createMemo(() => tilesFor(top(), Math.min(extent(), top() + size().height) - 1, 1)
    .filter((tile) => tile * TILE_HEIGHT < extent()));
  const visiblePortals = createMemo(() => {
    const first = visibleTiles()[0];
    const limit = (visibleTiles().at(-1)! + 1) * TILE_HEIGHT;
    return props.portals.filter((portal) => portal.y >= first * TILE_HEIGHT && portal.y < limit);
  });
  const grow = (y: number) => setExtent((current) => Math.max(current, Math.ceil(y / TILE_HEIGHT) * TILE_HEIGHT));
  createEffect(() => {
    const last = props.portals.at(-1);
    if (last) grow(last.y + 20);
  });
  createEffect(() => {
    props.inkRevision;
    grow(ink.end + size().height + 160);
  });
  const refreshScroll = () => setTop(scroller.scrollTop);
  const scrollTo = (y: number) => {
    scroller.scrollTop = y;
    refreshScroll();
  };
  const stopMomentum = () => {
    cancelAnimationFrame(momentumFrame);
    momentumFrame = 0;
  };
  const scrollWithMomentum = (velocity: number) => {
    let position = scroller.scrollTop;
    let previous = performance.now();
    const tick = (time: number) => {
      momentumFrame = 0;
      const elapsed = Math.min(32, Math.max(0, time - previous));
      previous = time;
      position += velocity * elapsed;
      const limit = scroller.scrollHeight - scroller.clientHeight;
      scrollTo(Math.max(0, Math.min(limit, position)));
      velocity *= Math.exp(-elapsed / COAST_DECAY_MS);
      const hasRoom = velocity > 0 ? position < limit : position > 0;
      if (hasRoom && Math.abs(velocity) >= MIN_COAST_SPEED) {
        momentumFrame = requestAnimationFrame(tick);
      }
    };
    if (Math.abs(velocity) >= MIN_COAST_SPEED) momentumFrame = requestAnimationFrame(tick);
  };
  const measure = () => {
    const height = scroller.clientHeight;
    setSize({ width: scroller.clientWidth, height, scale: window.devicePixelRatio || 1 });
    grow(end() + height + 160);
  };
  const readPalette = () => {
    const colors = probe.children;
    setPalette({
      pen: getComputedStyle(colors[0]).color, yellow: getComputedStyle(colors[1]).color,
      red: getComputedStyle(colors[2]).color, green: getComputedStyle(colors[3]).color, dark: theme.matches,
    });
  };

  onMount(() => {
    measure();
    readPalette();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    theme.addEventListener('change', readPalette);
    window.addEventListener('resize', measure);
    const outline = scroller.closest('.minimal-outline')!;
    const openClass = 'notebook-open';
    const lockClass = 'notebook-contact';
    outline.classList.add(openClass);
    const unlock = () => outline.classList.remove(lockClass);
    const isOnPaper = (event: Event) => event.target instanceof Node && scroller.contains(event.target);
    const blurOutsidePaper = () => {
      props.onEngage?.();
      const active = document.activeElement;
      if (active instanceof HTMLElement && outline.contains(active) && !scroller.contains(active)) active.blur();
    };
    const isStaticChromeOrTree = (node: Node | null) => {
      const el = node instanceof Element ? node : node?.parentElement;
      return !!el && outline.contains(el) && !!el.closest('.minimal-topbar, .desk > .main') && !el.closest('[contenteditable]');
    };
    // Keep the tree read-only to native text selection while the notebook is open,
    // allowing selection only inside an explicitly focused editor when the paper is idle.
    const onContact = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (isOnPaper(event)) {
        outline.classList.add(lockClass);
        blurOutsidePaper();
        clearSelection();
      } else if (!surfaceInUse() && (event.pointerType !== 'touch' || event.timeStamp >= ignoreTouchUntil)) {
        unlock();
      }
    };
    const onTouchStart = (event: TouchEvent) => {
      outline.classList.add(lockClass);
      event.preventDefault();
      blurOutsidePaper();
      clearSelection();
    };
    const onKeyStart = (event: KeyboardEvent) => {
      if (!isOnPaper(event) && !surfaceInUse()) unlock();
    };
    const stopSelection = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !outline.contains(target)) return;
      if (surfaceInUse() || outline.classList.contains(lockClass) || isStaticChromeOrTree(target)) event.preventDefault();
    };
    const discardSelection = () => {
      if (surfaceInUse() || outline.classList.contains(lockClass)) {
        clearSelection();
        return;
      }
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      if (isStaticChromeOrTree(selection.anchorNode) || isStaticChromeOrTree(selection.focusNode)) {
        selection.removeAllRanges();
      }
    };
    document.addEventListener('pointerdown', onContact, true);
    document.addEventListener('keydown', onKeyStart, true);
    scroller.addEventListener('touchstart', onTouchStart, { passive: false });
    document.addEventListener('selectstart', stopSelection, true);
    document.addEventListener('selectionchange', discardSelection);
    onCleanup(() => {
      observer.disconnect();
      theme.removeEventListener('change', readPalette);
      window.removeEventListener('resize', measure);
      document.removeEventListener('pointerdown', onContact, true);
      document.removeEventListener('keydown', onKeyStart, true);
      scroller.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('selectstart', stopSelection, true);
      document.removeEventListener('selectionchange', discardSelection);
      outline.classList.remove(openClass);
      unlock();
      stopMomentum();
    });
  });

  createEffect(() => {
    const position = props.position;
    queueMicrotask(() => {
      if (!scroller.isConnected || position !== props.position) return;
      stopMomentum();
      scrollTo(position.y === undefined ? Math.max(0, end() - 52) : Math.max(0, position.y - scroller.clientHeight * 0.3));
    });
  });

  function prepare(canvas: HTMLCanvasElement, height: number, y: number) {
    const { width, scale } = size();
    const pixelsWide = Math.ceil(width * scale);
    const pixelsHigh = Math.ceil(height * scale);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.resetTransform();
    ctx.clearRect(0, 0, pixelsWide, pixelsHigh);
    ctx.setTransform(scale, 0, 0, scale, 0, -y * scale);
    return ctx;
  }

  function Tile({ tile }: { tile: number }) {
    let canvas!: HTMLCanvasElement;
    let rendered: Stroke[] = [];
    let renderedWidth = 0;
    let renderedScale = 0;
    let renderedPalette: InkPalette | undefined;
    const strokes = createMemo(() => {
      revision();
      props.inkRevision;
      const hidden = erased();
      return ink.at(tile).filter((stroke) => !hidden.has(stroke));
    }, [], { equals: (a, b) => a.length === b.length && a.every((stroke, i) => stroke === b[i]) });
    const y = tile * TILE_HEIGHT;
    createEffect(() => {
      const currentSize = size();
      const colors = palette();
      const list = strokes();
      const pixelsWide = Math.ceil(currentSize.width * currentSize.scale);
      const pixelsHigh = Math.ceil(TILE_HEIGHT * currentSize.scale);
      const canAppend = renderedWidth > 0
        && renderedWidth === currentSize.width
        && renderedScale === currentSize.scale
        && renderedPalette === colors
        && canvas.width === pixelsWide
        && canvas.height === pixelsHigh
        && list.length >= rendered.length
        && rendered.every((stroke, i) => list[i] === stroke);
      if (canAppend) {
        if (list.length === rendered.length) return;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(currentSize.scale, 0, 0, currentSize.scale, 0, -y * currentSize.scale);
          for (let i = rendered.length; i < list.length; i++) {
            drawInk(ctx, list[i].points, list[i].ink, colors);
          }
          rendered = list;
          return;
        }
      }
      const ctx = prepare(canvas, TILE_HEIGHT, y);
      if (ctx) for (const stroke of list) drawInk(ctx, stroke.points, stroke.ink, colors);
      rendered = list;
      renderedWidth = currentSize.width;
      renderedScale = currentSize.scale;
      renderedPalette = colors;
    });
    onCleanup(() => { canvas.width = canvas.height = 0; });
    return <canvas ref={canvas} class="notebook-tile" style={{ top: `${y}px`, height: `${TILE_HEIGHT}px` }} aria-hidden="true" />;
  }

  const renderActive = (fullClear = false) => {
    const { width, height, scale } = size();
    const currentTop = top();
    const pixelsWide = Math.ceil(width * scale);
    const pixelsHigh = Math.ceil(height * scale);
    let ctx: CanvasRenderingContext2D | undefined;
    if (
      fullClear
      || overlay.width !== pixelsWide
      || overlay.height !== pixelsHigh
      || overlayState.width !== width
      || overlayState.height !== height
      || overlayState.scale !== scale
      || overlayState.top !== currentTop
    ) {
      ctx = prepare(overlay, height, currentTop);
      overlayState = { width, height, scale, top: currentTop };
      overlayDirty = null;
    } else {
      ctx = overlay.getContext('2d') ?? undefined;
      if (ctx) {
        ctx.setTransform(scale, 0, 0, scale, 0, -currentTop * scale);
        if (overlayDirty) {
          ctx.clearRect(
            overlayDirty.minX,
            overlayDirty.minY,
            overlayDirty.maxX - overlayDirty.minX,
            overlayDirty.maxY - overlayDirty.minY,
          );
          overlayDirty = null;
        }
      }
    }
    if (ctx && gesture && gesture.tool !== 'eraser' && gesture.points.length) {
      const points = gesture.predicted.length ? [...gesture.points, ...gesture.predicted] : gesture.points;
      drawInk(ctx, points, gesture.tool, palette());
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, maxR = PEN_RADIUS;
      for (const [px, py, pr] of points) {
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
        if (pr > maxR) maxR = pr;
      }
      const pad = maxR * 2 + 6;
      overlayDirty = { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
    }
  };
  createEffect(() => {
    size();
    top();
    palette();
    renderActive(true);
  });

  let gestureRect: DOMRect | undefined;
  const locate = (event: PointerEvent) => {
    const rect = gestureRect ?? scroller.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(scroller.clientWidth, event.clientX - rect.left)),
      y: Math.max(0, event.clientY - rect.top + scroller.scrollTop),
      time: event.timeStamp, pressure: event.pointerType === 'pen' ? event.pressure : 0.5,
    };
  };

  const append = (current: Gesture, event: PointerEvent, last = false) => {
    const sample = locate(event);
    if (current.lastSample && sample.time < current.lastSample.time) return;
    const previous = current.points.at(-1);
    if (current.tool === 'eraser') {
      const point: InkPoint = [sample.x, sample.y, 7];
      const from = previous ?? point;
      const before = current.erased.size;
      for (const tile of tilesFor(Math.min(from[1], point[1]) - 7, Math.max(from[1], point[1]) + 7)) {
        for (const stroke of ink.at(tile)) if (!current.erased.has(stroke) && erases(stroke, from, point)) current.erased.add(stroke);
      }
      if (current.erased.size !== before) setErased(new Set(current.erased));
      current.points[0] = point;
    } else {
      const minStep = last ? 0.4 : current.tool === 'pen' ? 1.15 : 2;
      if (previous && Math.hypot(sample.x - previous[0], sample.y - previous[1]) < minStep) return;
      const point = inkPoint(sample, current.tool, previous, current.lastSample);
      if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1]) >= (last ? 0.3 : 0.7)) {
        current.points.push(point);
      }
      if (sample.y + size().height * 0.45 > extent()) grow(sample.y + size().height + 160);
    }
    current.lastSample = sample;
  };

  const placed = (event: PointerEvent) => {
    const { x, y } = locate(event);
    if (x <= margin.clientWidth) {
      props.onPlacePortal(y);
      setTool('pen');
    }
  };

  const save = (change: StrokeChange | undefined) => {
    if (!change) return;
    redrawTiles((n) => n + 1);
    props.onInk(change);
  };

  const contact = (event: PointerEvent) => ({
    id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
  });

  const surfaceDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    stopMomentum();
    if (event.pointerType !== 'touch') {
      touch.block();
      return;
    }
    event.preventDefault();
    clearSelection();
    // Capture on the scroller so a drag across a portal cannot become a native button click.
    scroller.setPointerCapture(event.pointerId);
    touchButton = (event.target as Element).closest('button');
    touchTop = scroller.scrollTop;
    touch.start(contact(event), penId !== undefined || !!gesture || event.timeStamp < ignoreTouchUntil);
  };
  const touchMove = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    const delta = touch.move(contact(event));
    if (!delta) return;
    touchTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, touchTop + delta));
    scrollTo(touchTop);
  };
  const finishTouch = (event: PointerEvent, cancelled: boolean) => {
    if (event.pointerType !== 'touch') return;
    const result = touch.finish(contact(event), cancelled);
    if (!result) return;
    if (cancelled) stopMomentum();
    if (result.velocity) scrollWithMomentum(result.velocity);
    if (!result.tap) return;
    if (touchButton) {
      if (touchButton.contains(document.elementFromPoint(event.clientX, event.clientY))) touchButton.click();
    } else if (tool() === 'portal' && !props.readOnly) placed(event);
  };

  const commitGesture = (cancelled: boolean, releaseEvent?: PointerEvent) => {
    const current = gesture;
    if (!current) return;
    gesture = undefined;
    gestureRect = undefined;
    if (releaseEvent && !cancelled && current.pointerType !== 'pen') {
      append(current, releaseEvent, true);
    }
    if (current.tool === 'eraser') {
      if (!cancelled) save(ink.commit({ add: [], remove: [...current.erased] }));
      setErased(new Set<Stroke>());
    } else if (current.points.length > 0) {
      // Catch up EMA lag to the last valid move sample so short strokes end where the stylus lifted.
      const tail = current.points[current.points.length - 1];
      if (current.lastSample && Math.hypot(current.lastSample.x - tail[0], current.lastSample.y - tail[1]) > 0.4) {
        current.points.push([current.lastSample.x, current.lastSample.y, tail[2]]);
      }
      // Always preserve ink already drawn, even if iPadOS Safari fires pointercancel or lostpointercapture.
      const smoothed = smoothStrokePoints(current.points, current.tool);
      save(ink.commit({ add: [makeStroke(nanoid(), current.tool, smoothed, ink.nextOrder())], remove: [] }));
    }
    renderActive();
  };

  const startStroke = (event: PointerEvent) => {
    if (gesture) commitGesture(false);
    if (event.pointerType === 'pen') penId = event.pointerId;
    try { overlay.setPointerCapture(event.pointerId); } catch { /* Safari may reject capture on rapid strokes */ }
    if (document.activeElement !== scroller) scroller.focus({ preventScroll: true });
    clearSelection();
    if (props.readOnly) return;
    const selected = tool();
    if (selected === 'portal') return placed(event);
    gestureRect = scroller.getBoundingClientRect();
    gesture = { id: event.pointerId, pointerType: event.pointerType, tool: selected, points: [], predicted: [], erased: new Set() };
    append(gesture, event);
    renderActive();
  };

  const pointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    event.preventDefault();
    startStroke(event);
  };

  const pointerMove = (event: PointerEvent) => {
    if (!gesture && event.pointerType === 'pen' && event.pressure > 0 && !props.readOnly && tool() !== 'portal') {
      // Recover strokes if iPadOS Safari drops pointerdown during rapid handwriting.
      startStroke(event);
      return;
    }
    const current = gesture;
    if (current?.id !== event.pointerId || current.pointerType !== event.pointerType) return;
    if (current.pointerType !== 'pen' && !(event.buttons & 1)) {
      finish(event, false, false);
      return;
    }
    const raw = event.getCoalescedEvents?.();
    const events = raw?.length ? raw : [event];
    for (const sample of events) {
      if (current.pointerType !== 'pen' && !(sample.buttons & 1)) continue;
      if (sample.pointerId && sample.pointerId !== current.id) continue;
      append(current, sample);
    }
    current.predicted = [];
    const anchor = current.lastSample;
    if (current.tool !== 'eraser' && anchor) {
      const tipRadius = current.points.at(-1)?.[2] ?? PEN_RADIUS;
      let lastSample = anchor;
      for (const predicted of event.getPredictedEvents?.() ?? []) {
        if (predicted.pointerId && predicted.pointerId !== current.id) break;
        const sample = locate(predicted);
        if (sample.time <= lastSample.time || sample.time - anchor.time > MAX_PREDICTION_MS
          || Math.hypot(sample.x - anchor.x, sample.y - anchor.y) > MAX_PREDICTION_DISTANCE) break;
        current.predicted.push([sample.x, sample.y, tipRadius]);
        lastSample = sample;
      }
    }
    renderActive();
  };

  const finish = (event: PointerEvent, cancelled: boolean, includeRelease = event.pointerType !== 'pen') => {
    if (event.pointerId === penId) {
      penId = undefined;
      ignoreTouchUntil = event.timeStamp + 400;
    }
    const current = gesture;
    if (current?.id !== event.pointerId || current.pointerType !== event.pointerType) return;
    commitGesture(cancelled, includeRelease ? event : undefined);
  };

  const history = (redo: boolean) => {
    if (!props.readOnly && !gesture) save(redo ? ink.redo() : ink.undo());
  };
  const onKey = (event: KeyboardEvent) => {
    stopMomentum();
    if (!(event.metaKey || event.ctrlKey) || event.altKey || !['KeyZ', 'KeyY'].includes(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    history(event.shiftKey || event.code === 'KeyY');
  };

  const action = (label: string, path: string, run: () => void, disabled?: () => boolean) => (
    <button type="button" aria-label={label} title={label} onClick={run} disabled={disabled?.()}>
      <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>
    </button>
  );

  return (
    <section class="weekly-notebook" aria-label="Лист недели" onKeyDown={onKey}>
      <div class="notebook-toolbar" role="group" aria-label="Инструменты листа" onPointerDown={stopMomentum}>
        <span class="notebook-title" title={props.title}>{props.title}</span>
        <Show when={!props.readOnly}>
          <div class="notebook-tools">
            <For each={tools}>{(item) =>
              <button type="button" aria-pressed={tool() === item.id} aria-label={item.title} title={item.title} onClick={() => setTool(item.id)}>
                <Show when={item.path} fallback={<span class={`notebook-swatch ${item.id}`} aria-hidden="true" />}>
                  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d={item.path} /></svg>
                </Show>
              </button>
            }</For>
            {action('Отменить штрих', 'M9 5l-5 5 5 5m-5-5h10a5 5 0 0 1 0 10', () => history(false), () => (revision(), !ink.canUndo))}
            {action('Повторить штрих', 'm15 5 5 5-5 5m5-5H10a5 5 0 0 0 0 10', () => history(true), () => (revision(), !ink.canRedo))}
          </div>
        </Show>
        {action('Закрыть лист', 'm6 6 12 12M18 6 6 18', props.onClose)}
      </div>
      <div ref={probe} class="notebook-colors" aria-hidden="true"><i /><i /><i /><i /></div>
      <div class="notebook-scroll" ref={scroller} tabindex="0" aria-label="Полотно листа" onScroll={refreshScroll} onWheel={stopMomentum}
        on:pointerdown={surfaceDown} on:pointermove={touchMove}
        on:pointerup={(e) => finishTouch(e, false)} onPointerCancel={(e) => finishTouch(e, true)}
        onLostPointerCapture={(e) => { if (e.target === scroller) finishTouch(e, true); }}
        onContextMenu={(event) => event.preventDefault()} on:selectstart={(event) => event.preventDefault()}>
        <div class="notebook-paper" style={{ height: `${extent()}px` }}>
          <For each={visibleTiles()}>{(tile) => <Tile tile={tile} />}</For>
          <canvas ref={overlay} class="notebook-active"
            classList={{ 'marker-light': tool() !== 'pen' && !palette().dark, 'place-portal': tool() === 'portal' }}
            style={{ top: `${top()}px`, height: `${size().height}px` }}
            aria-hidden="true" on:pointerdown={pointerDown} onMouseDown={(event) => event.preventDefault()} on:pointermove={pointerMove}
            on:pointerup={(e) => finish(e, false)} on:pointercancel={(e) => finish(e, true)}
            on:lostpointercapture={(e) => finish(e, true)} />
          <div ref={margin} class="notebook-portals" aria-label="Порталы листа">
            <For each={visiblePortals()}>{(portal) => {
              const title = () => props.portalTitle(portal);
              return (
                <div class="notebook-portal" style={{ top: `${portal.y}px` }}>
                  <Show when={title()}>
                    <button class="notebook-portal-link" type="button" title={title()!}
                      onClick={() => tool() === 'eraser' && !props.readOnly ? props.onRemovePortal(portal) : props.onFollowPortal(portal)}>
                      <span aria-hidden="true">↗</span><span>{title()}</span>
                    </button>
                  </Show>
                  <Show when={!props.readOnly}>
                    <button class="notebook-portal-delete" type="button" aria-label="Удалить портал" title="Удалить портал" onClick={() => props.onRemovePortal(portal)}>×</button>
                  </Show>
                </div>
              );
            }}</For>
          </div>
        </div>
      </div>
    </section>
  );
}
