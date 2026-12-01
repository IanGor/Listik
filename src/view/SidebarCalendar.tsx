import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { isoWeek } from '../model/calendar';
import type { Outliner } from './outliner';

const dateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const dayDateKey = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const MINIMAL_CAL_OPEN_KEY = 'listik-minimal-cal-open';
const WEEKDAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const;

const readCalOpen = (): boolean => {
  try {
    return localStorage.getItem(MINIMAL_CAL_OPEN_KEY) !== '0';
  } catch {
    return true;
  }
};

const writeCalOpen = (open: boolean): void => {
  try {
    localStorage.setItem(MINIMAL_CAL_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted environments.
  }
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Small, local-date calendar; browsing never changes the document. */
export function SidebarCalendar(props: { o: Outliner; open: boolean; onNavigate: () => void }) {
  const [today, setToday] = createSignal(new Date());
  const [month, setMonth] = createSignal(new Date(today().getFullYear(), today().getMonth(), 1));
  const tick = setInterval(() => setToday(new Date()), 60_000);
  onCleanup(() => clearInterval(tick));
  const weeks = createMemo(() => {
    const first = month();
    const offset = (first.getDay() + 6) % 7;
    const count = Math.ceil((offset + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
    return Array.from({ length: count }, (_, row) => Array.from({ length: 7 }, (_, col) =>
      new Date(first.getFullYear(), first.getMonth(), 1 - offset + row * 7 + col, 12)));
  });
  const move = (step: number) => setMonth((date) => new Date(date.getFullYear(), date.getMonth() + step, 1));
  const label = () => month().toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  return <section class="sidebar-calendar" hidden={!props.open} aria-label="Календарь">
    <div class="sidebar-calendar-head">
      <button type="button" aria-label="Предыдущий месяц" onClick={() => move(-1)}>‹</button>
      <button type="button" class="sidebar-calendar-month" title="Вернуться к текущему месяцу" aria-label={`${label()}: вернуться к текущему месяцу`}
        onClick={() => { const now = new Date(); setToday(now); setMonth(new Date(now.getFullYear(), now.getMonth(), 1)); }}>{label()}</button>
      <button type="button" aria-label="Следующий месяц" onClick={() => move(1)}>›</button>
    </div>
    <table>
      <thead><tr><th scope="col" aria-label="Неделя">W</th><For each={['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']}>{(day) => <th scope="col">{day}</th>}</For></tr></thead>
      <tbody><For each={weeks()}>{(week) => {
        const w = isoWeek(week[0].getFullYear(), week[0].getMonth() + 1, week[0].getDate());
        return <tr>
          <th scope="row"><button type="button" class="sidebar-calendar-week" aria-label={`Неделя ${w}, ${label()}`}
            onClick={() => { props.o.goToCalendarWeek(month().getFullYear(), month().getMonth() + 1, w); props.onNavigate(); }}>{w}</button></th>
          <For each={week}>{(date) => <td><button type="button" data-date={dateKey(date)}
            classList={{ 'other-month': date.getMonth() !== month().getMonth(), 'is-today': dateKey(date) === dateKey(today()) }}
            aria-current={dateKey(date) === dateKey(today()) ? 'date' : undefined}
            aria-label={date.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' })}
            onClick={() => { props.o.goToDate({ y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() }); props.onNavigate(); }}>{date.getDate()}</button></td>}</For>
        </tr>;
      }}</For></tbody>
    </table>
  </section>;
}

/** Improved Russian Swiss-Editorial calendar for the minimal navigation sidebar. */
export function MinimalCalendar(props: { o: Outliner; open: boolean; onNavigate: () => void }) {
  const o = props.o;
  const [today, setToday] = createSignal(new Date());
  const [month, setMonth] = createSignal(new Date(today().getFullYear(), today().getMonth(), 1));
  const [expanded, setExpanded] = createSignal(readCalOpen());
  const [docVersion, setDocVersion] = createSignal(0);

  const tick = setInterval(() => setToday(new Date()), 60_000);
  onCleanup(() => clearInterval(tick));
  onCleanup(o.doc.subscribe({
    commit: () => setDocVersion((v) => v + 1),
    rollback: () => setDocVersion((v) => v + 1),
  }));

  const activePeriod = createMemo(() => o.zoomPeriod());

  // Follow the opened day or week when navigating via crumbs, links or the tree.
  createEffect(on(activePeriod, (p) => {
    if (!p || (p.kind !== 'day' && p.kind !== 'week')) return;
    setMonth((cur) => (cur.getFullYear() === p.y && cur.getMonth() === p.m - 1 ? cur : new Date(p.y, p.m - 1, 1)));
  }));

  const weeks = createMemo(() => {
    const first = month();
    const offset = (first.getDay() + 6) % 7;
    const count = Math.ceil((offset + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
    return Array.from({ length: count }, (_, row) => Array.from({ length: 7 }, (_, col) =>
      new Date(first.getFullYear(), first.getMonth(), 1 - offset + row * 7 + col, 12)));
  });

  const entries = createMemo(() => {
    docVersion();
    o.rowsVersion();
    const set = new Set<string>();
    if (!props.open || !expanded() || !o.structure()) return set;
    for (const week of weeks()) {
      for (const date of week) {
        const y = date.getFullYear();
        const m = date.getMonth() + 1;
        const d = date.getDate();
        if (o.dayHasEntries({ y, m, d })) set.add(dayDateKey(y, m, d));
      }
    }
    return set;
  });

  const move = (step: number) => setMonth((date) => new Date(date.getFullYear(), date.getMonth() + step, 1));
  const toggleExpanded = () => {
    const next = !expanded();
    setExpanded(next);
    writeCalOpen(next);
  };

  const monthLabel = () => {
    const m = month();
    const name = capital(m.toLocaleDateString('ru', { month: 'long' }));
    return `${name} ${m.getFullYear()}`;
  };

  const openToday = () => {
    const now = new Date();
    setToday(now);
    setMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    if (!o.ensureCalendarStructure(now.getFullYear())) return;
    o.goToday();
    props.onNavigate();
  };

  const openDay = (date: Date) => {
    const y = date.getFullYear();
    const m = date.getMonth() + 1;
    const d = date.getDate();
    if (!o.ensureCalendarStructure(y)) return;
    o.goToDate({ y, m, d });
    props.onNavigate();
  };

  const openWeek = (w: number) => {
    const y = month().getFullYear();
    const m = month().getMonth() + 1;
    if (!o.ensureCalendarStructure(y)) return;
    o.goToCalendarWeek(y, m, w);
    props.onNavigate();
  };

  const activeDayKey = () => {
    const p = activePeriod();
    return p?.kind === 'day' ? dayDateKey(p.y, p.m, p.d) : null;
  };

  const isActiveWeek = (w: number) => {
    const p = activePeriod();
    return p?.kind === 'week' && p.y === month().getFullYear() && p.m === month().getMonth() + 1 && p.w === w;
  };

  return (
    <section class="minimal-cal" hidden={!props.open} aria-label="Календарь">
      <div class="minimal-cal-head">
        <button
          type="button"
          class="minimal-cal-toggle"
          aria-expanded={expanded()}
          aria-label={expanded() ? 'Свернуть календарь' : 'Развернуть календарь'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleExpanded}
        >
          <svg class="minimal-cal-chev" classList={{ open: expanded() }} width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4.2 2.5 7.8 6l-3.6 3.5" />
          </svg>
          <span class="minimal-cal-title">{monthLabel()}</span>
        </button>
        <div class="minimal-cal-actions">
          <button
            type="button"
            class="minimal-cal-today"
            title="Перейти к сегодняшнему дню"
            onMouseDown={(e) => e.preventDefault()}
            onClick={openToday}
          >
            Сегодня
          </button>
          <Show when={expanded()}>
            <button
              type="button"
              class="minimal-cal-step"
              aria-label="Предыдущий месяц"
              title="Предыдущий месяц"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => move(-1)}
            >
              ‹
            </button>
            <button
              type="button"
              class="minimal-cal-step"
              aria-label="Следующий месяц"
              title="Следующий месяц"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => move(1)}
            >
              ›
            </button>
          </Show>
        </div>
      </div>
      <Show when={expanded()}>
        <table class="minimal-cal-grid">
          <thead>
            <tr>
              <th scope="col" aria-label="Неделя">Н</th>
              <For each={WEEKDAYS_RU}>{(day) => <th scope="col">{day}</th>}</For>
            </tr>
          </thead>
          <tbody>
            <For each={weeks()}>
              {(week) => {
                const w = isoWeek(week[0].getFullYear(), week[0].getMonth() + 1, week[0].getDate());
                return (
                  <tr>
                    <th scope="row">
                      <button
                        type="button"
                        class="minimal-cal-week"
                        classList={{ 'is-active': isActiveWeek(w) }}
                        aria-current={isActiveWeek(w) ? 'page' : undefined}
                        aria-label={`Неделя ${w}, ${monthLabel()}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => openWeek(w)}
                      >
                        {w}
                      </button>
                    </th>
                    <For each={week}>
                      {(date) => {
                        const key = dateKey(date);
                        const isToday = () => key === dateKey(today());
                        const isActive = () => key === activeDayKey();
                        const hasEntries = () => entries().has(key);
                        return (
                          <td>
                            <button
                              type="button"
                              class="minimal-cal-day"
                              data-date={key}
                              classList={{
                                'other-month': date.getMonth() !== month().getMonth(),
                                'is-today': isToday(),
                                'is-active': isActive(),
                                'has-entries': hasEntries(),
                              }}
                              aria-current={isActive() ? 'page' : isToday() ? 'date' : undefined}
                              aria-label={date.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' })}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => openDay(date)}
                            >
                              {date.getDate()}
                            </button>
                          </td>
                        );
                      }}
                    </For>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </Show>
    </section>
  );
}
