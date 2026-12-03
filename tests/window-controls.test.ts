import { describe, expect, it } from 'vitest';
import { CONTROLS_INSET, controlsInset } from '../src/view/window-controls';

describe('controlsInset', () => {
  it('reserves the controls slot for an installed iPad app regardless of window geometry', () => {
    expect(controlsInset(true, true)).toBe(CONTROLS_INSET);
  });

  it('does not reserve an OS overlay inside a browser tab', () => {
    expect(controlsInset(true, false)).toBe(0);
  });

  it('leaves other platforms unchanged, including installed desktop apps', () => {
    expect(controlsInset(false, true)).toBe(0);
    expect(controlsInset(false, false)).toBe(0);
  });
});
