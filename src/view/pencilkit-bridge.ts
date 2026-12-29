import type { Ink, InkPoint, Stroke } from '../model/notebook';

export type PencilTool = Ink | 'eraser' | 'portal';

export interface BridgeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BridgePalette {
  pen: string;
  yellow: string;
  red: string;
  green: string;
  canvas: string;
  margin: string;
  marginPlace: string;
  guide: string;
  dot: string;
  link: string;
  surface: string;
  hairline: string;
  ring: string;
  dark: boolean;
}

export interface BridgePortal {
  id: string;
  y: number;
  title: string;
}

export interface BridgeStroke {
  id: string;
  ink: Ink;
  color?: string;
  order: number;
  points: InkPoint[];
}

export type OutgoingPencilMessage =
  | {
      type: 'mount';
      sheetId: string;
      rect: BridgeRect;
      obscured: boolean;
      panX: number;
      panY: number;
      zoom: number;
      tool: PencilTool;
      readOnly: boolean;
      palette: BridgePalette;
      strokes: BridgeStroke[];
      portals: BridgePortal[];
    }
  | { type: 'frame'; sheetId: string; rect: BridgeRect; obscured: boolean }
  | { type: 'tool'; sheetId: string; tool: PencilTool; readOnly: boolean }
  | { type: 'camera'; sheetId: string; panX: number; panY: number; zoom: number; animated: boolean }
  | { type: 'theme'; sheetId: string; palette: BridgePalette }
  | { type: 'strokes'; sheetId: string; strokes: BridgeStroke[] }
  | { type: 'portals'; sheetId: string; portals: BridgePortal[] }
  | { type: 'togglePicker'; sheetId: string }
  | { type: 'appTheme'; dark: boolean; topbarColor: string }
  | { type: 'unmount'; sheetId: string };

export interface IncomingStrokeAdd {
  id: string;
  ink: Ink;
  color?: string;
  points: InkPoint[];
}

export interface IncomingPencilCallbacks {
  onStrokeChange: (payload: { sheetId: string; add: IncomingStrokeAdd[]; remove: string[] }) => void;
  onCameraChange: (payload: { sheetId: string; panX: number; panY: number; zoom: number }) => void;
  onPlacePortal: (payload: { sheetId: string; y: number }) => void;
  onFollowPortal: (payload: { sheetId: string; id: string }) => void;
  onRemovePortal: (payload: { sheetId: string; id: string }) => void;
  onToolChange: (payload: { sheetId: string; tool: PencilTool }) => void;
  onUndoRedo: (payload: { sheetId: string; redo: boolean }) => void;
  onEngage: (payload: { sheetId: string }) => void;
}

export interface PencilKitMessageHandler {
  postMessage(body: unknown): void;
}

type BridgeWindow = Window & {
  webkit?: { messageHandlers?: { listikPencil?: PencilKitMessageHandler } };
  __listikPencil?: IncomingPencilCallbacks;
};

export function pencilKitHandler(): PencilKitMessageHandler | null {
  if (typeof window === 'undefined') return null;
  return (window as BridgeWindow).webkit?.messageHandlers?.listikPencil ?? null;
}

export function hasNativePencilKit(): boolean {
  return pencilKitHandler() !== null;
}

export function postPencilMessage(message: OutgoingPencilMessage): boolean {
  const handler = pencilKitHandler();
  if (!handler) return false;
  handler.postMessage(JSON.stringify(message));
  return true;
}

export function registerPencilCallbacks(callbacks: IncomingPencilCallbacks): () => void {
  if (typeof window === 'undefined') return () => {};
  const w = window as BridgeWindow;
  w.__listikPencil = callbacks;
  return () => {
    if (w.__listikPencil === callbacks) delete w.__listikPencil;
  };
}

export function serializeStroke(stroke: Stroke): BridgeStroke {
  return stroke.color
    ? { id: stroke.id, ink: stroke.ink, color: stroke.color, order: stroke.order, points: stroke.points }
    : { id: stroke.id, ink: stroke.ink, order: stroke.order, points: stroke.points };
}

export const OVERLAY_SELECTOR = [
  '.menu',
  '.notebook-toc-popover',
  '.omnibox-backdrop',
  '.minimal-nav-backdrop',
  '.minimal-ref-popover',
  '.minimal-hl-menu',
  '.capture',
  '.capture-dismiss',
  'dialog[open]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(',');

export function rectsIntersect(a: BridgeRect, b: BridgeRect): boolean {
  return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
    && a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function isCanvasObscured(scroller: HTMLElement): boolean {
  if (typeof document === 'undefined') return false;
  const r = scroller.getBoundingClientRect();
  const canvasRect: BridgeRect = { x: r.left, y: r.top, width: r.width, height: r.height };
  if (canvasRect.width <= 0 || canvasRect.height <= 0) return true;
  const overlays = document.querySelectorAll(OVERLAY_SELECTOR);
  for (const el of overlays) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
      // Backdrops have aria-hidden="true" while visibly covering the screen.
      if (!el.classList.contains('minimal-nav-backdrop') && !el.classList.contains('capture-dismiss')) continue;
    }
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
    const or = el.getBoundingClientRect();
    if (rectsIntersect(canvasRect, { x: or.left, y: or.top, width: or.width, height: or.height })) {
      return true;
    }
  }
  return false;
}

export function readBridgePalette(
  scroller: HTMLElement,
  inkColors: { pen: string; yellow: string; red: string; green: string; dark: boolean },
): BridgePalette {
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.backgroundColor = 'var(--sketch-margin)';
  probe.style.borderTopColor = 'var(--guide)';
  probe.style.borderBottomColor = 'var(--hairline)';
  probe.style.borderLeftColor = 'var(--ring)';
  probe.style.borderRightColor = 'var(--chip)';
  probe.style.color = 'var(--link)';
  probe.style.outlineColor = 'var(--surface)';
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const scrollerStyle = getComputedStyle(scroller);
  const dark = inkColors.dark;
  const palette: BridgePalette = {
    pen: inkColors.pen || (dark ? '#e1e6e2' : '#293534'),
    yellow: inkColors.yellow || (dark ? 'rgba(229, 192, 92, 0.32)' : 'rgba(245, 217, 108, 0.45)'),
    red: inkColors.red || (dark ? 'rgba(226, 114, 114, 0.30)' : 'rgba(240, 146, 146, 0.40)'),
    green: inkColors.green || (dark ? 'rgba(116, 198, 142, 0.28)' : 'rgba(148, 216, 168, 0.42)'),
    canvas: scrollerStyle.backgroundColor || (dark ? '#171a1a' : '#fbfaf7'),
    margin: cs.backgroundColor || (dark ? '#1d2121' : '#f4f2ec'),
    marginPlace: cs.borderRightColor || (dark ? '#253130' : '#e6efe9'),
    guide: cs.borderTopColor || (dark ? '#2f3535' : '#e2dfd7'),
    dot: dark ? '#414646' : '#cdd1cb',
    link: cs.color || (dark ? '#7cc49b' : '#2e6f4e'),
    surface: cs.outlineColor || (dark ? '#1f2323' : '#ffffff'),
    hairline: cs.borderBottomColor || (dark ? '#2e3434' : '#e4e2dc'),
    ring: cs.borderLeftColor || (dark ? '#5a9977' : '#73ab8c'),
    dark,
  };
  probe.remove();
  return palette;
}
