import type { Period } from './calendar';
import type { NodeId } from './types';

export type WeekPeriod = Extract<Period, { kind: 'week' }>;
export type Ink = 'pen' | 'yellow' | 'red' | 'green';
export type InkPoint = [x: number, y: number, radius: number];
export type Sample = { x: number; y: number; pressure: number; time: number };

export interface Stroke {
  id: string;
  ink: Ink;
  color?: string;
  order: number;
  points: InkPoint[];
  minX?: number;
  maxX?: number;
  minY: number;
  maxY: number;
}

export interface NotebookPortal {
  id: string;
  target: NodeId;
  y: number;
}

export interface NotebookTocItem {
  portal: NotebookPortal;
  title: string;
  depth: number;
}

/**
 * Builds a book-style hierarchical table of contents from the active portals on a sheet.
 * Each portal nests under its nearest ancestor that also has a portal on the sheet,
 * keeping top-to-bottom sheet order (`y`) among siblings.
 */
export function buildNotebookToc(
  portals: readonly NotebookPortal[],
  resolve: (portal: NotebookPortal) => { title: string; origin: NodeId; ancestors: NodeId[] } | null,
): NotebookTocItem[] {
  const active: { portal: NotebookPortal; title: string; origin: NodeId; ancestors: NodeId[] }[] = [];
  for (const portal of portals) {
    const info = resolve(portal);
    if (info) active.push({ portal, ...info });
  }
  if (!active.length) return [];

  const firstByOrigin = new Map<NodeId, number>();
  for (let i = 0; i < active.length; i++) {
    if (!firstByOrigin.has(active[i].origin)) firstByOrigin.set(active[i].origin, i);
  }

  const children = new Map<number, number[]>();
  const roots: number[] = [];
  for (let i = 0; i < active.length; i++) {
    const item = active[i];
    let parentIdx: number | undefined;
    for (const anc of item.ancestors) {
      const idx = firstByOrigin.get(anc);
      if (idx !== undefined && idx !== i && anc !== item.origin) {
        parentIdx = idx;
        break;
      }
    }
    if (parentIdx === undefined) {
      roots.push(i);
    } else {
      const list = children.get(parentIdx);
      if (list) list.push(i);
      else children.set(parentIdx, [i]);
    }
  }

  const out: NotebookTocItem[] = [];
  const visited = new Set<number>();
  const visit = (idx: number, depth: number) => {
    if (visited.has(idx)) return;
    visited.add(idx);
    out.push({ portal: active[idx].portal, title: active[idx].title, depth });
    for (const child of children.get(idx) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  // Defensive fallback in case of unexpected cycles.
  for (let i = 0; i < active.length; i++) visit(i, 0);
  return out;
}

const PORTAL_STEP = 40;
const PORTAL_TOP = 16;
export const PORTAL_SCREEN_GAP = 4;

export interface PortalVerticalLayoutInput {
  id: string;
  anchorY: number;
  height: number;
}

/**
 * Resolves screen-space `top` coordinates for portal pills so multi-line titles
 * and zoomed-out layouts never overlap each other.
 */
export function resolvePortalTops(
  items: readonly PortalVerticalLayoutInput[],
  gap: number = PORTAL_SCREEN_GAP,
): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.anchorY - b.anchorY || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tops = new Map<string, number>();
  let minTop = -Infinity;
  for (const item of sorted) {
    const height = Math.max(0, item.height);
    const top = Math.max(item.anchorY - height / 2, minTop);
    tops.set(item.id, top);
    minTop = top + height + gap;
  }
  return tops;
}

export function normalizePortals(portals: NotebookPortal[]): NotebookPortal[] {
  let next = PORTAL_TOP;
  return [...portals].sort((a, b) => a.y - b.y || compareIds(a, b)).map((portal) => {
    const y = Math.max(next, portal.y);
    next = y + PORTAL_STEP;
    return y === portal.y ? portal : { ...portal, y };
  });
}

// The sheet keeps its portals ordered by their displayed height.
export function insertPortal(portals: NotebookPortal[], portal: NotebookPortal): NotebookPortal[] {
  let y = Math.max(PORTAL_TOP, portal.y);
  let index = 0;
  for (; index < portals.length; index++) {
    const occupied = portals[index].y;
    if (y + PORTAL_STEP <= occupied) break;
    y = Math.max(y, occupied + PORTAL_STEP);
  }
  return [...portals.slice(0, index), { ...portal, y }, ...portals.slice(index)];
}

export interface NotebookSheet {
  week: NodeId;
  period: WeekPeriod;
  portals: NotebookPortal[];
}

export interface NotebookBacklink extends NotebookPortal {
  week: NodeId;
}

export const TILE_WIDTH = 1024;
export const TILE_HEIGHT = 1024;
export const NOTEBOOK_MARGIN = 112;
export const NOTEBOOK_COLUMN_RIGHT = 812;

export function tilesFor(top: number, bottom: number, buffer = 0): number[] {
  const first = Math.max(0, Math.floor(top / TILE_HEIGHT) - buffer);
  const last = Math.floor(bottom / TILE_HEIGHT) + buffer;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

export function tilesForX(left: number, right: number, buffer = 0): number[] {
  const first = Math.floor(left / TILE_WIDTH) - buffer;
  const last = Math.floor(right / TILE_WIDTH) + buffer;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

export const tileKey = (tx: number, ty: number) => `${tx}:${ty}`;

export function strokeBoundsX(stroke: Stroke): [minX: number, maxX: number] {
  if (stroke.minX !== undefined && stroke.maxX !== undefined) return [stroke.minX, stroke.maxX];
  let minX = Infinity;
  let maxX = -Infinity;
  for (const [x, , radius] of stroke.points) {
    minX = Math.min(minX, x - radius);
    maxX = Math.max(maxX, x + radius);
  }
  return [minX, maxX];
}

export const PEN_RADIUS = 1.45;
export const MARKER_RADIUS = 13;

const MIN_PEN_RADIUS = 0.95;
const MAX_PEN_RADIUS = 2.05;

export function inkPoint(sample: Sample, ink: Ink, previous?: InkPoint, lastSample = sample): InkPoint {
  if (ink !== 'pen') {
    if (!previous) return [sample.x, sample.y, MARKER_RADIUS];
    const alpha = 0.72;
    return [
      previous[0] + (sample.x - previous[0]) * alpha,
      previous[1] + (sample.y - previous[1]) * alpha,
      MARKER_RADIUS,
    ];
  }

  const elapsed = Math.max(1, sample.time - lastSample.time);
  const speed = Math.hypot(sample.x - lastSample.x, sample.y - lastSample.y) / elapsed;
  const clampedPressure = Math.max(0.05, Math.min(1, sample.pressure));
  const pressureFactor = 0.78 + 0.44 * Math.pow(clampedPressure, 0.65);
  const speedFactor = 1 / (1 + Math.min(speed, 2.5) * 0.14);
  const targetRadius = Math.max(MIN_PEN_RADIUS, Math.min(MAX_PEN_RADIUS, PEN_RADIUS * pressureFactor * speedFactor));

  if (!previous) return [sample.x, sample.y, targetRadius];

  const posAlpha = Math.min(0.92, 0.62 + Math.min(speed, 1.2) * 0.25);
  const radiusAlpha = Math.max(0.12, Math.min(0.45, 1 - Math.exp(-elapsed / 18)));
  return [
    previous[0] + (sample.x - previous[0]) * posAlpha,
    previous[1] + (sample.y - previous[1]) * posAlpha,
    previous[2] + (targetRadius - previous[2]) * radiusAlpha,
  ];
}

// One gentle corner-preserving smoothing pass after lift to polish micro-jitter without shifting endpoints.
export function smoothStrokePoints(points: InkPoint[], ink: Ink): InkPoint[] {
  if (ink !== 'pen' || points.length < 4) return points;
  const result: InkPoint[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const ax = curr[0] - prev[0];
    const ay = curr[1] - prev[1];
    const bx = next[0] - curr[0];
    const by = next[1] - curr[1];
    const al = Math.hypot(ax, ay);
    const bl = Math.hypot(bx, by);
    const cos = al > 1e-4 && bl > 1e-4 ? (ax * bx + ay * by) / (al * bl) : 1;
    // Keep sharp corners crisp (e.g. peaks in "л", "м", "т", "к").
    if (cos < 0.25) {
      result.push(curr);
    } else {
      result.push([
        prev[0] * 0.2 + curr[0] * 0.6 + next[0] * 0.2,
        prev[1] * 0.2 + curr[1] * 0.6 + next[1] * 0.2,
        prev[2] * 0.25 + curr[2] * 0.5 + next[2] * 0.25,
      ]);
    }
  }
  result.push(points[points.length - 1]);
  return result;
}

export function makeStroke(id: string, ink: Ink, points: InkPoint[], order: number, color?: string): Stroke {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y, radius] of points) {
    minX = Math.min(minX, x - radius);
    maxX = Math.max(maxX, x + radius);
    minY = Math.min(minY, y - radius);
    maxY = Math.max(maxY, y + radius);
  }
  return color ? { id, ink, color, points, order, minX, maxX, minY, maxY } : { id, ink, points, order, minX, maxX, minY, maxY };
}

const distanceToSegment = (p: InkPoint, a: InkPoint, b: InkPoint): number => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) - (a[2] + t * (b[2] - a[2]));
};

