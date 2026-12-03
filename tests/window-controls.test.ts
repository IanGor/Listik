import { describe, expect, it } from 'vitest';
import { CONTROLS_INSET, controlsInset, fillsScreen } from '../src/view/window-controls';

describe('controlsInset', () => {
  it('reserves the controls slot for an installed iPad app outside fullscreen', () => {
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

describe('fullscreen geometry fallback', () => {
  const display = { w: 1376, h: 1032 };
  it('accepts fullscreen with the system status bar', () => {
    expect(fillsScreen({ w: 1376, h: 1032 }, display)).toBe(true);
    expect(fillsScreen({ w: 1376, h: 972 }, display)).toBe(true);
    expect(controlsInset(true, true, true)).toBe(0);
  });
  it('keeps the protection in nearly full-size or shorter windows', () => {
    expect(fillsScreen({ w: 1330, h: 972 }, display)).toBe(false);
    expect(fillsScreen({ w: 1376, h: 815 }, display)).toBe(false);
    expect(fillsScreen({ w: 600, h: 800 }, display)).toBe(false);
  });
});
