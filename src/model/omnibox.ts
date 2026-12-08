import { findPeriod, isoWeek, periodAt } from './calendar';
import type { Doc } from './doc';
import { plainText } from './format';
import { findMatches, isEmptyQuery, normalize, parseQuery, type TextIndex } from './search';
import { parseTags, searchable, type TagIndex } from './tags';
import type { NodeId } from './types';

export interface OmniboxHit {
  id: NodeId;
  title: string;
  /** Ancestor titles from `scope` (for in-scope hits) or document root (for outside hits). */
  path: string[];
  hasChildren: boolean;
  inScope: boolean;
  score: number;
  /** Calendar proximity to today: 4 = today, 3 = current week, 2 = current month, 1 = current year, 0 = rest. */
  proximity?: number;
  /** Distance in days from today when inside a calendar period (smaller is closer). */
  dayDistance?: number;
}

export interface OmniboxResult {
  inScope: OmniboxHit[];
  outside: OmniboxHit[];
  scopeTotal: number;
}

/** Ancestor titles between `stop` (exclusive) and `id` (exclusive). */
export function pathBetween(doc: Doc, id: NodeId, stop: NodeId): string[] {
  const out: string[] = [];
  for (let p = doc.get(id).parent; p !== null && p !== stop && p !== doc.root; p = doc.get(p).parent) {
    const label = plainText(doc.content(p).text, true).trim();
    if (label) out.unshift(label);
  }
  return out;
}

