import { describe, expect, it } from 'vitest';
import { NotebookTouch } from '../src/view/notebook-touch';

const finger = (id: number, y: number, time: number, x = 20) => ({ id, x, y, time });

describe('weekly notebook touch gestures', () => {
  it('lets one finger tap or drag without scrolling', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 200, 0), false);
    expect(touch.move(finger(1, 205, 20))).toBe(0);
    expect(touch.finish(finger(1, 205, 35), false)).toEqual({ tap: true, velocity: 0 });

    touch.start(finger(2, 200, 60), false);
    expect(touch.move(finger(2, 20, 90))).toBe(0);
    expect(touch.finish(finger(2, 200, 100), false)).toEqual({ tap: false, velocity: 0 });
  });

  it('scrolls by the midpoint delta and starts coasting once both fingers have lifted', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    expect(touch.move(finger(1, 120, 25))).toBe(15);
    expect(touch.move(finger(2, 180, 25))).toBe(15);
    expect(touch.finish(finger(1, 120, 35), false)).toEqual({ tap: false, velocity: 0 });
    expect(touch.move(finger(2, 130, 40))).toBe(0);
    expect(touch.finish(finger(2, 130, 45), false)).toEqual({ tap: false, velocity: 1.2 });
  });

  it('drops pending momentum if the remaining finger rests or the gesture is cancelled', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 100, 25));
    touch.finish(finger(1, 100, 40), false);
    expect(touch.finish(finger(2, 210, 200), false)).toEqual({ tap: false, velocity: 0 });

    touch.start(finger(1, 150, 250), false);
    touch.start(finger(2, 210, 260), false);
    touch.move(finger(1, 100, 275));
    touch.finish(finger(1, 100, 280), false);
    expect(touch.finish(finger(2, 210, 290), true)).toEqual({ tap: false, velocity: 0 });
  });

  it('coasts after a quick movement that follows a long hold', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 110, 1250));
    touch.move(finger(2, 170, 1250));
    touch.finish(finger(1, 110, 1260), false);
    expect(touch.finish(finger(2, 170, 1262), false)).toEqual({ tap: false, velocity: 0.5 });
  });

  it('rebases after a third contact and when a second finger returns', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 120, 20));
    touch.start(finger(3, 280, 25), false);
    expect(touch.move(finger(1, 80, 30))).toBe(0);
    expect(touch.finish(finger(3, 280, 35), false)).toEqual({ tap: false, velocity: 0 });
    expect(touch.move(finger(2, 200, 40))).toBe(5);
    touch.finish(finger(1, 80, 45), false);
    touch.start(finger(4, 115, 50), false);
    expect(touch.move(finger(4, 135, 55))).toBe(-10);
  });

  it('blocks contacts around a pen stroke until all held touches have lifted', () => {
    const touch = new NotebookTouch();
    touch.start(finger(1, 150, 0), false);
    touch.start(finger(2, 210, 10), false);
    touch.move(finger(1, 140, 20));
    touch.block();
    expect(touch.move(finger(2, 160, 30))).toBe(0);
    touch.finish(finger(2, 160, 35), false);
    touch.start(finger(3, 250, 40), true);
    expect(touch.move(finger(3, 200, 50))).toBe(0);
    touch.finish(finger(3, 200, 60), false);
    touch.start(finger(4, 250, 500), false);
    expect(touch.move(finger(4, 200, 520))).toBe(0);
    touch.finish(finger(4, 200, 530), false);
    expect(touch.finish(finger(1, 140, 540), false)).toEqual({ tap: false, velocity: 0 });

    touch.start(finger(5, 250, 600), false);
    touch.start(finger(6, 310, 610), false);
    expect(touch.move(finger(6, 280, 630))).toBe(15);
  });
});
