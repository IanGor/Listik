import {
  addCalendarWeek, addYear, createStructure, fillDay, findInbox, isoWeek, periodAt, periodName, periodText,
  type DayDate, type Period,
} from '../../src/model/calendar';
import { calendarAnchors, calendarProximity } from '../../src/model/calendar-proximity';
import { clock } from '../../src/model/clock';
import { deletionPlan, placeTrees, setDone, trashNode, type Ctx } from '../../src/model/commands';
import { TRASH, type Doc } from '../../src/model/doc';
import { plainText } from '../../src/model/format';
import { compareOrder } from '../../src/model/links';
import { parseIndented, type Tree } from '../../src/model/outline-text';
import type { VisibleRows } from '../../src/model/rows';
import { isEmptyQuery, normalize, parseQuery, type Clause, type Kind } from '../../src/model/search';
import { content, parseTags, TagIndex, tagText } from '../../src/model/tags';
import { deletedEntries, restoreDeleted } from '../../src/model/trash';
import type { NodeId, OutlineNode } from '../../src/model/types';
import type { StoreMeta } from './sync-store';

export interface NodeSummary {
  id: NodeId;
  text: string;
  note: string;
  path: string[];
  todo: boolean;
  done: boolean;
  favorite: boolean;
  isMirror: boolean;
  childCount: number;
  updated: number;
  fuzzy?: true;
}

export interface TreeNode {
  id: NodeId;
  text: string;
  note: string;
  todo: boolean;
  done: boolean;
  favorite: boolean;
  isMirror: boolean;
  childCount: number;
  hiddenChildren?: number;
  children: TreeNode[];
}

export interface BranchResult {
  id: NodeId;
  text: string;
  path: string[];
  totalChildren: number;
  truncated: boolean;
  markdown?: string;
  tree?: TreeNode;
}