/** Relevance score: exact title > prefix > word start > title substring > tag match > note-only. */
function scoreNode(doc: Doc, id: NodeId, rawNorm: string, terms: string[], tags: string[]): number {
  const content = doc.content(id);
  const title = plainText(content.text, true).trim();
  const titleNorm = normalize(title);
  let score = 0;

  if (rawNorm) {
    if (titleNorm === rawNorm) score += 1000;
    else if (titleNorm.startsWith(rawNorm)) score += 500;
    else if (titleNorm.includes(rawNorm)) {
      const idx = titleNorm.indexOf(rawNorm);
      const wordStart = idx === 0 || /[\s([«"'-]/.test(titleNorm[idx - 1]);
      score += wordStart ? 320 : 180;
    }
  }

  for (const term of terms) {
    const idx = titleNorm.indexOf(term);
    if (idx === 0) score += 160;
    else if (idx > 0) {
      const wordStart = /[\s([«"'-]/.test(titleNorm[idx - 1]);
      score += wordStart ? 110 : 60;
    }
  }

  if (tags.length) {
    const titleTags = parseTags(content.text);
    for (const tag of tags) {
      if (titleTags.includes(tag)) score += 220;
      else if (titleTags.some((t) => t.startsWith(tag))) score += 140;
    }
  }

  score += Math.max(0, 60 - Math.min(60, title.length));
  return score;
}

interface CalendarAnchors {
  todayId: NodeId | null;
  weekId: NodeId | null;
  monthId: NodeId | null;
  yearId: NodeId | null;
  todayDay: number;
  hasAny: boolean;
}

const utcDay = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);

function calendarAnchors(doc: Doc, tags: TagIndex, now: Date): CalendarAnchors {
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

function calendarProximity(doc: Doc, id: NodeId, anchors: CalendarAnchors): { proximity: number; dayDistance: number } {
  if (!anchors.hasAny) return { proximity: 0, dayDistance: Infinity };
  let dayDistance = Infinity;
  for (let cur: NodeId | null = id; cur !== null && cur !== doc.root; cur = doc.get(cur).parent) {
    if (cur === anchors.todayId) return { proximity: 4, dayDistance: 0 };
    if (dayDistance === Infinity) {
      const p = periodAt(doc, cur);
      if (p?.kind === 'day') {
        dayDistance = Math.abs(utcDay(p.y, p.m, p.d) - anchors.todayDay);
        if (dayDistance === 0) return { proximity: 4, dayDistance: 0 };
      }
    }
    if (cur === anchors.weekId) return { proximity: 3, dayDistance: dayDistance === Infinity ? 0.5 : dayDistance };
    if (cur === anchors.monthId) return { proximity: 2, dayDistance: dayDistance === Infinity ? 15 : dayDistance };
    if (cur === anchors.yearId) return { proximity: 1, dayDistance };
  }
  return { proximity: 0, dayDistance: Infinity };
}

function compareHits(a: OmniboxHit, b: OmniboxHit): number {
  const pa = a.proximity ?? 0;
  const pb = b.proximity ?? 0;
  if (pb !== pa) return pb - pa;
  const da = a.dayDistance ?? Infinity;
  const db = b.dayDistance ?? Infinity;
  if (da !== db) return da - db;
  return b.score - a.score || Number(b.hasChildren) - Number(a.hasChildren) || a.path.length - b.path.length || a.title.localeCompare(b.title);
}

/**
 * Searches all nodes for the minimal omnibox. When `scope` is set, splits
 * ranked hits into those inside `scope` and those in the rest of the document
 * so the user can filter inside the scope or jump to any node anywhere.
 * Prioritizes nodes closest to today in the calendar tree (today → current week → month → year → rest).
 */
export function searchOmnibox(
  doc: Doc,
  tags: TagIndex,
  text: TextIndex,
  rawQuery: string,
  scope: NodeId | null,
  limit = 10,
  now = new Date(),
): OmniboxResult {
  const trimmed = rawQuery.trim();
  const query = parseQuery(trimmed);
  if (isEmptyQuery(query)) return { inScope: [], outside: [], scopeTotal: 0 };

  const matches = findMatches(query, tags, text, doc);
  const rawNorm = normalize(trimmed);
  const stop = scope ?? doc.root;
  const anchors = calendarAnchors(doc, tags, now);
  const inScopeAll: OmniboxHit[] = [];
  const outsideAll: OmniboxHit[] = [];

  for (const id of matches) {
    if (!doc.has(id) || id === doc.root || !searchable(doc, id)) continue;
    if (scope !== null && id === scope) continue;
    const inScope = scope === null || doc.within(id, scope);
    const title = plainText(doc.content(id).text, true).trim() || 'Без названия';
    const { proximity, dayDistance } = calendarProximity(doc, id, anchors);
    const hit: OmniboxHit = {
      id,
      title,
      path: pathBetween(doc, id, inScope ? stop : doc.root),
      hasChildren: (doc.host(id)?.children.length ?? 0) > 0,
      inScope,
      score: scoreNode(doc, id, rawNorm, query.terms, query.tags),
      proximity,
      dayDistance,
    };
    if (inScope) inScopeAll.push(hit);
    else outsideAll.push(hit);
  }

  inScopeAll.sort(compareHits);
  outsideAll.sort(compareHits);
  return {
    inScope: inScopeAll.slice(0, limit),
    outside: scope === null ? [] : outsideAll.slice(0, Math.min(6, limit)),
    scopeTotal: inScopeAll.length,
  };
}

/** Top-level branches (or recent nodes) shown when the omnibox input is empty. */
export function defaultOmniboxNodes(doc: Doc, scope: NodeId | null, limit = 8): OmniboxHit[] {
  const parent = scope ?? doc.root;
  if (!doc.has(parent)) return [];
  const out: OmniboxHit[] = [];
  for (const id of doc.get(parent).children) {
    if (!searchable(doc, id)) continue;
    const title = plainText(doc.content(id).text, true).trim();
    if (!title) continue;
    out.push({
      id,
      title,
      path: [],
      hasChildren: (doc.host(id)?.children.length ?? 0) > 0,
      inScope: true,
      score: 0,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** How many favorite rows fit comfortably in the empty omnibox for the current viewport height (5..10). */
export function favoriteOmniboxLimit(viewportHeight: number): number {
  return Math.max(5, Math.min(10, Math.floor((viewportHeight - 260) / 52)));
}

/** First `limit` favorite nodes shown when the omnibox input is empty, with ancestor paths from nearest parent to root. */
export function favoriteOmniboxNodes(doc: Doc, favoriteIds: readonly NodeId[], limit: number): OmniboxHit[] {
  const out: OmniboxHit[] = [];
  for (const id of favoriteIds) {
    if (out.length >= limit) break;
    if (!doc.has(id) || id === doc.root || !doc.inOutline(id)) continue;
    const title = plainText(doc.content(id).text, true).trim() || 'Без названия';
    out.push({
      id,
      title,
      path: [...pathBetween(doc, id, doc.root)].reverse(),
      hasChildren: (doc.host(id)?.children.length ?? 0) > 0,
      inScope: true,
      score: 0,
    });
  }
  return out;
}
