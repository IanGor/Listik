/**
 * iPadOS can overlay window controls on the top-left corner of an installed
 * app, including a window whose reported size matches the screen. WebKit
 * exposes no reliable visibility flag. Reserve their leading slot throughout
 * the installed iPad app's lifetime, independent of resizing or the keyboard.
 */

/** Room the controls take from the window's left edge, px (the pill ends ~61 px in). */
export const CONTROLS_INSET = 76;
/** Vertical exclusion zone measured from the web viewport top. */
export const CONTROLS_TOP = 52;

const standalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** iPadOS reports itself as a Mac with a touch screen. */
const ipad = () => /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Browser tabs and other platforms do not have the installed iPad overlay. */
export function controlsInset(isIPad: boolean, installed: boolean): number {
  return isIPad && installed ? CONTROLS_INSET : 0;
}

/** Reserve the OS exclusion zone until the view is disposed. */
export function watchWindowControls(): () => void {
  if (typeof window === 'undefined') return () => {};
  const inset = controlsInset(ipad(), standalone());
  if (!inset) return () => {};
  const root = document.documentElement;
  root.style.setProperty('--controls-left', `${inset}px`);
  root.style.setProperty('--controls-top', `${CONTROLS_TOP}px`);
  return () => {
    root.style.removeProperty('--controls-left');
    root.style.removeProperty('--controls-top');
  };
}
