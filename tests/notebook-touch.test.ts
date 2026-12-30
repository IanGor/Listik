import { describe, expect, it } from 'vitest';
import { NotebookTouch } from '../src/view/notebook-touch';

const finger = (id: number, y: number, time: number, x = 20) => ({ id, x, y, time });

describe('weekly notebook touch gestures', () => {
  it('lets one finger tap or drag without scrolling', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 200, 0), false);
    expect(touch.move(finger(1, 205, 20))).toBeNull();
    expect(touch.finish(finger(1, 205, 35), false)).toEqual({ tap: true, vx: 0, vy: 0 });

    touch.start(finger(2, 200, 60), false);
    expect(touch.move(finger(2, 20, 90))).toBeNull();
    expect(touch.finish(finger(2, 200, 100), false)).toEqual({ tap: false, vx: 0, vy: 0 });
  });

  it('pans in 2D by the midpoint delta and starts coasting once both fingers have lifted', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0, 100), false);
    touch.start(finger(2, 210, 10, 100), false);
    const firstMove = touch.move(finger(1, 120, 25, 80))!;
    expect(firstMove.prevX - firstMove.x).toBe(10);
    expect(firstMove.prevY - firstMove.y).toBe(15);
    const secondMove = touch.move(finger(2, 180, 25, 80))!;
    expect(secondMove.prevX - secondMove.x).toBe(10);
    expect(secondMove.prevY - secondMove.y).toBe(15);
    expect(touch.finish(finger(1, 120, 35, 80), false)).toEqual({ tap: false, vx: 0, vy: 0 });
    expect(touch.move(finger(2, 130, 40, 80))).toBeNull();
    expect(touch.finish(finger(2, 130, 45, 80), false)).toEqual({ tap: false, vx: 0.8, vy: 1.2 });
  });

  it('ignores small finger-distance jitter during two-finger panning without zooming', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 200, 0, 100), false);
    touch.start(finger(2, 200, 10, 300), false); // dist = 200
    const m1 = touch.move(finger(1, 140, 20, 100))!; // dist = ~208.8 (< 18px slop)
    expect(m1.scale).toBe(1);
    const m2 = touch.move(finger(2, 140, 20, 300))!; // dist = 200
    expect(m2.scale).toBe(1);
  });

  it('computes pinch scale factor without an initial jump past slop and suppresses coasting after a pure pinch', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 200, 0, 100), false);
    touch.start(finger(2, 200, 10, 300), false); // dist = 200, mid = (200, 200)
    const pinch1 = touch.move(finger(1, 200, 25, 150))!; // dist = 150 (crosses slop; anchors cleanly at 1.0)
    expect(pinch1.scale).toBe(1);
    const pinch2 = touch.move(finger(2, 200, 35, 250))!; // dist = 100
    expect(pinch2.scale).toBeCloseTo(100 / 150, 5);
    touch.finish(finger(1, 200, 40, 150), false);
    expect(touch.finish(finger(2, 200, 45, 250), false)).toEqual({ tap: false, vx: 0, vy: 0 });
  });

  it('drops pending momentum if the remaining finger rests or the gesture is cancelled', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 100, 25));
    touch.finish(finger(1, 100, 40), false);
    expect(touch.finish(finger(2, 210, 200), false)).toEqual({ tap: false, vx: 0, vy: 0 });

    touch.start(finger(1, 150, 250), false);
    touch.start(finger(2, 210, 260), false);
    touch.move(finger(1, 100, 275));
    touch.finish(finger(1, 100, 280), false);
    expect(touch.finish(finger(2, 210, 290), true)).toEqual({ tap: false, vx: 0, vy: 0 });
  });

  it('coasts after a quick movement that follows a long hold', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 110, 1250));
    touch.move(finger(2, 170, 1250));
    touch.finish(finger(1, 110, 1260), false);
    expect(touch.finish(finger(2, 170, 1262), false)).toEqual({ tap: false, vx: 0, vy: 0.5 });
  });

  it('rebases after a third contact and when a second finger returns', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 120, 20));
    touch.start(finger(3, 280, 25), false);
    expect(touch.move(finger(1, 80, 30))).toBeNull();
    expect(touch.finish(finger(3, 280, 35), false)).toEqual({ tap: false, vx: 0, vy: 0 });
    const afterRebase = touch.move(finger(2, 200, 40))!;
    expect(afterRebase.prevY - afterRebase.y).toBe(5);
    touch.finish(finger(1, 80, 45), false);
    touch.start(finger(4, 115, 50), false);
    const secondReturn = touch.move(finger(4, 135, 55))!;
    expect(secondReturn.prevY - secondReturn.y).toBe(-10);
  });

  it('blocks contacts around a pen stroke until all held touches have lifted', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 140, 20));
    touch.block();
    expect(touch.move(finger(2, 160, 30))).toBeNull();
    touch.finish(finger(2, 160, 35), false);
    touch.start(finger(3, 250, 40), true);
    expect(touch.move(finger(3, 200, 50))).toBeNull();
    touch.finish(finger(3, 200, 60), false);
    touch.start(finger(4, 250, 500), false);
    expect(touch.move(finger(4, 200, 520))).toBeNull();
    touch.finish(finger(4, 200, 530), false);
    expect(touch.finish(finger(1, 140, 540), false)).toEqual({ tap: false, vx: 0, vy: 0 });

    touch.start(finger(5, 250, 600), false);
    touch.start(finger(6, 310, 610), false);
    const resumed = touch.move(finger(6, 280, 630))!;
    expect(resumed.prevY - resumed.y).toBe(15);
  });
});
