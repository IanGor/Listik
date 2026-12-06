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
    fill: vi.fn(),
    stroke: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
    globalCompositeOperation: '',
  };
  return { path, ctx: path as unknown as CanvasRenderingContext2D };
}

describe('notebook stroke renderer', () => {
  it('draws a smooth single-pass monoline pen stroke with midpoint quadratic curves', () => {
    const { path, ctx } = context();
    const points: [number, number, number][] = [[10, 4, 1.25], [20, 8, 1.25], [30, 4, 1.25], [40, 10, 1.25]];
    drawInk(ctx, points, 'pen', palette);

    expect(path.strokeStyle).toBe('#222');
    expect(path.lineWidth).toBe(2.5);
    expect(path.lineCap).toBe('round');
    expect(path.lineJoin).toBe('round');
    expect(path.globalCompositeOperation).toBe('source-over');
    expect(path.moveTo).toHaveBeenCalledExactlyOnceWith(10, 4);
    expect(path.quadraticCurveTo.mock.calls).toEqual([
      [20, 8, 25, 6],
      [30, 4, 35, 7],
    ]);
    expect(path.lineTo).toHaveBeenCalledExactlyOnceWith(40, 10);
    expect(path.stroke).toHaveBeenCalledTimes(1);
    expect(path.fill).not.toHaveBeenCalled();
  });

  it('draws a tap as one filled circle and keeps marker ends flat with multiply blend', () => {
    const tap = context();
    drawInk(tap.ctx, [[10, 4, 1.25]], 'pen', palette);
    expect(tap.path.arc).toHaveBeenCalledExactlyOnceWith(10, 4, 1.25, 0, Math.PI * 2);
    expect(tap.path.fill).toHaveBeenCalledTimes(1);
    expect(tap.path.stroke).not.toHaveBeenCalled();

    const marker = context();
    drawInk(marker.ctx, [[10, 4, 13], [30, 4, 13]], 'yellow', palette);
    expect(marker.path.lineWidth).toBe(26);
    expect(marker.path.lineCap).toBe('butt');
    expect(marker.path.globalCompositeOperation).toBe('multiply');
    expect(marker.path.stroke).toHaveBeenCalledTimes(1);
  });
});