const headlessCtx = (doc: Doc): Ctx => ({
  doc,
  rows: { expectMany() {} } as unknown as VisibleRows,
});

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDate(dateStr?: string): DayDate {
  if (!dateStr) {
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
  }
  const m = DATE_RE.exec(dateStr.trim());
  if (!m) {
    throw new Error(`Invalid date "${dateStr}". Expected YYYY-MM-DD (for example, 2026-12-25).`);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() + 1 !== mo || probe.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date "${dateStr}".`);
  }
  return { y, m: mo, d };
}

export function formatIsoDate(d: DayDate): string {
  return `${String(d.y).padStart(4, '0')}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

export function nodePath(doc: Doc, id: NodeId): string[] {
  const out: string[] = [];
  let p = doc.nodes.get(id)?.parent ?? null;
  while (p !== null && p !== doc.root && p !== TRASH) {
    const label = plainText(doc.content(p).text).trim();
    if (label) out.push(label);
    p = doc.nodes.get(p)?.parent ?? null;
  }
  return out.reverse();
}

function summarize(doc: Doc, id: NodeId): NodeSummary {
  const n = doc.get(id);
  const c = doc.content(id);
  const host = doc.host(id);
  return {
    id,
    text: c.text,
    note: c.note,
    path: nodePath(doc, id),
    todo: c.todo,
    done: c.done,
    favorite: !!c.favorite,
    isMirror: n.mirrorOf !== null,
    childCount: host ? host.children.length : 0,
    updated: c.updated,
  };
}

function isKindMatch(c: OutlineNode, kind: Kind): boolean {
  return kind === 'task' ? c.todo : kind === 'done' ? c.done : c.todo && !c.done;
}

function damerauLevenshtein1(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const WORD_RE = /[\p{L}\p{N}_-]+/gu;

function matchClauseMode(c: OutlineNode, clause: Clause): 'exact' | 'fuzzy' | null {
  const plainTitle = plainText(c.text, true).trim();
  const titleNorm = normalize(plainTitle);
  const fullText = c.note ? `${plainTitle}\n${c.note}` : plainTitle;
  const fullNorm = normalize(fullText);
  const tags = parseTags(content(c));
  const tagSet = new Set(tags);

  for (const t of clause.tags) if (!tagSet.has(t)) return null;
  for (const t of clause.notTags) if (tagSet.has(t)) return null;
  for (const term of clause.notTerms) if (fullNorm.includes(term)) return null;
  for (const k of clause.is) if (!isKindMatch(c, k)) return null;
  for (const k of clause.notIs) if (isKindMatch(c, k)) return null;

  if (clause.terms.every((term) => fullNorm.includes(term))) return 'exact';

  if (clause.terms.length > 0 && clause.terms.every((term) => term.length >= 2)) {
    const words = titleNorm.match(WORD_RE) ?? [];
    if (!words.length) return null;
    const allFuzzyMatch = clause.terms.every((term) =>
      words.some((word) => word === term || word.includes(term) || (term.length >= 3 && damerauLevenshtein1(word, term))),
    );
    if (allFuzzyMatch) return 'fuzzy';
  }

  return null;
}

function scoreMatch(
  doc: Doc,
  id: NodeId,
  rawNorm: string,
  terms: string[],
  tags: string[],
  mode: 'exact' | 'fuzzy',
): number {
  const c = doc.content(id);
  const title = plainText(c.text, true).trim();
  const titleNorm = normalize(title);
  let score = mode === 'fuzzy' ? 200 : 0;

  if (mode === 'exact') {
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
  }

  if (tags.length) {
    const titleTags = parseTags(c.text);
    for (const tag of tags) {
      if (titleTags.includes(tag)) score += 220;
      else if (titleTags.some((t) => t.startsWith(tag))) score += 140;
    }
  }

  score += Math.max(0, 60 - Math.min(60, title.length));
  if (c.favorite) score += 400;
  return score;
}

/** Walks all outline nodes (including #secret, excluding TRASH) in pre-order. */
function walkOutlineAll(doc: Doc, startId: NodeId, fn: (id: NodeId) => void): void {
  const stack: NodeId[] = [startId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id !== doc.root) fn(id);
    const host = id === doc.root ? doc.get(doc.root) : doc.get(id);
    for (let i = host.children.length - 1; i >= 0; i--) {
      stack.push(host.children[i]);
    }
  }
}

function findDayNode(doc: Doc, date: DayDate): NodeId | null {
  let found: NodeId | null = null;
  walkOutlineAll(doc, doc.root, (id) => {
    if (found !== null) return;
    const p = periodAt(doc, id);
    if (p && p.kind === 'day' && p.y === date.y && p.m === date.m && p.d === date.d) {
      found = id;
    }
  });
  return found;
}

function ensureDayNode(doc: Doc, date: DayDate): NodeId {
  let day = findDayNode(doc, date);
  if (day !== null) {
    fillDay(headlessCtx(doc), day);
    return day;
  }
  const ctx = headlessCtx(doc);
  const tags = new TagIndex(doc);
  createStructure(ctx, date.y);
  addYear(ctx, tags, date.y);
  const weekPeriod: Extract<Period, { kind: 'week' }> = {
    kind: 'week',
    y: date.y,
    m: date.m,
    w: isoWeek(date.y, date.m, date.d),
  };
  addCalendarWeek(ctx, tags, weekPeriod);
  day = findDayNode(doc, date);
  if (day === null) {
    throw new Error(`Could not locate or create calendar day for ${formatIsoDate(date)}.`);
  }
  fillDay(ctx, day);
  return day;
}

function ensureInboxNode(doc: Doc): NodeId {
  const existing = findInbox(doc);
  if (existing !== null) return existing;
  const ctx = headlessCtx(doc);
  const focused = placeTrees(ctx, doc.root, 0, [{ text: '📥 Inbox', children: [] }]);
  if (!focused) throw new Error('Failed to create Inbox root node.');
  return focused.id;
}

function assertInOutline(doc: Doc, id: NodeId, allowRoot = false): void {
  if (allowRoot && id === doc.root) return;
  if (!doc.nodes.has(id)) {
    throw new Error(`Node "${id}" was not found.`);
  }
  if (id === TRASH) {
    throw new Error(`Node "${id}" is the trash root and cannot be used here.`);
  }
  if (id === doc.root) {
    throw new Error('The document root cannot be edited, moved, or deleted directly.');
  }
  if (!doc.inOutline(id)) {
    throw new Error(`Node "${id}" is in the trash. Use restore first if you need to edit or move it.`);
  }
}

function renderNodeLine(doc: Doc, id: NodeId, indent: string, hiddenChildren: number): string[] {
  const n = doc.get(id);
  const c = doc.content(id);
  const checkbox = c.todo ? (c.done ? '[x] ' : '[ ] ') : '';
  const star = c.favorite ? '★ ' : '';
  const mirror = n.mirrorOf ? ' ◇' : '';
  const suffix = hiddenChildren > 0 ? ` (+${hiddenChildren} children)` : '';
  const lines = [`${indent}- ${checkbox}${star}${c.text}${mirror}  [${id}]${suffix}`];
  if (c.note) {
    for (const noteLine of c.note.split('\n')) {
      lines.push(`${indent}  > ${noteLine}`);
    }
  }
  return lines;
}

export function getStatus(doc: Doc, meta: StoreMeta) {
  let totalNodes = 0;
  const favoriteIds: NodeId[] = [];
  walkOutlineAll(doc, doc.root, (id) => {
    totalNodes++;
    const n = doc.get(id);
    if (n.favorite && !n.mirrorOf) favoriteIds.push(id);
  });
  favoriteIds.sort((a, b) => compareOrder(doc, a, b));
  const favorites = favoriteIds.map((id) => {
    const c = doc.content(id);
    const host = doc.host(id);
    return {
      id,
      text: c.text,
      path: nodePath(doc, id),
      childCount: host ? host.children.length : 0,
    };
  });
  const roots = doc.get(doc.root).children.map((id) => {
    const c = doc.content(id);
    const host = doc.host(id);
    return {
      id,
      text: c.text,
      childCount: host ? host.children.length : 0,
      todo: c.todo,
      done: c.done,
      favorite: !!c.favorite,
    };
  });
  const inboxId = findInbox(doc);
  const today = parseIsoDate();
  const todayId = findDayNode(doc, today);
  return {
    server: meta.server,
    docId: meta.docId,
    head: meta.head,
    totalNodes,
    favoritesCount: favorites.length,
    favorites,
    trashCount: deletedEntries(doc).length,
    inboxId,
    todayId,
    todayDate: formatIsoDate(today),
    roots,
  };
}

export interface ReadBranchOptions {
  nodeId?: NodeId;
  depth?: number;
  includeDone?: boolean;
  format?: 'markdown' | 'json';
  maxNodes?: number;
}

export function readBranch(doc: Doc, options: ReadBranchOptions = {}): BranchResult {
  const rootId = options.nodeId ?? doc.root;
  assertInOutline(doc, rootId, true);
  const depth = Math.max(0, options.depth ?? 2);
  const includeDone = options.includeDone ?? true;
  const format = options.format ?? 'markdown';
  const maxNodes = Math.max(1, Math.min(2000, options.maxNodes ?? 500));

  const isRoot = rootId === doc.root;
  const rootHost = isRoot ? doc.get(doc.root) : (doc.host(rootId) ?? doc.get(rootId));
  const rootContent = isRoot ? null : doc.content(rootId);
  const path = isRoot ? [] : nodePath(doc, rootId);
  const title = isRoot ? 'Document Root' : (rootContent?.text ?? '');

  let emitted = 0;
  let truncated = false;

  const visibleKids = (host: OutlineNode): NodeId[] =>
    includeDone ? host.children : host.children.filter((cid) => !doc.content(cid).done);

  if (format === 'json') {
    const buildTree = (id: NodeId, remaining: number): TreeNode | null => {
      if (emitted >= maxNodes) {
        truncated = true;
        return null;
      }
      emitted++;
      const n = doc.get(id);
      const c = doc.content(id);
      const host = doc.host(id);
      const kids = host ? visibleKids(host) : [];
      const children: TreeNode[] = [];
      let hiddenChildren = 0;
      if (remaining > 0) {
        for (const cid of kids) {
          const child = buildTree(cid, remaining - 1);
          if (child) children.push(child);
          else hiddenChildren++;
        }
      } else {
        hiddenChildren = kids.length;
      }
      return {
        id,
        text: c.text,
        note: c.note,
        todo: c.todo,
        done: c.done,
        favorite: !!c.favorite,
        isMirror: n.mirrorOf !== null,
        childCount: kids.length,
        ...(hiddenChildren > 0 ? { hiddenChildren } : {}),
        children,
      };
    };

    const topKids = visibleKids(rootHost);
    const children: TreeNode[] = [];
    let hidden = 0;
    if (depth > 0) {
      for (const cid of topKids) {
        const child = buildTree(cid, depth - 1);
        if (child) children.push(child);
        else hidden++;
      }
    } else {
      hidden = topKids.length;
    }

    const tree: TreeNode = {
      id: rootId,
      text: title,
      note: rootContent?.note ?? '',
      todo: rootContent?.todo ?? false,
      done: rootContent?.done ?? false,
      favorite: !!rootContent?.favorite,
      isMirror: isRoot ? false : doc.get(rootId).mirrorOf !== null,
      childCount: topKids.length,
      ...(hidden > 0 ? { hiddenChildren: hidden } : {}),
      children,
    };

    return { id: rootId, text: title, path, totalChildren: rootHost.children.length, truncated, tree };
  }

  const lines: string[] = [];
  const headingPath = path.length ? ` (${path.join(' / ')})` : '';
  lines.push(`# ${title}${headingPath}  [${rootId}]`);
  if (rootContent?.note) {
    for (const noteLine of rootContent.note.split('\n')) lines.push(`> ${noteLine}`);
  }

  const renderKids = (parentHost: OutlineNode, level: number, remaining: number) => {
    const kids = visibleKids(parentHost);
    for (let i = 0; i < kids.length; i++) {
      if (emitted >= maxNodes) {
        truncated = true;
        lines.push(`${'  '.repeat(level)}… (truncated, ${kids.length - i} more sibling(s) omitted; narrow nodeId or increase maxNodes)`);
        return;
      }
      emitted++;
      const cid = kids[i];
      const childHost = doc.host(cid);
      const grandKids = childHost ? visibleKids(childHost) : [];
      const expand = remaining > 0 && grandKids.length > 0;
      const hidden = expand ? 0 : grandKids.length;
      lines.push(...renderNodeLine(doc, cid, '  '.repeat(level), hidden));
      if (expand && childHost) {
        renderKids(childHost, level + 1, remaining - 1);
      }
    }
  };

  if (depth === 0) {
    const hidden = visibleKids(rootHost).length;
    if (hidden > 0) lines.push(`(+${hidden} children)`);
  } else {
    renderKids(rootHost, 0, depth - 1);
  }
  if (!rootHost.children.length) lines.push('(empty)');

  return {
    id: rootId,
    text: title,
    path,
    totalChildren: rootHost.children.length,
    truncated,
    markdown: lines.join('\n'),
  };
}

export interface SearchOptions {
  query: string;
  scopeId?: NodeId;
  todoOnly?: boolean;
  includeDone?: boolean;
  limit?: number;
  offset?: number;
}

export function searchNodes(doc: Doc, options: SearchOptions) {
  const scopeId = options.scopeId ?? doc.root;
  assertInOutline(doc, scopeId, true);
  const parsed = parseQuery(options.query);
  const todoOnly = options.todoOnly ?? false;
  const includeDone = options.includeDone ?? true;
  const limit = Math.max(1, Math.min(200, options.limit ?? 30));
  const offset = Math.max(0, options.offset ?? 0);

  if (isEmptyQuery(parsed) && !todoOnly) {
    return { total: 0, offset, limit, hasMore: false, matches: [] as NodeSummary[] };
  }

  const rawNorm = normalize(options.query.trim());
  const anchors = calendarAnchors(doc, new TagIndex(doc), new Date());

  interface RankedMatch {
    id: NodeId;
    mode: 'exact' | 'fuzzy';
    proximity: number;
    dayDistance: number;
    score: number;
    hasChildren: boolean;
    pathLen: number;
    updated: number;
  }

  const ranked: RankedMatch[] = [];
  walkOutlineAll(doc, scopeId, (id) => {
    const c = doc.content(id);
    if (todoOnly && !c.todo) return;
    if (!includeDone && c.done) return;
    let mode: 'exact' | 'fuzzy' = 'exact';
    if (!isEmptyQuery(parsed)) {
      let best: 'exact' | 'fuzzy' | null = null;
      for (const clause of parsed.clauses) {
        const m = matchClauseMode(c, clause);
        if (m === 'exact') {
          best = 'exact';
          break;
        }
        if (m === 'fuzzy') best = 'fuzzy';
      }
      if (!best) return;
      mode = best;
    }
    const { proximity, dayDistance } = calendarProximity(doc, id, anchors);
    const path = nodePath(doc, id);
    const hasChildren = (doc.host(id)?.children.length ?? 0) > 0;
    ranked.push({
      id,
      mode,
      proximity,
      dayDistance,
      score: scoreMatch(doc, id, rawNorm, parsed.terms, parsed.tags, mode),
      hasChildren,
      pathLen: path.length,
      updated: c.updated,
    });
  });

  ranked.sort((a, b) =>
    b.proximity - a.proximity ||
    a.dayDistance - b.dayDistance ||
    b.score - a.score ||
    Number(b.hasChildren) - Number(a.hasChildren) ||
    a.pathLen - b.pathLen ||
    b.updated - a.updated,
  );

  const total = ranked.length;
  const slice = ranked.slice(offset, offset + limit).map((r) => ({
    ...summarize(doc, r.id),
    ...(r.mode === 'fuzzy' ? { fuzzy: true as const } : {}),
  }));
  return {
    total,
    offset,
    limit,
    hasMore: offset + slice.length < total,
    matches: slice,
  };
}

export function getInbox(doc: Doc, options: Omit<ReadBranchOptions, 'nodeId'> = {}) {
  const inboxId = findInbox(doc);
  if (inboxId === null) {
    return {
      exists: false as const,
      message: 'No Inbox node exists yet. Use add_nodes with target="inbox" to create it automatically.',
    };
  }
  return {
    exists: true as const,
    ...readBranch(doc, { ...options, nodeId: inboxId }),
  };
}

export function getDay(doc: Doc, options: Omit<ReadBranchOptions, 'nodeId'> & { date?: string } = {}) {
  const day = parseIsoDate(options.date);
  const iso = formatIsoDate(day);
  const dayId = findDayNode(doc, day);
  if (dayId === null) {
    const period: Period = { kind: 'day', y: day.y, m: day.m, d: day.d };
    return {
      exists: false as const,
      date: iso,
      periodName: periodName(period),
      expectedText: periodText(period),
      message: `No calendar node for ${iso} yet. Use add_nodes with target="${iso}" (or "today") to create it automatically.`,
    };
  }
  return {
    exists: true as const,
    date: iso,
    ...readBranch(doc, { ...options, nodeId: dayId, depth: options.depth ?? 3 }),
  };
}

export function listTags(doc: Doc, options: { prefix?: string; limit?: number } = {}) {
  const counts = new Map<string, number>();
  walkOutlineAll(doc, doc.root, (id) => {
    const n = doc.get(id);
    if (n.mirrorOf) return;
    for (const tag of parseTags(content(n))) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  });
  const prefix = options.prefix?.trim().toLowerCase();
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));

  let entries = [...counts.entries()].map(([key, count]) => ({
    tag: tagText(key),
    key,
    count,
  }));
  if (prefix) {
    const normalizedPrefix = prefix.startsWith('#') ? prefix.slice(1) : prefix;
    entries = entries.filter((e) => e.tag.startsWith(prefix) || e.key.startsWith(normalizedPrefix));
  }
  entries.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return {
    total: entries.length,
    tags: entries.slice(0, limit),
  };
}

