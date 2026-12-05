import type { Ink, InkPoint } from '../model/notebook';

export type InkPalette = Record<Ink, string> & { dark: boolean };

export function drawInk(ctx: CanvasRenderingContext2D, points: InkPoint[], ink: Ink, palette: InkPalette): void {
  if (!points.length) return;
  ctx.fillStyle = palette[ink];
  ctx.globalCompositeOperation = ink !== 'pen' && !palette.dark ? 'multiply' : 'source-over';
  ctx.beginPath();
  let start = 0;
  if (ink === 'pen') {
    for (let i = 1; i < points.length - 1; i++) {
      const [x, y] = points[i];
      const dx = x - points[i - 1][0], dy = y - points[i - 1][1];
      const nx = points[i + 1][0] - x, ny = points[i + 1][1] - y;
      // Round a hairpin with overlapping caps before the two sides can cross.
      if (dx * nx + dy * ny < -0.7 * Math.hypot(dx, dy) * Math.hypot(nx, ny)) {
        outline(ctx, points.slice(start, i + 1), ink);
        start = i;
      }
    }
  }
  outline(ctx, start ? points.slice(start) : points, ink);
  ctx.fill();
}

function outline(ctx: CanvasRenderingContext2D, points: InkPoint[], ink: Ink): void {
  const [x, y, radius] = points[0];
  const last = points[points.length - 1];
  if (points.length === 1 || (points.length === 2 && Math.hypot(last[0] - x, last[1] - y) < 0.1)) {
    ctx.moveTo(x + radius, y);
    ctx.arc(x, y, radius, 0, -Math.PI * 2, true);
    return;
  }
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const [px, py, r] = points[i];
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(i + 1, points.length - 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const direction = dx || dy ? Math.atan2(dy, dx) : Math.atan2(py - a[1], px - a[0]);
    const nx = -Math.sin(direction) * r, ny = Math.cos(direction) * r;
    left.push([px + nx, py + ny]);
    right.push([px - nx, py - ny]);
  }
  const edge = (side: [number, number][]) => {
    for (let i = 1; i < side.length - 1; i++) {
      const [x, y] = side[i];
      ctx.quadraticCurveTo(x, y, (x + side[i + 1][0]) / 2, (y + side[i + 1][1]) / 2);
    }
    ctx.lineTo(...side[side.length - 1]);
  };
  const cap = ([x, y, radius]: InkPoint, from: [number, number], to: [number, number]) => {
    if (ink === 'pen') {
      const angle = Math.atan2(from[1] - y, from[0] - x);
      ctx.arc(x, y, radius, angle, angle - Math.PI, true);
    } else {
      ctx.lineTo(...to);
    }
  };
  ctx.moveTo(...left[0]);
  edge(left);
  cap(last, left[left.length - 1], right[right.length - 1]);
  edge(right.reverse());
  cap(points[0], right[right.length - 1], left[0]);
  ctx.closePath();
}
