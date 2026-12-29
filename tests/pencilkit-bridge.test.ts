import { describe, expect, it } from 'vitest';
import { makeStroke, NotebookInk } from '../src/model/notebook';
import {
  hasNativePencilKit,
  postPencilMessage,
  rectsIntersect,
  registerPencilCallbacks,
  serializeStroke,
  type IncomingPencilCallbacks,
  type OutgoingPencilMessage,
} from '../src/view/pencilkit-bridge';

describe('pencilkit-bridge', () => {
  it('detects absence of native handler in non-WebKit environments', () => {
    expect(hasNativePencilKit()).toBe(false);
    expect(postPencilMessage({ type: 'unmount', sheetId: 'w1' })).toBe(false);
  });

  it('posts JSON-encoded messages when WebKit handler is present', () => {
    const received: unknown[] = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      webkit: {
        messageHandlers: {
          listikPencil: {
            postMessage: (body: unknown) => received.push(body),
          },
        },
      },
    };
    try {
      expect(hasNativePencilKit()).toBe(true);
      const msg: OutgoingPencilMessage = {
        type: 'tool',
        sheetId: 'week-52',
        tool: 'yellow',
        readOnly: false,
      };
      expect(postPencilMessage(msg)).toBe(true);
      expect(received).toHaveLength(1);
      expect(typeof received[0]).toBe('string');
      expect(JSON.parse(received[0] as string)).toEqual(msg);
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('registers and cleans up window.__listikPencil callbacks safely', () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const fakeWindow: Record<string, unknown> = {};
    (globalThis as { window?: unknown }).window = fakeWindow;
    try {
      const calls: string[] = [];
      const cb: IncomingPencilCallbacks = {
        onStrokeChange: () => calls.push('stroke'),
        onCameraChange: () => calls.push('camera'),
        onPlacePortal: () => calls.push('place'),
        onFollowPortal: () => calls.push('follow'),
        onRemovePortal: () => calls.push('remove'),
        onToolChange: () => calls.push('tool'),
        onUndoRedo: () => calls.push('undoredo'),
        onEngage: () => calls.push('engage'),
      };
      const unregister = registerPencilCallbacks(cb);
      expect(fakeWindow.__listikPencil).toBe(cb);
      (fakeWindow.__listikPencil as IncomingPencilCallbacks).onEngage({ sheetId: 'w1' });
      (fakeWindow.__listikPencil as IncomingPencilCallbacks).onUndoRedo({ sheetId: 'w1', redo: false });
      expect(calls).toEqual(['engage', 'undoredo']);
      unregister();
      expect(fakeWindow.__listikPencil).toBeUndefined();
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('serializes NotebookInk strokes in deterministic order with optional custom color', () => {
    const s2 = makeStroke('b', 'yellow', [[10, 20, 13], [30, 40, 13]], 2, 'rgba(245, 217, 108, 0.45)');
    const s1 = makeStroke('a', 'pen', [[1, 2, 1.4], [5, 6, 1.5]], 1);
    const ink = new NotebookInk([s2, s1]);
    expect(ink.get('a')).toBe(s1);
    expect(ink.get('missing')).toBeUndefined();
    expect(s1).not.toHaveProperty('color');
    expect(ink.allStrokes().map(serializeStroke)).toEqual([
      { id: 'a', ink: 'pen', order: 1, points: [[1, 2, 1.4], [5, 6, 1.5]] },
      { id: 'b', ink: 'yellow', color: 'rgba(245, 217, 108, 0.45)', order: 2, points: [[10, 20, 13], [30, 40, 13]] },
    ]);
  });

  it('checks rectangle intersection accurately for overlay detection', () => {
    const canvas = { x: 260, y: 88, width: 764, height: 680 };
    expect(rectsIntersect(canvas, { x: 800, y: 40, width: 200, height: 120 })).toBe(true);
    expect(rectsIntersect(canvas, { x: 0, y: 0, width: 260, height: 768 })).toBe(false);
    expect(rectsIntersect(canvas, { x: 260, y: 0, width: 764, height: 88 })).toBe(false);
    expect(rectsIntersect(canvas, { x: 400, y: 200, width: 0, height: 100 })).toBe(false);
  });
});