export function listTrash(doc: Doc, options: { limit?: number } = {}) {
  const limit = Math.max(1, Math.min(200, options.limit ?? 50));
  const entries = deletedEntries(doc);
  return {
    total: entries.length,
    items: entries.slice(0, limit).map((e) => ({
      id: e.id,
      text: doc.content(e.id).text,
      deletedAt: new Date(e.at).toISOString(),
      fromParentId: e.from.parent,
      childCount: doc.get(e.id).children.length,
    })),
  };
}

export interface AddNodesOptions {
  parentId?: NodeId;
  target?: 'inbox' | 'today' | string;
  section?: string;
  text?: string;
  markdown?: string;
  todo?: boolean;
  done?: boolean;
  position?: 'start' | 'end';
  afterId?: NodeId;
  beforeId?: NodeId;
}

function findSectionChild(doc: Doc, parentId: NodeId, section: string): NodeId | null {
  const needle = normalize(section.trim());
  const kids = doc.get(parentId).children;
  for (const cid of kids) {
    const text = doc.content(cid).text;
    if (normalize(text) === needle) return cid;
  }
  for (const cid of kids) {
    const text = doc.content(cid).text;
    if (normalize(text).includes(needle)) return cid;
  }
  return null;
}

function resolveInsertionIndex(
  children: readonly NodeId[],
  options: { position?: 'start' | 'end'; afterId?: NodeId; beforeId?: NodeId },
  defaultPosition: 'start' | 'end',
): number {
  if (options.afterId !== undefined && options.beforeId !== undefined) {
    throw new Error('Specify only one of afterId or beforeId.');
  }
  if (options.afterId !== undefined) {
    const idx = children.indexOf(options.afterId);
    if (idx < 0) throw new Error(`Sibling node "${options.afterId}" was not found under the target parent.`);
    return idx + 1;
  }
  if (options.beforeId !== undefined) {
    const idx = children.indexOf(options.beforeId);
    if (idx < 0) throw new Error(`Sibling node "${options.beforeId}" was not found under the target parent.`);
    return idx;
  }
  return (options.position ?? defaultPosition) === 'start' ? 0 : children.length;
}

