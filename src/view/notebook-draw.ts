import type { Ink, InkPoint } from '../model/notebook';

export type InkPalette = Record<Ink, string> & { dark: boolean };

export function drawInk(ctx: CanvasRenderingContext2D, points: InkPoint[], ink: Ink, palette: InkPalette): void {
  if (!points.length) return;
  const isPen = ink === 'pen';
  const color = palette[ink];
  const radius = points[0][2];
  ctx.globalCompositeOperation = !isPen && !palette.dark ? 'multiply' : 'source-over';

  const [x0, y0] = points[0];
  const last = points[points.length - 1];
  if (points.length === 1 || (points.length === 2 && Math.hypot(last[0] - x0, last[1] - y0) < 0.1)) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x0, y0, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = radius * 2;
  ctx.lineCap = isPen ? 'round' : 'butt';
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
}
