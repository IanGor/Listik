import { Show, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import { applyAutoReplaces, autoReplaceBeforeCaret } from '../model/autoreplace';
import { timeCommandBefore, timeOfDay, TIME_COMMAND } from '../model/time';
import type { Outliner } from './outliner';
import { touchCapable } from './screen';

/**
 * Quick capture: one line over the outline for a thought that came up
 * mid-work, to the Inbox, without going there (`Outliner.capture`). Not a
 * dialog: nothing is dimmed and the outline does not move. Enter keeps it,
 * Esc or clicking outside closes it, what was typed waiting for next time;
 * either way the caret goes back where it was in the outline. Tags, links
 * and `/time` work as in a bullet, being text.
 *
 * In the application centre on a computer; on a phone, a sheet over the keyboard.
 * Opened by Ctrl+Shift+Space, the tray in the header, or the menu.
 */
export function QuickCapture(props: { o: Outliner }) {
  const o = props.o;
  return (
    <Show when={o.captureOpen()}>
      <Portal><Line o={o} /></Portal>
    </Show>
  );
}

function Line(props: { o: Outliner }) {
  const o = props.o;
  let input!: HTMLInputElement;

  onMount(() => {
    input.value = o.captureDraft;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });

  const close = () => {
    o.captureDraft = input.value;
    o.closeCapture();
  };

  const save = () => {
    const raw = input.value;
    if (!raw.trim()) return close();
    const text = applyAutoReplaces(raw, o.autoReplaces()).text;
    o.captureDraft = '';
    input.value = '';
    o.capture(text);
    o.closeCapture();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // The line's own keys: none of them reaches the outline's.
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      save();
    }
  };

  /** `/time` becomes the current time; separators trigger synced auto-replace rules. */
  const onInput = (e: InputEvent) => {
    const value = input.value;
    const caret = input.selectionStart ?? value.length;
    if (timeCommandBefore(value, caret)) {
      const start = caret - TIME_COMMAND.length;
      const text = timeOfDay();
      input.value = value.slice(0, start) + text + value.slice(caret);
      input.setSelectionRange(start + text.length, start + text.length);
      return;
    }
    if (e.isComposing) return;
    const m = autoReplaceBeforeCaret(value, caret, o.autoReplaces());
    if (!m) return;
    input.value = value.slice(0, m.start) + m.replacement + value.slice(m.end);
    const nextCaret = m.start + m.replacement.length + (caret - m.end);
    input.setSelectionRange(nextCaret, nextCaret);
  };

  const onPaste = (e: ClipboardEvent) => {
    const pasted = e.clipboardData?.getData('text/plain');
    if (pasted == null) return;
    const replaced = applyAutoReplaces(pasted, o.autoReplaces());
    if (!replaced.changed) return;
    e.preventDefault();
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.value = input.value.slice(0, start) + replaced.text + input.value.slice(end);
    const nextCaret = start + replaced.text.length;
    input.setSelectionRange(nextCaret, nextCaret);
  };

  return (
    <div
      class="capture-backdrop"
      onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); e.stopPropagation(); close(); } }}
    >
      <div class="capture" role="dialog" aria-label="Запись в Inbox" onFocusOut={(e) => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) close(); }}>
        <svg class="capture-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M22 12h-6l-2 3h-4l-2-3H2" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </svg>
        <input data-action="QuickCapture.1"
          ref={input}
          class="capture-input"
          type="text"
          enterkeyhint="send"
          autocomplete="off"
          placeholder="Мысль → Inbox"
          aria-label="Запись в Inbox"
          onKeyDown={onKeyDown}
          onInput={onInput}
          onPaste={onPaste}
        />
        <Show when={touchCapable()} fallback={<span class="capture-hint" aria-hidden="true">Enter — записать · Esc</span>}>
          <button class="capture-save" type="button" aria-label="Записать в Inbox" title="Записать в Inbox" onPointerDown={(e) => e.preventDefault()} onClick={save}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9L2 9l20-7ZM22 2 11 13" /></svg>
          </button>
        </Show>
      </div>
    </div>
  );
}