export function addNodes(doc: Doc, options: AddNodesOptions) {
  const hasText = options.text !== undefined && options.text.length > 0;
  const hasMarkdown = options.markdown !== undefined && options.markdown.length > 0;
  if (hasText === hasMarkdown) {
    throw new Error('Provide exactly one non-empty "text" or "markdown" field.');
  }
  if (options.parentId && options.target) {
    throw new Error('Provide either "parentId" or "target", not both.');
  }

  let parentId: NodeId;
  let defaultPosition: 'start' | 'end' = 'end';

  if (options.target) {
    const t = options.target.trim();
    if (t === 'inbox') {
      parentId = ensureInboxNode(doc);
      defaultPosition = 'start';
    } else if (t === 'today' || DATE_RE.test(t)) {
      const date = t === 'today' ? parseIsoDate() : parseIsoDate(t);
      parentId = ensureDayNode(doc, date);
      if (options.section?.trim()) {
        const sec = findSectionChild(doc, parentId, options.section);
        if (sec === null) {
          throw new Error(`Section "${options.section}" was not found under day ${formatIsoDate(date)}.`);
        }
        parentId = doc.host(sec)?.id ?? sec;
      }
    } else {
      throw new Error(`Invalid target "${options.target}". Use "inbox", "today", or "YYYY-MM-DD".`);
    }
  } else if (options.parentId) {
    assertInOutline(doc, options.parentId, true);
    const host = options.parentId === doc.root ? doc.get(doc.root) : doc.host(options.parentId);
    if (!host) throw new Error(`Mirror node "${options.parentId}" has no live original to receive children.`);
    parentId = host.id;
  } else {
    parentId = doc.root;
  }

  let trees: Tree[];
  if (hasMarkdown) {
    trees = parseIndented(options.markdown!);
    if (!trees.length) throw new Error('Markdown input did not contain any non-empty items.');
  } else {
    const done = options.done ?? false;
    const todo = done ? true : (options.todo ?? false);
    trees = [{ text: options.text!, todo, done, children: [] }];
  }

  const parent = doc.get(parentId);
  const index = resolveInsertionIndex(parent.children, options, defaultPosition);
  const before = new Set(parent.children);
  placeTrees(headlessCtx(doc), parentId, index, trees);

  const inserted = parent.children
    .filter((cid) => !before.has(cid))
    .map((cid) => {
      const c = doc.content(cid);
      return { id: cid, text: c.text, childCount: doc.get(cid).children.length };
    });

  return { parentId, inserted };
}

