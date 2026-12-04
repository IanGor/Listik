import type { Ink, InkPoint } from '../model/notebook';

export type InkPalette = Record<Ink, string> & { dark: boolean };

export function drawInk(ctx: CanvasRenderingContext2D, points: InkPoint[], ink: Ink, palette: InkPalette): void {
  if (!points.length) return;
  ctx.fillStyle = palette[ink];
  ctx.globalCompositeOperation = ink !== 'pen' && !palette.dark ? 'multiply' : 'source-over';
  const [x, y, radius] = points[0];
  const last = points[points.length - 1];
  ctx.beginPath();
  if (points.length === 1 || (points.length === 2 && Math.hypot(last[0] - x, last[1] - y) < 0.1)) {
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const [px, py, r] = points[i];
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(i + 1, points.length - 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const length = Math.hypot(dx, dy) || 1;
    const taper = ink === 'pen' ? Math.min(1, 0.45 + i * 0.24, 0.3 + (points.length - 1 - i) * 0.26) : 1;
    const nx = -dy / length * r * taper, ny = dx / length * r * taper;
    left.push([px + nx, py + ny]);
    right.push([px - nx, py - ny]);
  }
  const edge = (side: [number, number][]) => {
    for (let i = 1; i < side.length; i++) {
      const [x, y] = side[i - 1];
      ctx.quadraticCurveTo(x, y, (x + side[i][0]) / 2, (y + side[i][1]) / 2);
    }
    ctx.lineTo(...side[side.length - 1]);
  };
  ctx.moveTo(...left[0]);
  edge(left);
  ctx.lineTo(...right[right.length - 1]);
  edge(right.reverse());
  ctx.closePath();
  ctx.fill();
}
