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
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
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
  const update = () => {
    const active = document.activeElement;
    const editing = active instanceof HTMLElement && (active.isContentEditable || active.matches('input, textarea'));
    if (!(editing && innerWidth === view.w && innerHeight < view.h)) view = { w: innerWidth, h: innerHeight };
    // screen does not always rotate with the viewport on iPadOS.
    const long = Math.max(screen.width, screen.height);
    const short = Math.min(screen.width, screen.height);
    const display = view.w >= view.h ? { w: long, h: short } : { w: short, h: long };
    const fullscreen = !!document.fullscreenElement ||
      !!(document as Document & { webkitFullscreenElement?: Element }).webkitFullscreenElement ||
      fullMode.matches || fillsScreen(view, display);
    const inset = controlsInset(true, true, fullscreen);
    root.style.setProperty('--controls-left', `${inset}px`);
    root.style.setProperty('--controls-top', `${inset ? CONTROLS_TOP : 0}px`);
  };
  update();
  addEventListener('resize', update);
  addEventListener('orientationchange', update);
  visualViewport?.addEventListener('resize', update);
  document.addEventListener('fullscreenchange', update);
  document.addEventListener('webkitfullscreenchange', update);
  fullMode.addEventListener('change', update);
  return () => {
    removeEventListener('resize', update);
    removeEventListener('orientationchange', update);
    visualViewport?.removeEventListener('resize', update);
    document.removeEventListener('fullscreenchange', update);
    document.removeEventListener('webkitfullscreenchange', update);
    fullMode.removeEventListener('change', update);
    root.style.removeProperty('--controls-left');
    root.style.removeProperty('--controls-top');
  };
}