export interface UpdateNodeOptions {
  nodeId: NodeId;
  text?: string;
  note?: string;
  todo?: boolean;
  done?: boolean;
  favorite?: boolean;
  expectedText?: string;
}

export function updateNode(doc: Doc, options: UpdateNodeOptions): NodeSummary {
  assertInOutline(doc, options.nodeId);
  const target = doc.content(options.nodeId);

  if (options.expectedText !== undefined && target.text !== options.expectedText) {
    throw new Error(
      `Conflict: node "${options.nodeId}" text changed. Expected "${options.expectedText}", actual "${target.text}".`,
    );
  }

  if (options.text !== undefined && options.text !== target.text) {
    doc.apply({ t: 'setText', id: target.id, from: target.text, to: options.text, at: clock.now() });
  }
  if (options.note !== undefined && options.note !== target.note) {
    doc.apply({ t: 'setNote', id: target.id, from: target.note, to: options.note, at: clock.now() });
  }
  if (options.todo === false) {
    if (target.done) setDone(doc, target, false);
    if (target.todo) doc.apply({ t: 'setTodo', id: target.id, from: true, to: false });
  } else if (options.todo === true && !target.todo) {
    doc.apply({ t: 'setTodo', id: target.id, from: false, to: true });
  }
  if (options.done !== undefined) {
    if (options.done && !target.todo) {
      doc.apply({ t: 'setTodo', id: target.id, from: false, to: true });
    }
    if (target.done !== options.done) {
      setDone(doc, target, options.done);
    }
  }
  if (options.favorite !== undefined && !!target.favorite !== options.favorite) {
    doc.apply({ t: 'setFavorite', id: target.id, from: !!target.favorite, to: options.favorite });
  }

  return summarize(doc, options.nodeId);
}

