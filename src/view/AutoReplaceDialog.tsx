import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { validateAutoReplacePattern, type AutoReplaceRule } from '../model/autoreplace';
import { newId } from '../model/doc';
import type { Outliner } from './outliner';

export function AutoReplaceDialog(props: {
  o: Outliner;
  open: boolean;
  onClose: () => void;
}) {
  const [rules, setRules] = createSignal<AutoReplaceRule[]>([]);

  createEffect(() => {
    if (!props.open) return;
    setRules(props.o.autoReplaces().map((r) => ({ ...r })));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  const errors = createMemo(() =>
    rules().map((r) => (!r.pattern.trim() && !r.replace.trim() ? null : validateAutoReplacePattern(r.pattern))),
  );
  const hasErrors = createMemo(() => errors().some((e) => e !== null));

  const update = (index: number, patch: Partial<AutoReplaceRule>) => {
    setRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const remove = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
  };

  const add = () => {
    setRules((prev) => [...prev, { id: newId(), pattern: '', replace: '' }]);
  };

  const save = (e: Event) => {
    e.preventDefault();
    if (hasErrors() || props.o.readOnly) return;
    const cleaned = rules().filter((r) => r.pattern.trim() || r.replace.trim());
    props.o.setAutoReplaces(cleaned);
    props.o.notify('Автозамены сохранены');
    props.onClose();
  };

  return (
    <Show when={props.open}>
      <div
        class="omnibox-backdrop"
        onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}
      >
        <form
          class="minimal-drive-dialog minimal-autoreplace-dialog"
          role="dialog"
          aria-modal="true"
          aria-label="Автозамены"
          onSubmit={save}
        >
          <div class="minimal-drive-title">Автозамены</div>
          <p class="minimal-drive-desc">
            Срабатывают при вводе пробела, знака препинания, Enter, выходе из строки и вставке текста. Список синхронизируется между устройствами.
          </p>

          <div class="minimal-autoreplace-list">
            <Show when={rules().length > 0} fallback={<p class="minimal-drive-desc">Правил пока нет.</p>}>
              <For each={rules()}>
                {(rule, i) => (
                  <div class="minimal-autoreplace-item">
                    <div class="minimal-autoreplace-fields">
                      <input
                        class="minimal-drive-input minimal-autoreplace-input"
                        type="text"
                        value={rule.pattern}
                        placeholder="OPERPOS-(\d{1,99})"
                        aria-label={`Регулярное выражение ${i() + 1}`}
                        spellcheck={false}
                        onInput={(e) => update(i(), { pattern: e.currentTarget.value })}
                      />
                      <span class="minimal-autoreplace-arrow" aria-hidden="true">→</span>
                      <input
                        class="minimal-drive-input minimal-autoreplace-input"
                        type="text"
                        value={rule.replace}
                        placeholder="[OPERPOS-$1](https://jira.corp.tander.ru/browse/OPERPOS-$1)"
                        aria-label={`Замена ${i() + 1}`}
                        spellcheck={false}
                        onInput={(e) => update(i(), { replace: e.currentTarget.value })}
                      />
                      <button
                        type="button"
                        class="minimal-autoreplace-remove"
                        aria-label="Удалить правило"
                        title="Удалить правило"
                        onClick={() => remove(i())}
                      >×</button>
                    </div>
                    <Show when={errors()[i()]}>
                      {(msg) => <div class="minimal-autoreplace-error" role="alert">{msg()}</div>}
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <div>
            <button
              type="button"
              class="minimal-drive-btn"
              data-action="minimal.autoreplace.add"
              onClick={add}
            >
              + Добавить правило
            </button>
          </div>

          <div class="minimal-autoreplace-help">
            <div><strong>Маска:</strong> стандартное регулярное выражение JavaScript (учитывается регистр).</div>
            <div><code>\d{`{1,99}`}</code> — от 1 до 99 цифр · <code>[A-Z]+</code> — заглавные буквы · <code>(...)</code> — группа захвата.</div>
            <div><strong>Замена:</strong> <code>$&amp;</code> — всё совпадение, <code>$1</code>, <code>$2</code> — текст из скобок по порядку.</div>
            <div><strong>Пример:</strong> <code>OPERPOS-(\d{`{1,99}`})</code> → <code>[OPERPOS-$1](https://jira.corp.tander.ru/browse/OPERPOS-$1)</code></div>
          </div>

          <div class="minimal-drive-actions">
            <button type="button" class="minimal-drive-btn" onClick={props.onClose}>Отмена</button>
            <button
              type="submit"
              class="minimal-drive-btn primary"
              data-action="minimal.autoreplace.save"
              disabled={hasErrors() || props.o.readOnly}
            >
              Сохранить
            </button>
          </div>
        </form>
      </div>
    </Show>
  );
}
