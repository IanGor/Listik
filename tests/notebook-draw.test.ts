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
  it('draws a smooth single-pass filled pen ribbon with tapered rounded caps', () => {
    const { path, ctx } = context();
    const points: [number, number, number][] = [[10, 4, 1.4], [20, 8, 1.7], [30, 4, 1.5], [40, 10, 1.3]];
    drawInk(ctx, points, 'pen', palette);

    expect(path.fillStyle).toBe('#222');
    expect(path.globalCompositeOperation).toBe('source-over');
    expect(path.beginPath).toHaveBeenCalledTimes(1);
    expect(path.quadraticCurveTo.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(path.arc).toHaveBeenCalledTimes(2);
    // Start and end caps taper softly below nominal radii.
    const endCapRadius = path.arc.mock.calls[0][2];
    const startCapRadius = path.arc.mock.calls[1][2];
    expect(endCapRadius).toBeLessThan(1.3);
    expect(endCapRadius).toBeGreaterThan(0.6);
    expect(startCapRadius).toBeLessThan(1.4);
    expect(startCapRadius).toBeGreaterThan(0.9);
    expect(path.closePath).toHaveBeenCalledTimes(1);
    expect(path.fill).toHaveBeenCalledTimes(1);
    expect(path.stroke).not.toHaveBeenCalled();
  });

  it('splits sharp hairpins into cleanly capped segments within one fill pass', () => {
    const { path, ctx } = context();
    const points: [number, number, number][] = [[10, 10, 1.5], [40, 10, 1.5], [12, 12, 1.5]];
    drawInk(ctx, points, 'pen', palette);

    expect(path.beginPath).toHaveBeenCalledTimes(1);
    expect(path.arc).toHaveBeenCalledTimes(4);
    expect(path.closePath).toHaveBeenCalledTimes(2);
    expect(path.fill).toHaveBeenCalledTimes(1);
  });

  it('draws a tap as one filled circle and keeps marker ends flat with multiply blend', () => {
    const tap = context();
    drawInk(tap.ctx, [[10, 4, 1.45]], 'pen', palette);
    expect(tap.path.arc).toHaveBeenCalledExactlyOnceWith(10, 4, 1.45, 0, Math.PI * 2);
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
