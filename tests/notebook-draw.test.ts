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
  it('draws a deterministic organic pencil outline with a graphite core and tapered ends', () => {
    const first = context();
    const second = context();
    const points: [number, number, number][] = [[10, 4, 1], [20, 4, 2], [30, 4, 1.8], [40, 4, 1.5]];
    drawInk(first.ctx, points, 'pen', palette);
    drawInk(second.ctx, points, 'pen', palette);

    expect(first.path.quadraticCurveTo.mock.calls).toEqual(second.path.quadraticCurveTo.mock.calls);
    expect(first.path.arc.mock.calls).toEqual(second.path.arc.mock.calls);
    expect(first.path.fill).toHaveBeenCalledTimes(2);
    // Outer pass end cap tapers below the raw radius, and start cap tapers too.
    expect(first.path.arc.mock.calls[0][2]).toBeCloseTo(1.5 * 0.65);
    expect(first.path.arc.mock.calls[1][2]).toBeCloseTo(1 * 0.72);
    expect(first.ctx.globalAlpha).toBe(1);
  });

  it('rounds a sharp reversal on both passes', () => {
    const { path, ctx } = context();
    drawInk(ctx, [[10, 4, 1], [20, 4, 1.5], [13, 5, 1]], 'pen', palette);
    expect(path.arc.mock.calls.filter(([x, y]) => x === 20 && y === 4)).toHaveLength(4);
    expect(path.fill).toHaveBeenCalledTimes(2);
  });

  it('draws a tap as one circle and keeps marker ends flat', () => {
    const tap = context();
    drawInk(tap.ctx, [[10, 4, 0.75]], 'pen', palette);
    expect(tap.path.arc).toHaveBeenCalledExactlyOnceWith(10, 4, 0.75, 0, -Math.PI * 2, true);
    expect(tap.path.fill).toHaveBeenCalledTimes(1);

    const marker = context();
    drawInk(marker.ctx, [[10, 4, 6.5], [30, 4, 6.5]], 'yellow', palette);
    expect(marker.path.arc).not.toHaveBeenCalled();
    expect(marker.path.lineTo).toHaveBeenCalledWith(30, -2.5);
    expect(marker.ctx.globalCompositeOperation).toBe('multiply');
    expect(marker.path.fill).toHaveBeenCalledTimes(1);
  });
});