export function erases(stroke: Stroke, from: InkPoint, to: InkPoint): boolean {
  const radius = Math.max(from[2], to[2]);
  return stroke.points.some((b, i) => {
    const a = stroke.points[i - 1] ?? b;
    return distanceToSegment(from, a, b) <= from[2] || distanceToSegment(to, a, b) <= to[2]
      || distanceToSegment(a, from, to) <= a[2] || distanceToSegment(b, from, to) <= b[2]
      || crosses(a, b, from, to, radius);
  });
}

function crosses(a: InkPoint, b: InkPoint, c: InkPoint, d: InkPoint, radius: number): boolean {
  if (Math.max(a[0], b[0]) + radius < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) + radius < Math.min(a[0], b[0])) return false;
  const side = (p: InkPoint, q: InkPoint, r: InkPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

export interface StrokeChange { add: Stroke[]; remove: Stroke[] }

const compareIds = (a: { id: string }, b: { id: string }) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1;

export class NotebookInk {
  private readonly tiles = new Map<string, Set<Stroke>>();
  private readonly strokes = new Map<string, Stroke>();
  private readonly past: StrokeChange[] = [];
  private readonly future: StrokeChange[] = [];
  private sequence = 0;

  constructor(strokes: Stroke[]) { this.apply({ add: strokes, remove: [] }); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  nextOrder() { return ++this.sequence; }

  get end() {
    let end = 0;
    for (const stroke of this.strokes.values()) end = Math.max(end, stroke.maxY);
    return end;
  }

  has(tx: number, ty: number): boolean {
    return (this.tiles.get(tileKey(tx, ty))?.size ?? 0) > 0;
  }

  get(id: string): Stroke | undefined {
    return this.strokes.get(id);
  }

  allStrokes(): Stroke[] {
    return [...this.strokes.values()].sort((a, b) => a.order - b.order || compareIds(a, b));
  }

  at(tx: number, ty: number): Stroke[] {
    return [...this.tiles.get(tileKey(tx, ty)) ?? []].sort((a, b) => a.order - b.order || compareIds(a, b));
  }

  private apply(change: StrokeChange): void {
    for (const { id } of change.remove) {
      const stroke = this.strokes.get(id);
      if (!stroke) continue;
      this.strokes.delete(id);
      const [minX, maxX] = strokeBoundsX(stroke);
      for (const ty of tilesFor(stroke.minY, stroke.maxY)) {
        for (const tx of tilesForX(minX, maxX)) {
          const key = tileKey(tx, ty);
          const set = this.tiles.get(key);
          set?.delete(stroke);
          if (!set?.size) this.tiles.delete(key);
        }
      }
    }
    for (const stroke of change.add) {
      if (this.strokes.has(stroke.id)) continue;
      this.strokes.set(stroke.id, stroke);
      this.sequence = Math.max(this.sequence, stroke.order);
      const [minX, maxX] = strokeBoundsX(stroke);
      for (const ty of tilesFor(stroke.minY, stroke.maxY)) {
        for (const tx of tilesForX(minX, maxX)) {
          const key = tileKey(tx, ty);
          const set = this.tiles.get(key) ?? new Set<Stroke>();
          set.add(stroke);
          this.tiles.set(key, set);
        }
      }
    }
  }

  mergeRemote(change: StrokeChange): void { this.apply(change); }

  commit(change: StrokeChange): StrokeChange | undefined {
    if (!change.add.length && !change.remove.length) return;
    this.apply(change);
    this.past.push(change);
    this.future.length = 0;
    return change;
  }

  undo(): StrokeChange | undefined {
    const change = this.past.pop();
    if (!change) return;
    const reverse = { add: change.remove, remove: change.add };
    this.apply(reverse);
    this.future.push(change);
    return reverse;
  }

  redo(): StrokeChange | undefined {
    const change = this.future.pop();
    if (!change) return;
    this.apply(change);
    this.past.push(change);
    return change;
  }
}
