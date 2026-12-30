import { For, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import { isDark } from './appearance';
import { nanoid } from 'nanoid';
import {
  erases, inkPoint, makeStroke, NOTEBOOK_COLUMN_RIGHT, NOTEBOOK_MARGIN, NotebookInk, PEN_RADIUS,
  resolvePortalTops, smoothStrokePoints, TILE_HEIGHT, TILE_WIDTH, tilesFor, tilesForX, tileKey,
  type Ink, type InkPoint, type NotebookPortal, type NotebookTocItem, type Sample, type Stroke, type StrokeChange,
} from '../model/notebook';
import { drawInk, type InkPalette } from './notebook-draw';
import { NotebookTouch } from './notebook-touch';
import {
  hasNativePencilKit, isCanvasObscured, postPencilMessage, readBridgePalette, registerPencilCallbacks, serializeStroke,
  type BridgePortal, type BridgeRect,
} from './pencilkit-bridge';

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
type PanDrag = { id: number; lastX: number; lastY: number };

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 1;
const GRID_STEP = 28;
const MIN_COAST_SPEED = 0.06;
const COAST_DECAY_MS = 140;
const MAX_PREDICTION_MS = 32;
const MAX_PREDICTION_DISTANCE = 28;

const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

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

export interface NotebookView {
  panX: number;
  panY: number;
  zoom: number;
  tool: Tool;
}

interface NotebookProps {
  sheetId?: string;
  title: string;
  ink: NotebookInk;
  inkRevision: number;
  portals: NotebookPortal[];
  toc: NotebookTocItem[];
  readOnly: boolean;
  position: { y?: number };
  portalTitle: (portal: NotebookPortal) => string | null;
  onInk: (change: StrokeChange) => void;
  onPlacePortal: (y: number) => void;
  onFollowPortal: (portal: NotebookPortal) => void;
  onRemovePortal: (portal: NotebookPortal) => void;
  onEngage?: () => void;
  view?: NotebookView;
  onView: (view: NotebookView) => void;
}

export function WeeklyNotebook(props: NotebookProps) {
  const ink = props.ink;
  const view = props.view;
  const sheetId = props.sheetId ?? props.title;
  const nativePencil = hasNativePencilKit();
  let bridgeMounted = false;
  let lastFrameKey = '';
  let lastInkRevision = props.inkRevision;
  const initialEnd = props.portals.reduce((max, portal) => Math.max(max, portal.y), ink.end);
  const initialPos = props.position;
  let handledPosition = initialPos;
  const fallbackHeight = typeof window !== 'undefined' ? window.innerHeight : 720;
  const startPanX = initialPos.y !== undefined ? 0 : (view?.panX ?? 0);
  const startPanY = initialPos.y !== undefined
    ? Math.max(0, initialPos.y - fallbackHeight * 0.3)
    : (view ? Math.max(0, view.panY) : Math.max(0, initialEnd - 52));
  const startZoom = initialPos.y !== undefined ? 1 : clampZoom(view?.zoom ?? 1);
  const [tool, setTool] = createSignal<Tool>(view?.tool ?? 'pen');
  const [revision, redrawTiles] = createSignal(0);
  const [erased, setErased] = createSignal<ReadonlySet<Stroke>>(new Set());
  const [size, setSize] = createSignal({ width: 0, height: 0, scale: 1 });
  const [panX, setPanX] = createSignal(startPanX);
  const [panY, setPanY] = createSignal(startPanY);
  const [zoom, setZoom] = createSignal(startZoom);
  onCleanup(() => props.onView({ panX: panX(), panY: panY(), zoom: zoom(), tool: tool() }));
  const [spacePan, setSpacePan] = createSignal(false);
  const [tocOpen, setTocOpen] = createSignal(false);
  const [tocStyle, setTocStyle] = createSignal({ top: '0px', left: '0px', 'max-height': '320px' });
  const [topBarSlot, setTopBarSlot] = createSignal<HTMLElement | null>(null);
  const [palette, setPalette] = createSignal<InkPalette>({ pen: '', yellow: '', red: '', green: '', dark: isDark() });
  let scroller!: HTMLDivElement;
  let overlay!: HTMLCanvasElement;
  let probe!: HTMLDivElement;
  let tocButton: HTMLButtonElement | undefined;
  let tocPopover: HTMLDivElement | undefined;
  let gesture: Gesture | undefined;
  let panDrag: PanDrag | undefined;
  let penId: number | undefined;
  let suppressPaperPointerId: number | undefined;
  let suppressNextTouch = false;
  let ignoreTouchUntil = 0;
  let overlayDirty: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  let overlayState = { width: 0, height: 0, scale: 0, panX: NaN, panY: NaN, zoom: 0 };
  const touch = new NotebookTouch();
  let touchButton: HTMLButtonElement | null = null;
  let momentumFrame = 0;

  const surfaceInUse = () => penId !== undefined || !!gesture || !!panDrag || touch.active;
  const clearSelection = () => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  };

  const setCamera = (x: number, y: number, z: number) => {
    batch(() => {
      setPanX(x);
      setPanY(Math.max(0, y));
      setZoom(clampZoom(z));
    });
  };

  const setCameraFromUI = (x: number, y: number, z: number, animated = true) => {
    const nextY = Math.max(0, y);
    const nextZ = clampZoom(z);
    setCamera(x, nextY, nextZ);
    if (nativePencil && bridgeMounted) {
      postPencilMessage({ type: 'camera', sheetId, panX: x, panY: nextY, zoom: nextZ, animated });
    }
  };

  const resolvedPortals = (): BridgePortal[] => {
    const out: BridgePortal[] = [];
    for (const portal of props.portals) {
      const label = props.portalTitle(portal);
      if (label) out.push({ id: portal.id, y: portal.y, title: label });
    }
    return out;
  };

  const readCanvasRect = (): BridgeRect => {
    const r = scroller.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  };

  const syncNativeFrame = (force = false) => {
    if (!nativePencil || !bridgeMounted || !scroller?.isConnected) return;
    const rect = readCanvasRect();
    const obscured = isCanvasObscured(scroller);
    const key = `${Math.round(rect.x * 2)}:${Math.round(rect.y * 2)}:${Math.round(rect.width * 2)}:${Math.round(rect.height * 2)}:${obscured ? 1 : 0}`;
    if (!force && key === lastFrameKey) return;
    lastFrameKey = key;
    postPencilMessage({ type: 'frame', sheetId, rect, obscured });
  };

  const end = createMemo(() => {
    revision();
    props.inkRevision;
    return props.portals.reduce((max, portal) => Math.max(max, portal.y), ink.end);
  });

  const visibleTileKeys = createMemo(() => {
    revision();
    props.inkRevision;
    const { width, height } = size();
    if (!width || !height) return [] as string[];
    const z = zoom();
    const x0 = panX();
    const y0 = panY();
    const xs = tilesForX(x0, x0 + width / z, 1);
    const ys = tilesFor(y0, y0 + height / z, 1);
    const keys: string[] = [];
    for (const ty of ys) {
      for (const tx of xs) {
        if (ink.has(tx, ty)) keys.push(tileKey(tx, ty));
      }
    }
    return keys;
  }, [], { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });

  const tocItems = () => props.toc;

  const positionToc = () => {
    const btn = tocButton;
    if (!btn) return;
    const btnRect = btn.getBoundingClientRect();
    const top = Math.round(btnRect.bottom + 6);
    const popWidth = tocPopover?.offsetWidth || 220;
    let left = Math.round(btnRect.left);
    if (left + popWidth > window.innerWidth - 8) {
      left = Math.round(btnRect.right - popWidth);
    }
    left = Math.max(8, Math.min(left, window.innerWidth - popWidth - 8));
    const maxHeight = Math.max(
      120,
      Math.min(320, Math.floor(window.innerHeight * 0.5), window.innerHeight - top - 12),
    );
    setTocStyle({ top: `${top}px`, left: `${left}px`, 'max-height': `${maxHeight}px` });
  };

  createEffect(() => {
    if (!tocItems().length && tocOpen()) setTocOpen(false);
  });

  createEffect(() => {
    if (!tocOpen()) return;
    positionToc();
    const frame = requestAnimationFrame(positionToc);
    const onRelayout = () => positionToc();
    window.addEventListener('resize', onRelayout);
    window.addEventListener('scroll', onRelayout, true);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onRelayout);
      window.removeEventListener('scroll', onRelayout, true);
    });
  });

  const visiblePortals = createMemo(() => {
    const { height } = size();
    if (!height) return props.portals;
    const z = zoom();
    const y0 = panY();
    const min = Math.max(0, y0 - TILE_HEIGHT);
    const max = y0 + height / z + TILE_HEIGHT;
    return props.portals.filter((portal) => portal.y >= min && portal.y <= max);
  });

  const measuredHeights = new Map<string, number>();
  const [portalHeightsTick, setPortalHeightsTick] = createSignal(0);
  const portalEls = new Map<string, HTMLElement>();
  const portalIdByEl = new WeakMap<Element, string>();

  const updateMeasuredHeight = (id: string, next: number) => {
    if (!Number.isFinite(next) || next <= 0) return;
    const prev = measuredHeights.get(id);
    if (prev === undefined || Math.abs(prev - next) >= 0.5) {
      measuredHeights.set(id, next);
      setPortalHeightsTick((t) => t + 1);
    }
  };

  const portalResizeObserver = typeof ResizeObserver === 'undefined'
    ? null
    : new ResizeObserver((entries) => {
        for (const entry of entries) {
          const id = portalIdByEl.get(entry.target);
          if (!id) continue;
          const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
          updateMeasuredHeight(id, height);
        }
      });

  onCleanup(() => {
    portalResizeObserver?.disconnect();
    portalEls.clear();
    measuredHeights.clear();
  });

  const bindPortalEl = (id: string, el: HTMLDivElement) => {
    portalEls.set(id, el);
    portalIdByEl.set(el, id);
    portalResizeObserver?.observe(el);
    queueMicrotask(() => {
      if (portalEls.get(id) === el) {
        updateMeasuredHeight(id, el.getBoundingClientRect().height);
      }
    });
    onCleanup(() => {
      portalResizeObserver?.unobserve(el);
      if (portalEls.get(id) === el) {
        portalEls.delete(id);
        measuredHeights.delete(id);
        setPortalHeightsTick((t) => t + 1);
      }
    });
  };

  const portalTops = createMemo(() => {
    portalHeightsTick();
    const z = zoom();
    const y0 = panY();
    const items: { id: string; anchorY: number; height: number }[] = [];
    for (const portal of visiblePortals()) {
      if (!props.portalTitle(portal)) continue;
      items.push({
        id: portal.id,
        anchorY: (portal.y - y0) * z,
        height: measuredHeights.get(portal.id) ?? 28,
      });
    }
    return resolvePortalTops(items);
  });

  const guideBounds = createMemo(() => {
    const z = zoom();
    const top = Math.max(0, Math.floor(panY() / 512) * 512 - 512);
    const height = Math.ceil((size().height / z) / 512) * 512 + 1536;
    return { top, height };
  });

  const isZoomedOut = () => zoom() < 0.999;
  const isAwayFromMargin = () => Math.abs(panX()) > 24 || isZoomedOut();

  const stopMomentum = () => {
    cancelAnimationFrame(momentumFrame);
    momentumFrame = 0;
  };

  const coastWithMomentum = (vx: number, vy: number) => {
    let curVx = vx;
    let curVy = vy;
    let previous = performance.now();
    const tick = (time: number) => {
      momentumFrame = 0;
      const elapsed = Math.min(32, Math.max(0, time - previous));
      previous = time;
      const z = zoom();
      const nextX = panX() + (curVx * elapsed) / z;
      const rawY = panY() + (curVy * elapsed) / z;
      const nextY = Math.max(0, rawY);
      if (rawY <= 0 && curVy < 0) curVy = 0;
      setCamera(nextX, nextY, z);
      const decay = Math.exp(-elapsed / COAST_DECAY_MS);
      curVx *= decay;
      curVy *= decay;
      if (Math.hypot(curVx, curVy) >= MIN_COAST_SPEED) {
        momentumFrame = requestAnimationFrame(tick);
      }
    };
    if (Math.hypot(curVx, curVy) >= MIN_COAST_SPEED) {
      momentumFrame = requestAnimationFrame(tick);
    }
  };

  const zoomAt = (screenX: number, screenY: number, factor: number) => {
    const z0 = zoom();
    const z1 = clampZoom(z0 * factor);
    if (z1 === z0) return;
    const wx = panX() + screenX / z0;
    const wy = panY() + screenY / z0;
    setCamera(wx - screenX / z1, wy - screenY / z1, z1);
  };

  const resetZoom = () => {
    stopMomentum();
    const { width, height } = size();
    const z0 = zoom();
    const z1 = clampZoom(1);
    if (z1 === z0) return;
    const wx = panX() + (width / 2) / z0;
    const wy = panY() + (height / 2) / z0;
    setCameraFromUI(wx - (width / 2) / z1, wy - (height / 2) / z1, z1, true);
  };

  const goHome = () => {
    stopMomentum();
    setTocOpen(false);
    setCameraFromUI(0, Math.max(0, end() - 52), 1, true);
  };

  const jumpToPortal = (portal: NotebookPortal) => {
    stopMomentum();
    setTocOpen(false);
    setCameraFromUI(0, Math.max(0, portal.y - scroller.clientHeight * 0.3), 1, true);
  };

  const measure = () => {
    setSize({ width: scroller.clientWidth, height: scroller.clientHeight, scale: window.devicePixelRatio || 1 });
    syncNativeFrame();
  };
  const readPalette = () => {
    const colors = probe.children;
    setPalette({
      pen: getComputedStyle(colors[0]).color, yellow: getComputedStyle(colors[1]).color,
      red: getComputedStyle(colors[2]).color, green: getComputedStyle(colors[3]).color, dark: isDark(),
    });
  };

  onMount(() => {
    measure();
    if (initialPos.y !== undefined && scroller.clientHeight > 0) {
      setCamera(0, Math.max(0, initialPos.y - scroller.clientHeight * 0.3), 1);
    }
    createEffect(readPalette);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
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
    const onContact = (event: PointerEvent) => {
      if (tocOpen()) {
        const target = event.target as Node | null;
        if (target && !tocPopover?.contains(target) && !tocButton?.contains(target)) {
          setTocOpen(false);
          if (isOnPaper(event)) {
            suppressPaperPointerId = event.pointerId;
            if (event.pointerType === 'touch') suppressNextTouch = true;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
      }
      if (event.button !== 0) return;
      if (isOnPaper(event)) {
        outline.classList.add(lockClass);
        blurOutsidePaper();
        clearSelection();
      } else if (!surfaceInUse() && (event.pointerType !== 'touch' || event.timeStamp >= ignoreTouchUntil)) {
        unlock();
      }
    };
    const onPointerDone = (event: PointerEvent) => {
      if (suppressPaperPointerId === event.pointerId) {
        suppressPaperPointerId = undefined;
      }
    };
    const onTouchStart = (event: TouchEvent) => {
      if (tocOpen() || suppressNextTouch) {
        setTocOpen(false);
        suppressNextTouch = false;
        event.preventDefault();
        return;
      }
      outline.classList.add(lockClass);
      event.preventDefault();
      blurOutsidePaper();
      clearSelection();
    };
    const preventGesture = (event: Event) => event.preventDefault();
    const onKeyStart = (event: KeyboardEvent) => {
      if (!isOnPaper(event) && !surfaceInUse()) unlock();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePan(false);
    };
    const onBlurWindow = () => setSpacePan(false);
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
    document.addEventListener('pointerup', onPointerDone, true);
    document.addEventListener('pointercancel', onPointerDone, true);
    document.addEventListener('keydown', onKeyStart, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlurWindow);
    scroller.addEventListener('touchstart', onTouchStart, { passive: false });
    scroller.addEventListener('gesturestart', preventGesture, { passive: false });
    scroller.addEventListener('gesturechange', preventGesture, { passive: false });
    document.addEventListener('selectstart', stopSelection, true);
    document.addEventListener('selectionchange', discardSelection);
    let frameRaf = 0;
    const scheduleNativeFrame = () => {
      if (!nativePencil || !bridgeMounted) return;
      if (frameRaf) return;
      frameRaf = requestAnimationFrame(() => {
        frameRaf = 0;
        syncNativeFrame();
      });
    };
    let unregisterBridge: (() => void) | undefined;
    let overlayObserver: MutationObserver | undefined;
    if (nativePencil) {
      setTopBarSlot(document.querySelector<HTMLElement>('.minimal-topbar .notebook-topbar-slot'));
      readPalette();
      const rect = readCanvasRect();
      const obscured = isCanvasObscured(scroller);
      lastFrameKey = `${Math.round(rect.x * 2)}:${Math.round(rect.y * 2)}:${Math.round(rect.width * 2)}:${Math.round(rect.height * 2)}:${obscured ? 1 : 0}`;
      bridgeMounted = true;
      postPencilMessage({
        type: 'mount',
        sheetId,
        rect,
        obscured,
        panX: panX(),
        panY: panY(),
        zoom: zoom(),
        tool: tool(),
        readOnly: props.readOnly,
        palette: readBridgePalette(scroller, palette()),
        strokes: ink.allStrokes().map(serializeStroke),
        portals: resolvedPortals(),
      });
      unregisterBridge = registerPencilCallbacks({
        onStrokeChange: (payload) => {
          if (payload.sheetId !== sheetId || props.readOnly) return;
          const added: Stroke[] = [];
          for (const item of payload.add) {
            if (!item.points.length) continue;
            added.push(makeStroke(item.id, item.ink, item.points, ink.nextOrder(), item.color));
          }
          const removed: Stroke[] = [];
          for (const id of payload.remove) {
            const existing = ink.get(id);
            if (existing) removed.push(existing);
          }
          save(ink.commit({ add: added, remove: removed }));
        },
        onCameraChange: (payload) => {
          if (payload.sheetId !== sheetId) return;
          setCamera(payload.panX, payload.panY, payload.zoom);
        },
        onPlacePortal: (payload) => {
          if (payload.sheetId !== sheetId || props.readOnly) return;
          props.onPlacePortal(payload.y);
          setTool('pen');
        },
        onFollowPortal: (payload) => {
          if (payload.sheetId !== sheetId) return;
          const portal = props.portals.find((p) => p.id === payload.id);
          if (portal) props.onFollowPortal(portal);
        },
        onRemovePortal: (payload) => {
          if (payload.sheetId !== sheetId || props.readOnly) return;
          const portal = props.portals.find((p) => p.id === payload.id);
          if (portal) props.onRemovePortal(portal);
        },
        onToolChange: (payload) => {
          if (payload.sheetId !== sheetId) return;
          setTool(payload.tool);
        },
        onUndoRedo: (payload) => {
          if (payload.sheetId !== sheetId) return;
          history(payload.redo);
        },
        onEngage: (payload) => {
          if (payload.sheetId !== sheetId) return;
          setTocOpen(false);
          blurOutsidePaper();
          clearSelection();
        },
      });
      overlayObserver = new MutationObserver(scheduleNativeFrame);
      overlayObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'open', 'style', 'hidden', 'aria-hidden'],
      });
      window.addEventListener('scroll', scheduleNativeFrame, true);
      window.visualViewport?.addEventListener('resize', scheduleNativeFrame);
      window.visualViewport?.addEventListener('scroll', scheduleNativeFrame);
    }
    onCleanup(() => {
      if (frameRaf) cancelAnimationFrame(frameRaf);
      overlayObserver?.disconnect();
      unregisterBridge?.();
      if (nativePencil && bridgeMounted) {
        bridgeMounted = false;
        window.removeEventListener('scroll', scheduleNativeFrame, true);
        window.visualViewport?.removeEventListener('resize', scheduleNativeFrame);
        window.visualViewport?.removeEventListener('scroll', scheduleNativeFrame);
        postPencilMessage({ type: 'unmount', sheetId });
      }
      observer.disconnect();
      window.removeEventListener('resize', measure);
      document.removeEventListener('pointerdown', onContact, true);
      document.removeEventListener('pointerup', onPointerDone, true);
      document.removeEventListener('pointercancel', onPointerDone, true);
      document.removeEventListener('keydown', onKeyStart, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlurWindow);
      scroller.removeEventListener('touchstart', onTouchStart);
      scroller.removeEventListener('gesturestart', preventGesture);
      scroller.removeEventListener('gesturechange', preventGesture);
      document.removeEventListener('selectstart', stopSelection, true);
      document.removeEventListener('selectionchange', discardSelection);
      outline.classList.remove(openClass);
      unlock();
      stopMomentum();
    });
  });

  createEffect(() => {
    const position = props.position;
    if (position === handledPosition) return;
    handledPosition = position;
    if (position.y === undefined) return;
    queueMicrotask(() => {
      if (!scroller.isConnected || position !== props.position) return;
      stopMomentum();
      const targetY = Math.max(0, position.y! - scroller.clientHeight * 0.3);
      setCameraFromUI(0, targetY, 1, false);
    });
  });

  if (nativePencil) {
    createEffect(() => {
      const activeTool = tool();
      const readOnly = props.readOnly;
      if (!bridgeMounted) return;
      postPencilMessage({ type: 'tool', sheetId, tool: activeTool, readOnly });
    });
    createEffect(() => {
      const colors = palette();
      if (!bridgeMounted || !scroller?.isConnected) return;
      postPencilMessage({ type: 'theme', sheetId, palette: readBridgePalette(scroller, colors) });
    });
    createEffect(() => {
      const portals = resolvedPortals();
      if (!bridgeMounted) return;
      postPencilMessage({ type: 'portals', sheetId, portals });
    });
    createEffect(() => {
      const rev = props.inkRevision;
      if (!bridgeMounted || rev === lastInkRevision) return;
      lastInkRevision = rev;
      postPencilMessage({ type: 'strokes', sheetId, strokes: ink.allStrokes().map(serializeStroke) });
    });
    createEffect(() => {
      tocOpen();
      if (!bridgeMounted) return;
      queueMicrotask(() => syncNativeFrame());
    });
  }

  function Tile(tileProps: { key: string }) {
    const [tx, ty] = tileProps.key.split(':').map(Number);
    const x = tx * TILE_WIDTH;
    const y = ty * TILE_HEIGHT;
    let canvas!: HTMLCanvasElement;
    let rendered: Stroke[] = [];
    let renderedScale = 0;
    let renderedPalette: InkPalette | undefined;
    const strokes = createMemo(() => {
      revision();
      props.inkRevision;
      const hidden = erased();
      return ink.at(tx, ty).filter((stroke) => !hidden.has(stroke));
    }, [], { equals: (a, b) => a.length === b.length && a.every((stroke, i) => stroke === b[i]) });

    createEffect(() => {
      const { scale } = size();
      const colors = palette();
      const list = strokes();
      const pixelsWide = Math.ceil(TILE_WIDTH * scale);
      const pixelsHigh = Math.ceil(TILE_HEIGHT * scale);
      const canAppend = renderedScale === scale
        && renderedPalette === colors
        && canvas.width === pixelsWide
        && canvas.height === pixelsHigh
        && list.length >= rendered.length
        && rendered.every((stroke, i) => list[i] === stroke);
      if (canAppend) {
        if (list.length === rendered.length) return;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
          for (let i = rendered.length; i < list.length; i++) {
            drawInk(ctx, list[i].points, list[i].ink, colors, list[i].color);
          }
          rendered = list;
          return;
        }
      }
      if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
      if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.resetTransform();
        ctx.clearRect(0, 0, pixelsWide, pixelsHigh);
        ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
        for (const stroke of list) drawInk(ctx, stroke.points, stroke.ink, colors, stroke.color);
      }
      rendered = list;
      renderedScale = scale;
      renderedPalette = colors;
    });
    onCleanup(() => { canvas.width = canvas.height = 0; });
    return (
      <canvas ref={canvas} class="notebook-tile" data-tile={tileProps.key}
        style={{ left: `${x}px`, top: `${y}px`, width: `${TILE_WIDTH}px`, height: `${TILE_HEIGHT}px` }}
        aria-hidden="true" />
    );
  }

  const renderActive = (fullClear = false) => {
    const { width, height, scale } = size();
    const curPanX = panX();
    const curPanY = panY();
    const curZoom = zoom();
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
      || overlayState.panX !== curPanX
      || overlayState.panY !== curPanY
      || overlayState.zoom !== curZoom
    ) {
      if (overlay.width !== pixelsWide) overlay.width = pixelsWide;
      if (overlay.height !== pixelsHigh) overlay.height = pixelsHigh;
      ctx = overlay.getContext('2d') ?? undefined;
      if (ctx) {
        ctx.resetTransform();
        ctx.clearRect(0, 0, pixelsWide, pixelsHigh);
        ctx.setTransform(scale * curZoom, 0, 0, scale * curZoom, -curPanX * curZoom * scale, -curPanY * curZoom * scale);
      }
      overlayState = { width, height, scale, panX: curPanX, panY: curPanY, zoom: curZoom };
      overlayDirty = null;
    } else {
      ctx = overlay.getContext('2d') ?? undefined;
      if (ctx) {
        ctx.setTransform(scale * curZoom, 0, 0, scale * curZoom, -curPanX * curZoom * scale, -curPanY * curZoom * scale);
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
      const pad = maxR * 2 + 6 / curZoom;
      overlayDirty = { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
    }
  };
  createEffect(() => {
    size();
    panX();
    panY();
    zoom();
    palette();
    if (!gesture && !overlayDirty && overlay.width === Math.ceil(size().width * size().scale)
      && overlay.height === Math.ceil(size().height * size().scale)) {
      overlayState = { width: size().width, height: size().height, scale: size().scale, panX: panX(), panY: panY(), zoom: zoom() };
      return;
    }
    renderActive(true);
  });

  let gestureRect: DOMRect | undefined;
  const locate = (event: PointerEvent) => {
    const rect = gestureRect ?? scroller.getBoundingClientRect();
    const z = zoom();
    return {
      x: panX() + (event.clientX - rect.left) / z,
      y: Math.max(0, panY() + (event.clientY - rect.top) / z),
      time: event.timeStamp, pressure: event.pointerType === 'pen' ? event.pressure : 0.5,
    };
  };

  const append = (current: Gesture, event: PointerEvent, last = false) => {
    const sample = locate(event);
    if (current.lastSample && sample.time < current.lastSample.time) return;
    const previous = current.points.at(-1);
    if (current.tool === 'eraser') {
      const eraserRadius = 7 / zoom();
      const point: InkPoint = [sample.x, sample.y, eraserRadius];
      const from = previous ?? point;
      const before = current.erased.size;
      const ys = tilesFor(Math.min(from[1], point[1]) - eraserRadius, Math.max(from[1], point[1]) + eraserRadius);
      const xs = tilesForX(Math.min(from[0], point[0]) - eraserRadius, Math.max(from[0], point[0]) + eraserRadius);
      for (const ty of ys) {
        for (const tx of xs) {
          for (const stroke of ink.at(tx, ty)) {
            if (!current.erased.has(stroke) && erases(stroke, from, point)) current.erased.add(stroke);
          }
        }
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
    }
    current.lastSample = sample;
  };

  const placed = (event: PointerEvent) => {
    const { x, y } = locate(event);
    if (x >= 0 && x <= NOTEBOOK_MARGIN) {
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
    if (suppressPaperPointerId === event.pointerId) return;
    if (event.button === 1) {
      event.preventDefault();
      stopMomentum();
      scroller.setPointerCapture(event.pointerId);
      panDrag = { id: event.pointerId, lastX: event.clientX, lastY: event.clientY };
      return;
    }
    if (event.button !== 0) return;
    stopMomentum();
    if (event.pointerType !== 'touch') {
      touch.block();
      return;
    }
    event.preventDefault();
    clearSelection();
    scroller.setPointerCapture(event.pointerId);
    touchButton = (event.target as Element).closest('button');
    touch.start(contact(event), penId !== undefined || !!gesture || event.timeStamp < ignoreTouchUntil);
  };

  const touchMove = (event: PointerEvent) => {
    if (panDrag && panDrag.id === event.pointerId) {
      const dx = panDrag.lastX - event.clientX;
      const dy = panDrag.lastY - event.clientY;
      panDrag.lastX = event.clientX;
      panDrag.lastY = event.clientY;
      setCamera(panX() + dx / zoom(), panY() + dy / zoom(), zoom());
      return;
    }
    if (event.pointerType !== 'touch') return;
    const delta = touch.move(contact(event));
    if (!delta) return;
    const rect = scroller.getBoundingClientRect();
    const z0 = zoom();
    const z1 = clampZoom(z0 * delta.scale);
    const ax0 = delta.prevX - rect.left;
    const ay0 = delta.prevY - rect.top;
    const ax1 = delta.x - rect.left;
    const ay1 = delta.y - rect.top;
    const wx = panX() + ax0 / z0;
    const wy = panY() + ay0 / z0;
    setCamera(wx - ax1 / z1, wy - ay1 / z1, z1);
  };

  const finishTouch = (event: PointerEvent, cancelled: boolean) => {
    if (panDrag && panDrag.id === event.pointerId) {
      panDrag = undefined;
      return;
    }
    if (event.pointerType !== 'touch') return;
    const result = touch.finish(contact(event), cancelled);
    if (!result) return;
    if (cancelled) stopMomentum();
    if (result.vx || result.vy) coastWithMomentum(result.vx, result.vy);
    if (!result.tap) return;
    if (touchButton) {
      if (touchButton.contains(document.elementFromPoint(event.clientX, event.clientY))) touchButton.click();
    } else if (tool() === 'portal' && !props.readOnly) placed(event);
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    stopMomentum();
    const modeScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
    const rawX = event.deltaX * modeScale;
    const rawY = event.deltaY * modeScale;
    if (event.ctrlKey || event.metaKey) {
      const rect = scroller.getBoundingClientRect();
      const factor = Math.exp(-rawY * 0.004);
      zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
      return;
    }
    const z = zoom();
    const horizontalOnly = event.shiftKey && rawX === 0;
    const dx = horizontalOnly ? rawY : rawX;
    const dy = horizontalOnly ? 0 : rawY;
    setCamera(panX() + dx / z, panY() + dy / z, z);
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
      const tail = current.points[current.points.length - 1];
      if (current.lastSample && Math.hypot(current.lastSample.x - tail[0], current.lastSample.y - tail[1]) > 0.4) {
        current.points.push([current.lastSample.x, current.lastSample.y, tail[2]]);
      }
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
    if (suppressPaperPointerId === event.pointerId) return;
    if (event.pointerType === 'touch') return;
    if (event.button === 1 || (event.button === 0 && spacePan())) {
      event.preventDefault();
      stopMomentum();
      try { overlay.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      panDrag = { id: event.pointerId, lastX: event.clientX, lastY: event.clientY };
      return;
    }
    if (event.button !== 0) return;
    event.preventDefault();
    startStroke(event);
  };

  const pointerMove = (event: PointerEvent) => {
    if (panDrag && panDrag.id === event.pointerId) {
      const dx = panDrag.lastX - event.clientX;
      const dy = panDrag.lastY - event.clientY;
      panDrag.lastX = event.clientX;
      panDrag.lastY = event.clientY;
      setCamera(panX() + dx / zoom(), panY() + dy / zoom(), zoom());
      return;
    }
    if (!gesture && event.pointerType === 'pen' && event.pressure > 0 && !props.readOnly && tool() !== 'portal') {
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
      const maxDist = MAX_PREDICTION_DISTANCE / zoom();
      for (const predicted of event.getPredictedEvents?.() ?? []) {
        if (predicted.pointerId && predicted.pointerId !== current.id) break;
        const sample = locate(predicted);
        if (sample.time <= lastSample.time || sample.time - anchor.time > MAX_PREDICTION_MS
          || Math.hypot(sample.x - anchor.x, sample.y - anchor.y) > maxDist) break;
        current.predicted.push([sample.x, sample.y, tipRadius]);
        lastSample = sample;
      }
    }
    renderActive();
  };

  const finish = (event: PointerEvent, cancelled: boolean, includeRelease = event.pointerType !== 'pen') => {
    if (panDrag && panDrag.id === event.pointerId) {
      panDrag = undefined;
      return;
    }
    if (event.pointerId === penId) {
      penId = undefined;
      ignoreTouchUntil = event.timeStamp + 400;
    }
    const current = gesture;
    if (current?.id !== event.pointerId || current.pointerType !== event.pointerType) return;
    commitGesture(cancelled, includeRelease ? event : undefined);
  };

  const history = (redo: boolean) => {
    if (!props.readOnly && !gesture) {
      const change = redo ? ink.redo() : ink.undo();
      if (change) {
        save(change);
        if (nativePencil && bridgeMounted) {
          postPencilMessage({ type: 'strokes', sheetId, strokes: ink.allStrokes().map(serializeStroke) });
        }
      }
    }
  };
  const onKey = (event: KeyboardEvent) => {
    stopMomentum();
    if (event.key === 'Escape' && tocOpen()) {
      event.preventDefault();
      event.stopPropagation();
      setTocOpen(false);
      return;
    }
    if (event.code === 'Space' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      setSpacePan(true);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.code === 'Digit0') {
      event.preventDefault();
      event.stopPropagation();
      resetZoom();
      return;
    }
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

  const worldTransform = () => `translate3d(${-panX() * zoom()}px, ${-panY() * zoom()}px, 0) scale(${zoom()})`;
  const gridStyle = () => {
    const z = zoom();
    const step = GRID_STEP * z;
    return {
      'background-size': `${step}px ${step}px`,
      'background-position': `${-panX() * z}px ${-panY() * z}px`,
    };
  };

  return (
    <section class="weekly-notebook" classList={{ 'native-pencil-active': nativePencil }} aria-label="Лист недели" onKeyDown={onKey}>
      <Show
        when={!nativePencil}
        fallback={
          <Show when={topBarSlot()}>
            {(slot) => (
              <Portal mount={slot()}>
                <Show when={isZoomedOut()}>
                  <button type="button" class="notebook-zoom-pill" aria-label="Масштаб 100%" title="Вернуть масштаб 100%" onClick={resetZoom}>
                    {Math.round(zoom() * 100)}%
                  </button>
                </Show>
                <Show when={isAwayFromMargin()}>
                  {action('К полям', 'M4 5v14M9 12h11m-4-4-4 4 4 4', goHome)}
                </Show>
                <Show when={tocItems().length > 0}>
                  <button
                    ref={tocButton}
                    type="button"
                    class="notebook-toc-toggle"
                    aria-label="Оглавление листа"
                    title="Оглавление листа"
                    aria-expanded={tocOpen()}
                    aria-pressed={tocOpen()}
                    onClick={() => setTocOpen((open) => !open)}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
                    </svg>
                    <span class="notebook-toc-count">{tocItems().length}</span>
                  </button>
                </Show>
                <Show when={!props.readOnly}>
                  <button
                    type="button"
                    aria-pressed={tool() === 'portal'}
                    aria-label="Поставить портал на полях"
                    title="Поставить портал на полях"
                    onClick={() => setTool((cur) => (cur === 'portal' ? 'pen' : 'portal'))}
                  >
                    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M8 16l8-8m-7 0h7v7 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="notebook-picker-toggle"
                    aria-label="Инструменты Apple Pencil"
                    title="Показать или скрыть палитру Apple PencilKit"
                    onClick={() => {
                      if (tool() === 'portal') setTool('pen');
                      postPencilMessage({ type: 'togglePicker', sheetId });
                    }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m4 20 4-1 12-12-3-3L5 16l-1 4M14 7l3 3" />
                    </svg>
                  </button>
                </Show>
              </Portal>
            )}
          </Show>
        }
      >
        <div class="notebook-toolbar" role="group" aria-label="Инструменты листа" onPointerDown={stopMomentum}>
          <span class="notebook-title" title={props.title}>{props.title}</span>
          <Show when={tocItems().length > 0}>
            <button
              ref={tocButton}
              type="button"
              class="notebook-toc-toggle"
              aria-label="Оглавление листа"
              title="Оглавление листа"
              aria-expanded={tocOpen()}
              aria-pressed={tocOpen()}
              onClick={() => setTocOpen((open) => !open)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
              </svg>
              <span class="notebook-toc-count">{tocItems().length}</span>
            </button>
          </Show>
          <div class="notebook-view-controls">
            <Show when={isZoomedOut()}>
              <button type="button" class="notebook-zoom-pill" aria-label="Масштаб 100%" title="Вернуть масштаб 100%" onClick={resetZoom}>
                {Math.round(zoom() * 100)}%
              </button>
            </Show>
            <Show when={isAwayFromMargin()}>
              {action('К полям', 'M4 5v14M9 12h11m-4-4-4 4 4 4', goHome)}
            </Show>
          </div>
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
        </div>
      </Show>
      <Show when={tocOpen() && tocItems().length > 0}>
        <Portal mount={document.body}>
          <div
            ref={tocPopover}
            class="notebook-toc-popover"
            role="menu"
            aria-label="Оглавление листа"
            style={tocStyle()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <For each={tocItems()}>{(item) => (
              <button
                type="button"
                role="menuitem"
                class="notebook-toc-item"
                classList={{ sub: item.depth > 0 }}
                data-depth={item.depth}
                style={{ 'padding-left': `${8 + Math.min(item.depth, 5) * 14}px` }}
                title={item.title}
                onClick={() => jumpToPortal(item.portal)}
              >
                <span class="notebook-toc-dot" aria-hidden="true">↗</span>
                <span class="notebook-toc-label">{item.title}</span>
              </button>
            )}</For>
          </div>
        </Portal>
      </Show>
      <div ref={probe} class="notebook-colors" aria-hidden="true"><i /><i /><i /><i /></div>
      <div class="notebook-scroll" ref={scroller} tabindex="0" aria-label="Полотно листа"
        data-pan-x={Math.round(panX())} data-pan-y={Math.round(panY())} data-zoom={zoom().toFixed(3)}
        style={gridStyle()}
        onWheel={onWheel}
        on:pointerdown={surfaceDown} on:pointermove={touchMove}
        on:pointerup={(e) => finishTouch(e, false)} onPointerCancel={(e) => finishTouch(e, true)}
        onLostPointerCapture={(e) => { if (e.target === scroller) finishTouch(e, true); }}
        onContextMenu={(event) => event.preventDefault()} on:selectstart={(event) => event.preventDefault()}>
        <div class="notebook-world" style={{ transform: worldTransform() }}>
          <div class="notebook-margin-band" classList={{ 'place-portal': tool() === 'portal' }}
            style={{ width: `${NOTEBOOK_MARGIN}px`, top: `${guideBounds().top}px`, height: `${guideBounds().height}px` }}
            aria-hidden="true" />
          <div class="notebook-right-guide"
            style={{ left: `${NOTEBOOK_COLUMN_RIGHT}px`, top: `${guideBounds().top}px`, height: `${guideBounds().height}px` }}
            aria-hidden="true" />
          <For each={visibleTileKeys()}>{(key) => <Tile key={key} />}</For>
        </div>
        <canvas ref={overlay} class="notebook-active"
          classList={{
            'marker-light': tool() !== 'pen' && !palette().dark,
            'place-portal': tool() === 'portal',
            'pan-mode': spacePan(),
          }}
          aria-hidden="true" on:pointerdown={pointerDown} onMouseDown={(event) => event.preventDefault()} on:pointermove={pointerMove}
          on:pointerup={(e) => finish(e, false)} on:pointercancel={(e) => finish(e, true)}
          on:lostpointercapture={(e) => finish(e, true)} />
        <div class="notebook-portals-layer" aria-label="Порталы листа">
          <div class="notebook-portals" style={{ left: `${(0 - panX()) * zoom() + 2}px`, width: `${NOTEBOOK_MARGIN - 4}px` }}>
            <For each={visiblePortals()}>{(portal) => {
              const title = () => props.portalTitle(portal);
              return (
                <Show when={title()}>
                  {(label) => (
                    <div class="notebook-portal" ref={(el) => bindPortalEl(portal.id, el)}
                      style={{ top: `${portalTops().get(portal.id) ?? (portal.y - panY()) * zoom() - 14}px` }}>
                      <button class="notebook-portal-link" type="button" title={label()}
                        onClick={() => tool() === 'eraser' && !props.readOnly ? props.onRemovePortal(portal) : props.onFollowPortal(portal)}>
                        <span aria-hidden="true">↗</span><span>{label()}</span>
                      </button>
                      <Show when={!props.readOnly}>
                        <button class="notebook-portal-delete" type="button" aria-label="Удалить портал" title="Удалить портал" onClick={() => props.onRemovePortal(portal)}>×</button>
                      </Show>
                    </div>
                  )}
                </Show>
              );
            }}</For>
          </div>
        </div>
      </div>
    </section>
  );
}
