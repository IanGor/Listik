import { onCleanup, onMount } from 'solid-js';
import { tabDropIndex, type TabsStore } from './tabs';

const HOLD_MS = 220;
const SLOP = 5;
const SCROLL_EDGE = 36;

export function createTabDrag(list: () => HTMLDivElement, tabs: TabsStore) {
  let cancel: (() => void) | undefined;
  let suppressClick = false;
  let touchDrag = false;
  onCleanup(() => cancel?.());
  onMount(() => {
    const strip = list();
    // Pointer capture doesn't stop native panning once a finger picks up a tab.
    const onTouchMove = (event: TouchEvent) => {
      if (touchDrag && event.cancelable) event.preventDefault();
    };
    strip.addEventListener('touchmove', onTouchMove, { passive: false });
    onCleanup(() => strip.removeEventListener('touchmove', onTouchMove));
  });

  function start(e: PointerEvent, id: string, item: HTMLElement) {
    if (!e.isPrimary || e.button !== 0 || tabs.tabs().length < 2) return;
    cancel?.();

    const handle = e.currentTarget as HTMLButtonElement;
    const strip = list();
    const pointerId = e.pointerId;
    const touch = e.pointerType === 'touch';
    const startX = e.clientX;
    let x = startX;
    let items: HTMLElement[] = [];
    let from = -1;
    let to = -1;
    let hold = 0;
    let frame = 0;
    let lastFrame = 0;
    let startScroll = 0;
    let dragging = false;

    const sameOrder = () => {
      const entries = tabs.tabs();
      return entries.length === items.length && entries.every((tab, i) => tab.id === items[i].dataset.tabId);
    };

    function render() {
      const last = items[items.length - 1];
      const width = item.offsetWidth;
      const left = item.offsetLeft;
      const previous = items[from - 1];
      const gap = previous
        ? left - previous.offsetLeft - previous.offsetWidth
        : items[1].offsetLeft - left - width;
      const travel = x - startX + strip.scrollLeft - startScroll;
      const offset = Math.max(-left, Math.min(last.offsetLeft + last.offsetWidth - left - width, travel));
      const centers = items.map((el) => el.offsetLeft + el.offsetWidth / 2);
      to = tabDropIndex(centers, from, left + offset, left + offset + width);

      items.forEach((el, i) => {
        let shift = 0;
        if (i === from) shift = offset;
        else if (i > from && i <= to) shift = -width - gap;
        else if (i < from && i >= to) shift = width + gap;
        el.style.transform = shift ? `translateX(${shift}px)` : '';
      });
    }

    function tick(time: number) {
      if (!sameOrder()) return finish();
      const bounds = strip.getBoundingClientRect();
      const edge = Math.min(SCROLL_EDGE, bounds.width / 2);
      const pressure = x < bounds.left + edge ? x - bounds.left - edge
        : x > bounds.right - edge ? x - bounds.right + edge : 0;
      const strength = Math.max(-1, Math.min(1, pressure / edge));
      const elapsed = Math.min(time - lastFrame, 32);
      lastFrame = time;
      const scroll = strip.scrollLeft;
      if (strength) strip.scrollLeft += strength * elapsed * 0.9;
      if (strip.scrollLeft !== scroll) render();
      frame = requestAnimationFrame(tick);
    }

    function begin() {
      items = Array.from(strip.querySelectorAll<HTMLElement>('.minimal-tab-item'));
      from = items.indexOf(item);
      if (from < 0 || items.length < 2) return finish();
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        finish();
        return;
      }

      startScroll = strip.scrollLeft;
      suppressClick = true;
      dragging = true;
      touchDrag = touch;
      strip.classList.add('reordering');
      item.classList.add('dragged-tab');
      render();
      lastFrame = performance.now();
      frame = requestAnimationFrame(tick);
    }

    function finish(commit = false) {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      handle.removeEventListener('lostpointercapture', onLostCapture);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      cancel = undefined;
      if (!dragging) return;
      touchDrag = false;

      const left = item.getBoundingClientRect().left;
      strip.classList.remove('reordering');
      item.classList.remove('dragged-tab');
      for (const el of items) el.style.transform = '';
      if (commit && sameOrder()) tabs.move(id, to);

      if (item.isConnected && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const shift = left - item.getBoundingClientRect().left;
        if (shift) item.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], {
          duration: 140,
          easing: 'ease-out',
        });
      }
    }

    function onMove(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      x = event.clientX;
      if (dragging) render();
      else if (Math.hypot(x - startX, event.clientY - e.clientY) >= SLOP) {
        if (touch) finish();
        else begin();
      }
    }

    function onUp(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      if (dragging) {
        x = event.clientX;
        render();
      }
      finish(true);
    }

    function onCancel(event: PointerEvent) {
      if (event.pointerId === pointerId) finish();
    }

    function onLostCapture(event: PointerEvent) {
      // Touch can transfer implicit capture from an icon or title to the button.
      if (event.target === handle) onCancel(event);
    }

    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !dragging) return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    }

    cancel = finish;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    handle.addEventListener('lostpointercapture', onLostCapture);
    if (touch) hold = window.setTimeout(begin, HOLD_MS);
  }

  return {
    start,
    resetClick: (event: PointerEvent) => {
      if (event.isPrimary) suppressClick = false;
    },
    onClick: (event: MouseEvent) => {
      if (!suppressClick || !event.detail) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = false;
    },
  };
}
