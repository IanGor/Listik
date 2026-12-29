import { hasNativePencilKit } from './pencilkit-bridge';

/** iPadOS window controls share the header row in windows, but move above it in fullscreen. */
export const CONTROLS_INSET = 76;
export const CONTROLS_TOP = 52;

type Size = { w: number; h: number };

/** Fullscreen matches the display width; only the system status bar may reduce its height. */
export function fillsScreen(view: Size, display: Size): boolean {
  const heightGap = display.h - view.h;
  return Math.abs(display.w - view.w) <= 2 && heightGap >= -2 && heightGap <= 80;
}

const standalone = () =>
  matchMedia('(display-mode: standalone)').matches
  || (navigator as { standalone?: boolean }).standalone === true
  || hasNativePencilKit();
const ipad = () => /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function controlsInset(isIPad: boolean, installed: boolean, fullscreen = false): number {
  return isIPad && installed && !fullscreen ? CONTROLS_INSET : 0;
}

/** Follow fullscreen and window resizing without mistaking the software keyboard for a window. */
export function watchWindowControls(): () => void {
  if (typeof window === 'undefined' || !ipad() || !standalone()) return () => {};
  const root = document.documentElement;
  const fullMode = matchMedia('(display-mode: fullscreen)');
  let view: Size = { w: innerWidth, h: innerHeight };
  // Remember the largest display/viewport bounds seen in this session: in iPadOS
  // windowed mode WebKit can report `screen` equal to the resized window itself.
  let maxLong = Math.max(screen.width, screen.height, view.w, view.h);
  let maxShort = Math.min(
    Math.max(screen.width, screen.height) === screen.width ? screen.height : screen.width,
    maxLong,
  );
  let raf = 0;
  const update = () => {
    const w = innerWidth || root.clientWidth;
    const h = innerHeight || root.clientHeight;
    const active = document.activeElement;
    const editing = active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea'));
    if (!(editing && w === view.w && h < view.h)) view = { w, h };
    // screen does not always rotate with the viewport on iPadOS.
    const sLong = Math.max(screen.width, screen.height);
    const sShort = Math.min(screen.width, screen.height);
    const vLong = Math.max(view.w, view.h);
    const vShort = Math.min(view.w, view.h);
    if (sLong > maxLong) maxLong = sLong;
    if (sShort > maxShort) maxShort = sShort;
    if (vLong > maxLong) maxLong = vLong;
    if (vShort > maxShort) maxShort = vShort;
    const display = view.w >= view.h ? { w: maxLong, h: maxShort } : { w: maxShort, h: maxLong };
    const fullscreen = !!document.fullscreenElement ||
      !!(document as Document & { webkitFullscreenElement?: Element }).webkitFullscreenElement ||
      fullMode.matches || fillsScreen(view, display);
    const inset = controlsInset(true, true, fullscreen);
    root.style.setProperty('--controls-left', `${inset}px`);
    root.style.setProperty('--controls-top', `${inset ? CONTROLS_TOP : 0}px`);
  };
  const schedule = () => {
    update();
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      raf = 0;
      update();
    });
  };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
  ro?.observe(root);
  update();
  addEventListener('resize', schedule);
  addEventListener('orientationchange', schedule);
  addEventListener('pageshow', schedule);
  visualViewport?.addEventListener('resize', schedule);
  document.addEventListener('fullscreenchange', schedule);
  document.addEventListener('webkitfullscreenchange', schedule);
  document.addEventListener('visibilitychange', schedule);
  fullMode.addEventListener('change', schedule);
  return () => {
    if (raf) cancelAnimationFrame(raf);
    ro?.disconnect();
    removeEventListener('resize', schedule);
    removeEventListener('orientationchange', schedule);
    removeEventListener('pageshow', schedule);
    visualViewport?.removeEventListener('resize', schedule);
    document.removeEventListener('fullscreenchange', schedule);
    document.removeEventListener('webkitfullscreenchange', schedule);
    document.removeEventListener('visibilitychange', schedule);
    fullMode.removeEventListener('change', schedule);
    root.style.removeProperty('--controls-left');
    root.style.removeProperty('--controls-top');
  };
}
