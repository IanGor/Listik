import { createSignal } from 'solid-js';

export const TEXT_SCALE_KEY = 'listik-text-scale';
export const TEXT_SCALE_MIN = 85;
export const TEXT_SCALE_MAX = 150;
export const TEXT_SCALE_STEP = 5;
export const TEXT_SCALE_DEFAULT = 100;

/** Snaps a percentage to the nearest 5% step and clamps it to 85%–150%. */
export function clampTextScalePercent(value: number): number {
  if (!Number.isFinite(value)) return TEXT_SCALE_DEFAULT;
  const snapped = Math.round(value / TEXT_SCALE_STEP) * TEXT_SCALE_STEP;
  return Math.max(TEXT_SCALE_MIN, Math.min(TEXT_SCALE_MAX, snapped));
}

/** Reads the saved scale factor from localStorage as a clamped percentage (100 when unset/invalid). */
export function readTextScalePercent(): number {
  try {
    const raw = localStorage.getItem(TEXT_SCALE_KEY);
    if (raw === null || raw.trim() === '') return TEXT_SCALE_DEFAULT;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return TEXT_SCALE_DEFAULT;
    return clampTextScalePercent(parsed * 100);
  } catch {
    return TEXT_SCALE_DEFAULT;
  }
}

const [textScalePercentSignal, setPercentSignal] = createSignal<number>(readTextScalePercent());

export const textScalePercent = textScalePercentSignal;

/** Applies the percentage to `--font-scale` on `documentElement` and persists non-default values locally. */
export function applyTextScale(percent: number): void {
  const clamped = clampTextScalePercent(percent);
  const factor = clamped / 100;
  if (typeof document !== 'undefined') {
    const style = document.documentElement.style;
    if (clamped === TEXT_SCALE_DEFAULT) style.removeProperty('--font-scale');
    else style.setProperty('--font-scale', String(factor));
  }
  try {
    if (clamped === TEXT_SCALE_DEFAULT) localStorage.removeItem(TEXT_SCALE_KEY);
    else localStorage.setItem(TEXT_SCALE_KEY, String(factor));
  } catch {
    /* Optional per-device view preference. */
  }
}

export function setTextScalePercent(percent: number): number {
  const clamped = clampTextScalePercent(percent);
  setPercentSignal(clamped);
  applyTextScale(clamped);
  return clamped;
}

export function stepTextScale(steps: number): number {
  return setTextScalePercent(textScalePercentSignal() + steps * TEXT_SCALE_STEP);
}

export function resetTextScale(): number {
  return setTextScalePercent(TEXT_SCALE_DEFAULT);
}

/** Re-reads localStorage, updates the reactive signal, and applies `--font-scale`. */
export function syncTextScaleFromStorage(): number {
  const percent = readTextScalePercent();
  setPercentSignal(percent);
  applyTextScale(percent);
  return percent;
}

if (typeof document !== 'undefined') {
  applyTextScale(textScalePercentSignal());
}
