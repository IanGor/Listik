// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  TEXT_SCALE_DEFAULT,
  TEXT_SCALE_KEY,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
  clampTextScalePercent,
  readTextScalePercent,
  resetTextScale,
  setTextScalePercent,
  stepTextScale,
  syncTextScaleFromStorage,
  textScalePercent,
} from '../src/view/textsize';

describe('editor text size preference', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.style.removeProperty('--font-scale');
    syncTextScaleFromStorage();
  });

  it('clamps and snaps percentages to 5% steps within 85%–150%', () => {
    expect(clampTextScalePercent(100)).toBe(100);
    expect(clampTextScalePercent(102)).toBe(100);
    expect(clampTextScalePercent(103)).toBe(105);
    expect(clampTextScalePercent(70)).toBe(TEXT_SCALE_MIN);
    expect(clampTextScalePercent(190)).toBe(TEXT_SCALE_MAX);
    expect(clampTextScalePercent(Number.NaN)).toBe(TEXT_SCALE_DEFAULT);
  });

  it('steps by 5%, persists non-default scale locally, and resets cleanly to 100%', () => {
    expect(textScalePercent()).toBe(100);
    expect(localStorage.getItem(TEXT_SCALE_KEY)).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('');

    expect(stepTextScale(1)).toBe(105);
    expect(stepTextScale(2)).toBe(115);
    expect(textScalePercent()).toBe(115);
    expect(localStorage.getItem(TEXT_SCALE_KEY)).toBe('1.15');
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1.15');

    expect(resetTextScale()).toBe(100);
    expect(textScalePercent()).toBe(100);
    expect(localStorage.getItem(TEXT_SCALE_KEY)).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('');
  });

  it('respects min/max bounds and recovers from invalid stored values', () => {
    setTextScalePercent(TEXT_SCALE_MAX);
    expect(stepTextScale(1)).toBe(TEXT_SCALE_MAX);

    setTextScalePercent(TEXT_SCALE_MIN);
    expect(stepTextScale(-1)).toBe(TEXT_SCALE_MIN);

    localStorage.setItem(TEXT_SCALE_KEY, 'not-a-number');
    expect(readTextScalePercent()).toBe(TEXT_SCALE_DEFAULT);

    localStorage.setItem(TEXT_SCALE_KEY, '1.23');
    expect(syncTextScaleFromStorage()).toBe(125);
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1.25');
  });
});