export interface MoveNodeOptions {
  nodeId: NodeId;
  parentId: NodeId;
  position?: 'start' | 'end';
  afterId?: NodeId;
  beforeId?: NodeId;
}

export function moveNode(doc: Doc, options: MoveNodeOptions): NodeSummary {
  assertInOutline(doc, options.nodeId);
  assertInOutline(doc, options.parentId, true);

  const host = options.parentId === doc.root ? doc.get(doc.root) : doc.host(options.parentId);
  if (!host) throw new Error(`Mirror node "${options.parentId}" has no live original to receive children.`);
  const hostId = host.id;

  if (hostId === options.nodeId || doc.within(hostId, options.nodeId)) {
    throw new Error('Cannot move a node into itself or one of its descendants.');
  }

  const n = doc.get(options.nodeId);
  const siblings = host.children.filter((cid) => cid !== options.nodeId);
  const rawIdx = resolveInsertionIndex(host.children, options, 'end');
  const order = doc.orderAt(hostId, rawIdx);
  // Guard against no-op move when already at the exact position among siblings.
  if (n.parent === hostId) {
    const curIdx = host.children.indexOf(options.nodeId);
    const targetIdx = options.afterId
      ? siblings.indexOf(options.afterId) + 1
      : options.beforeId
        ? siblings.indexOf(options.beforeId)
        : (options.position ?? 'end') === 'start'
          ? 0
          : siblings.length;
    if (curIdx === targetIdx) {
      return summarize(doc, options.nodeId);
    }
  }

  doc.apply({
    t: 'move',
    id: options.nodeId,
    from: { parent: n.parent!, order: n.order },
    to: { parent: hostId, order },
  });
  return summarize(doc, options.nodeId);
}

export function deleteNode(doc: Doc, nodeId: NodeId) {
  assertInOutline(doc, nodeId);
  const text = doc.content(nodeId).text;
  const plan = deletionPlan(doc, nodeId);
  trashNode(doc, nodeId);
  return {
    id: nodeId,
    text,
    movedToTrash: true as const,
    affectedNodes: plan.deleting.size,
  };
}

export function restoreNode(doc: Doc, nodeId: NodeId) {
  const res = restoreDeleted(headlessCtx(doc), nodeId);
  if (!res) {
    throw new Error(`Node "${nodeId}" is not in the trash or has expired past the 30-day retention window.`);
  }
  return {
    id: nodeId,
    restored: true as const,
    home: res.home,
    text: doc.content(nodeId).text,
    path: nodePath(doc, nodeId),
  };
}
