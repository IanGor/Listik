import type { Ink, InkPoint } from '../model/notebook';

export type InkPalette = Record<Ink, string> & { dark: boolean };

const GRAIN_SIZE = 128;
const patternCache = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasPattern | null>>();
let grainField: Float32Array | null = null;

function hash2d(x: number, y: number, salt: number): number {
  let h = Math.imul(Math.round(x * 2) ^ salt, 0x27d4eb2d);
  h = Math.imul(h ^ Math.round(y * 2), 0x165667b1);
  h ^= h >>> 15;
  return ((h >>> 0) % 1000) / 1000;
}

function paperTooth(): Float32Array {
  if (grainField) return grainField;
  const raw = new Float32Array(GRAIN_SIZE * GRAIN_SIZE);
  for (let y = 0; y < GRAIN_SIZE; y++) {
    for (let x = 0; x < GRAIN_SIZE; x++) {
      raw[y * GRAIN_SIZE + x] = hash2d(x, y, 313);
    }
  }
  const field = new Float32Array(GRAIN_SIZE * GRAIN_SIZE);
  for (let y = 0; y < GRAIN_SIZE; y++) {
    const up = ((y - 1 + GRAIN_SIZE) % GRAIN_SIZE) * GRAIN_SIZE;
    const mid = y * GRAIN_SIZE;
    const dn = ((y + 1) % GRAIN_SIZE) * GRAIN_SIZE;
    for (let x = 0; x < GRAIN_SIZE; x++) {
      const l = (x - 1 + GRAIN_SIZE) % GRAIN_SIZE;
      const r = (x + 1) % GRAIN_SIZE;
      const fine = raw[mid + x];
      const tooth = (raw[up + x] + raw[dn + x] + raw[mid + l] + raw[mid + r]) * 0.25;
      // Blend crisp micro-grain with paper tooth clusters so graphite looks organic, not noisy.
      const density = fine * 0.55 + tooth * 0.45;
      field[mid + x] = density < 0.22 ? 0.34 + density * 1.1 : 0.62 + (density - 0.22) * 0.46;
    }
  }
  grainField = field;
  return field;
}

function pencilFill(ctx: CanvasRenderingContext2D, color: string): string | CanvasPattern {
  if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') return color;
  let byColor = patternCache.get(ctx);
  if (!byColor) {
    byColor = new Map();
    patternCache.set(ctx, byColor);
  }
  if (byColor.has(color)) return byColor.get(color) ?? color;

  const sample = document.createElement('canvas');
  sample.width = sample.height = 1;
  const sctx = sample.getContext('2d');
  if (!sctx) {
    byColor.set(color, null);
    return color;
  }
  sctx.fillStyle = color;
  sctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = sctx.getImageData(0, 0, 1, 1).data;
  if (!a) {
    byColor.set(color, null);
    return color;
  }

  const tile = document.createElement('canvas');
  tile.width = tile.height = GRAIN_SIZE;
  const tctx = tile.getContext('2d');
  if (!tctx) {
    byColor.set(color, null);
    return color;
  }
  const img = tctx.createImageData(GRAIN_SIZE, GRAIN_SIZE);
  const field = paperTooth();
  const baseAlpha = a / 255;
  for (let i = 0; i < field.length; i++) {
    const o = i * 4;
    img.data[o] = r;
    img.data[o + 1] = g;
    img.data[o + 2] = b;
    img.data[o + 3] = Math.round(Math.min(1, field[i] * baseAlpha) * 255);
  }
  tctx.putImageData(img, 0, 0);
  const pattern = ctx.createPattern(tile, 'repeat');
  if (pattern && typeof DOMMatrix !== 'undefined' && typeof pattern.setTransform === 'function') {
    pattern.setTransform(new DOMMatrix().scale(0.5));
  }
  byColor.set(color, pattern);
  return pattern ?? color;
}

export function drawInk(ctx: CanvasRenderingContext2D, points: InkPoint[], ink: Ink, palette: InkPalette): void {
  if (!points.length) return;
  const isPen = ink === 'pen';
  ctx.fillStyle = isPen ? pencilFill(ctx, palette.pen) : palette[ink];
  ctx.globalCompositeOperation = !isPen && !palette.dark ? 'multiply' : 'source-over';
  const segments = splitHairpins(points, ink);
  traceSegments(ctx, segments, ink, 1);
  ctx.fill();
  if (isPen && points.length > 1) {
    const prevAlpha = ctx.globalAlpha ?? 1;
    ctx.globalAlpha = prevAlpha * 0.28;
    traceSegments(ctx, segments, ink, 0.52);
    ctx.fill();
    ctx.globalAlpha = prevAlpha;
  }
}

