import type { Ink, InkPoint } from '../model/notebook';

export type InkPalette = Record<Ink, string> & { dark: boolean };

type Pt = [number, number];

function traceSide(ctx: CanvasRenderingContext2D, side: Pt[]): void {
  if (side.length === 2) {
    ctx.lineTo(side[1][0], side[1][1]);
    return;
  }
  for (let i = 1; i < side.length - 1; i++) {
    const [sx, sy] = side[i];
    const [nx, ny] = side[i + 1];
    ctx.quadraticCurveTo(sx, sy, (sx + nx) * 0.5, (sy + ny) * 0.5);
  }
  const end = side[side.length - 1];
  ctx.lineTo(end[0], end[1]);
}

function taperScale(dist: number, totalLen: number): number {
  if (totalLen < 4) return 1;
  const startLen = Math.min(6, totalLen * 0.25);
  const endLen = Math.min(10, totalLen * 0.35);
  const startFactor = dist < startLen ? 0.78 + 0.22 * (dist / startLen) : 1;
  const fromEnd = totalLen - dist;
  const endFactor = fromEnd < endLen ? 0.62 + 0.38 * (fromEnd / endLen) : 1;
  return Math.min(startFactor, endFactor);
}

function splitHairpins(points: InkPoint[]): [number, number][] {
  if (points.length < 3) return [[0, points.length - 1]];
  const ranges: [number, number][] = [];
  let start = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const ax = x - points[i - 1][0], ay = y - points[i - 1][1];
    const bx = points[i + 1][0] - x, by = points[i + 1][1] - y;
    const al = Math.hypot(ax, ay);
    const bl = Math.hypot(bx, by);
    if (al > 1e-4 && bl > 1e-4 && ax * bx + ay * by < -0.55 * al * bl) {
      ranges.push([start, i]);
      start = i;
    }
  }
  ranges.push([start, points.length - 1]);
  return ranges;
}

function tracePenSegment(
  ctx: CanvasRenderingContext2D,
  points: InkPoint[],
  cumLen: number[],
  totalLen: number,
  from: number,
  to: number,
): void {
  const seg: InkPoint[] = [];
  const segDist: number[] = [];
  for (let i = from; i <= to; i++) {
    const p = points[i];
    const prev = seg[seg.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-3) {
      seg.push(p);
      segDist.push(cumLen[i]);
    }
  }
  if (seg.length === 0) return;
  if (seg.length === 1) {
    const [x, y, rawR] = seg[0];
    const r = rawR * taperScale(segDist[0], totalLen);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2);
    return;
  }

  const left: Pt[] = [];
  const right: Pt[] = [];
  const radii: number[] = [];
  const n = seg.length;

  for (let i = 0; i < n; i++) {
    const [px, py, rawR] = seg[i];
    let tx = 0;
    let ty = 0;
    if (i > 0) {
      const dx = px - seg[i - 1][0], dy = py - seg[i - 1][1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        tx += dx / len;
        ty += dy / len;
      }
    }
    if (i < n - 1) {
      const dx = seg[i + 1][0] - px, dy = seg[i + 1][1] - py;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        tx += dx / len;
        ty += dy / len;
      }
    }
    let tLen = Math.hypot(tx, ty);
    if (tLen < 1e-4) {
      const ref = i > 0 ? seg[i - 1] : seg[i + 1];
      tx = px - ref[0];
      ty = py - ref[1];
      tLen = Math.hypot(tx, ty) || 1;
    }
    const nx = -ty / tLen;
    const ny = tx / tLen;
    const r = rawR * taperScale(segDist[i], totalLen);
    radii.push(r);
    left.push([px + nx * r, py + ny * r]);
    right.push([px - nx * r, py - ny * r]);
  }

  const first = seg[0];
  const last = seg[n - 1];
  const startR = radii[0];
  const endR = radii[n - 1];
  const leftLast = left[n - 1];
  const rightFirst = right[0];

  ctx.moveTo(left[0][0], left[0][1]);
  traceSide(ctx, left);
  const endAngle = Math.atan2(leftLast[1] - last[1], leftLast[0] - last[0]);
  ctx.arc(last[0], last[1], endR, endAngle, endAngle - Math.PI, true);
  traceSide(ctx, right.reverse());
  const startAngle = Math.atan2(rightFirst[1] - first[1], rightFirst[0] - first[0]);
  ctx.arc(first[0], first[1], startR, startAngle, startAngle - Math.PI, true);
  ctx.closePath();
}

export function drawInk(ctx: CanvasRenderingContext2D, points: InkPoint[], ink: Ink, palette: InkPalette, customColor?: string): void {
  if (!points.length) return;
  const isPen = ink === 'pen';
  const color = customColor || palette[ink];
  const radius = points[0][2];
  ctx.globalCompositeOperation = !isPen && !palette.dark ? 'multiply' : 'source-over';

  const [x0, y0] = points[0];
  const last = points[points.length - 1];
  if (points.length === 1 || (points.length === 2 && Math.hypot(last[0] - x0, last[1] - y0) < 0.2)) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x0, y0, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (!isPen) {
    ctx.strokeStyle = color;
    ctx.lineWidth = radius * 2;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    if (points.length === 2) {
      ctx.lineTo(last[0], last[1]);
    } else {
      for (let i = 1; i < points.length - 1; i++) {
        const [px, py] = points[i];
        const [nx, ny] = points[i + 1];
        ctx.quadraticCurveTo(px, py, (px + nx) * 0.5, (py + ny) * 0.5);
      }
      ctx.lineTo(last[0], last[1]);
    }
    ctx.stroke();
    return;
  }

  const cumLen = new Array<number>(points.length);
  cumLen[0] = 0;
  for (let i = 1; i < points.length; i++) {
    cumLen[i] = cumLen[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  const totalLen = cumLen[points.length - 1];
  if (totalLen < 0.2) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x0, y0, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [from, to] of splitHairpins(points)) {
    tracePenSegment(ctx, points, cumLen, totalLen, from, to);
  }
  ctx.fill();
}
