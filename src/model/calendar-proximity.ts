import { findPeriod, isoWeek, periodAt } from './calendar';
import type { Doc } from './doc';
import type { TagIndex } from './tags';
import type { NodeId } from './types';

export interface CalendarAnchors {
  todayId: NodeId | null;
  weekId: NodeId | null;
  monthId: NodeId | null;
  yearId: NodeId | null;
  todayDay: number;
  hasAny: boolean;
}

const utcDay = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);

export function calendarAnchors(doc: Doc, tags: TagIndex, now: Date): CalendarAnchors {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const w = isoWeek(y, m, d);
  const todayId = findPeriod(doc, tags, { kind: 'day', y, m, d });
  const weekId = findPeriod(doc, tags, { kind: 'week', y, m, w });
  const monthId = findPeriod(doc, tags, { kind: 'month', y, m });
  const yearId = findPeriod(doc, tags, { kind: 'year', y });
  return {
    todayId,
    weekId,
    monthId,
    yearId,
    todayDay: utcDay(y, m, d),
    hasAny: !!(todayId || weekId || monthId || yearId),
  };
}

/**
 * Calendar proximity to today:
 * 5 = descendant of today, 4 = today itself, 3 = current week, 2 = current month, 1 = current year, 0 = rest.
 */
export function calendarProximity(doc: Doc, id: NodeId, anchors: CalendarAnchors): { proximity: number; dayDistance: number } {
  if (!anchors.hasAny) return { proximity: 0, dayDistance: Infinity };
  let dayDistance = Infinity;
  for (let cur: NodeId | null = id; cur !== null && cur !== doc.root; cur = doc.get(cur).parent) {
    if (cur === anchors.todayId) return { proximity: cur === id ? 4 : 5, dayDistance: 0 };
    if (dayDistance === Infinity) {
      const p = periodAt(doc, cur);
      if (p?.kind === 'day') {
        dayDistance = Math.abs(utcDay(p.y, p.m, p.d) - anchors.todayDay);
        if (dayDistance === 0) return { proximity: cur === id ? 4 : 5, dayDistance: 0 };
      }
    }
    if (cur === anchors.weekId) return { proximity: 3, dayDistance: dayDistance === Infinity ? 0.5 : dayDistance };
    if (cur === anchors.monthId) return { proximity: 2, dayDistance: dayDistance === Infinity ? 15 : dayDistance };
    if (cur === anchors.yearId) return { proximity: 1, dayDistance };
  }
  return { proximity: 0, dayDistance: Infinity };
}
