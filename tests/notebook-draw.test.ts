import { describe, expect, it, vi } from 'vitest';
import { drawInk } from '../src/view/notebook-draw';

const palette = { pen: '#222', yellow: '#ff0', red: '#f00', green: '#0f0', dark: false };

function context() {
  const path = {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
  };
  return { path, ctx: path as unknown as CanvasRenderingContext2D };
}

describe('notebook stroke outline', () => {
  it('curves both sides of the pen stroke and rounds the ends at their stored radii', () => {
    const { path, ctx } = context();
    drawInk(ctx, [[10, 4, 1], [20, 4, 2], [30, 4, 1.5]], 'pen', palette);

    expect(path.quadraticCurveTo.mock.calls).toEqual([
      [20, 6, 25, 5.75],
      [20, 2, 15, 2.5],
    ]);
    expect(path.arc.mock.calls).toEqual([
      [30, 4, 1.5, Math.PI / 2, -Math.PI / 2, true],
      [10, 4, 1, -Math.PI / 2, -3 * Math.PI / 2, true],
    ]);
    expect(path.fill).toHaveBeenCalledTimes(1);
  });

  it('rounds a sharp reversal on both passes in one fill', () => {
    const { path, ctx } = context();
    drawInk(ctx, [[10, 4, 1], [20, 4, 1.5], [13, 5, 1]], 'pen', palette);
    expect(path.arc.mock.calls.filter(([x, y]) => x === 20 && y === 4)).toHaveLength(2);
    expect(path.fill).toHaveBeenCalledTimes(1);
  });

  it('draws a tap as one circle and keeps marker ends flat', () => {
    const tap = context();
    drawInk(tap.ctx, [[10, 4, 0.75]], 'pen', palette);
    expect(tap.path.arc).toHaveBeenCalledExactlyOnceWith(10, 4, 0.75, 0, -Math.PI * 2, true);

    const marker = context();
    drawInk(marker.ctx, [[10, 4, 6.5], [30, 4, 6.5]], 'yellow', palette);
    expect(marker.path.arc).not.toHaveBeenCalled();
    expect(marker.path.lineTo).toHaveBeenCalledWith(30, -2.5);
    expect(marker.ctx.globalCompositeOperation).toBe('multiply');
  });
});