function splitHairpins(points: InkPoint[], ink: Ink): InkPoint[][] {
  if (ink !== 'pen' || points.length < 3) return [points];
  const segments: InkPoint[][] = [];
  let start = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const dx = x - points[i - 1][0], dy = y - points[i - 1][1];
    const nx = points[i + 1][0] - x, ny = points[i + 1][1] - y;
    // Round a hairpin with overlapping caps before the two sides can cross.
    if (dx * nx + dy * ny < -0.7 * Math.hypot(dx, dy) * Math.hypot(nx, ny)) {
      segments.push(points.slice(start, i + 1));
      start = i;
    }
  }
  segments.push(start ? points.slice(start) : points);
  return segments;
}

function traceSegments(ctx: CanvasRenderingContext2D, segments: InkPoint[][], ink: Ink, widthScale: number): void {
  ctx.beginPath();
  for (let s = 0; s < segments.length; s++) {
    outline(ctx, segments[s], ink, widthScale, s === 0, s === segments.length - 1);
  }
}

function taperFactor(index: number, length: number, taperStart: boolean, taperEnd: boolean): number {
  if (length < 4) return 1;
  if (taperStart && index === 0) return 0.72;
  if (taperEnd && index === length - 1) return 0.65;
  if (taperEnd && index === length - 2) return 0.85;
  return 1;
}

function outline(
  ctx: CanvasRenderingContext2D,
  points: InkPoint[],
  ink: Ink,
  widthScale: number,
  taperStart: boolean,
  taperEnd: boolean,
): void {
  const [x, y, radius] = points[0];
  const last = points[points.length - 1];
  if (points.length === 1 || (points.length === 2 && Math.hypot(last[0] - x, last[1] - y) < 0.1)) {
    const r = radius * widthScale;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, -Math.PI * 2, true);
    return;
  }
  const isPen = ink === 'pen';
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  let startCapRadius = radius * widthScale;
  let endCapRadius = last[2] * widthScale;
  for (let i = 0; i < points.length; i++) {
    const [px, py, rawR] = points[i];
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(i + 1, points.length - 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const direction = dx || dy ? Math.atan2(dy, dx) : Math.atan2(py - a[1], px - a[0]);
    const ux = -Math.sin(direction), uy = Math.cos(direction);
    const taper = isPen ? taperFactor(i, points.length, taperStart, taperEnd) : 1;
    const r = rawR * widthScale * taper;
    if (i === 0) startCapRadius = r;
    if (i === points.length - 1) endCapRadius = r;
    if (isPen) {
      const rLeft = r * (0.84 + hash2d(px, py, 17) * 0.32);
      const rRight = r * (0.84 + hash2d(px, py, 53) * 0.32);
      const shift = (hash2d(px, py, 91) - 0.5) * 0.32 * widthScale;
      left.push([px + ux * (rLeft + shift), py + uy * (rLeft + shift)]);
      right.push([px - ux * (rRight - shift), py - uy * (rRight - shift)]);
    } else {
      left.push([px + ux * r, py + uy * r]);
      right.push([px - ux * r, py - uy * r]);
    }
  }
  const edge = (side: [number, number][]) => {
    for (let i = 1; i < side.length - 1; i++) {
      const [sx, sy] = side[i];
      ctx.quadraticCurveTo(sx, sy, (sx + side[i + 1][0]) / 2, (sy + side[i + 1][1]) / 2);
    }
    ctx.lineTo(...side[side.length - 1]);
  };
  const cap = ([cx, cy]: InkPoint, capRadius: number, from: [number, number], to: [number, number]) => {
    if (isPen) {
      const angle = Math.atan2(from[1] - cy, from[0] - cx);
      ctx.arc(cx, cy, capRadius, angle, angle - Math.PI, true);
    } else {
      ctx.lineTo(...to);
    }
  };
  ctx.moveTo(...left[0]);
  edge(left);
  cap(last, endCapRadius, left[left.length - 1], right[right.length - 1]);
  edge(right.reverse());
  cap(points[0], startCapRadius, right[right.length - 1], left[0]);
  ctx.closePath();
}
