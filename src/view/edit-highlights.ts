import { decorate, type Query } from '../model/search';

export type EditHighlightName =
  | 'edit-hl-y'
  | 'edit-hl-g'
  | 'edit-hl-r'
  | 'edit-hl-c'
  | 'edit-bold'
  | 'edit-italic'
  | 'edit-bold-italic'
  | 'edit-tag'
  | 'edit-tag-active'
  | 'edit-tag-at'
  | 'edit-tag-at-active'
  | 'edit-link'
  | 'edit-hit'
  | 'edit-marker';

export interface EditHighlightSpan {
  name: EditHighlightName;
  start: number;
  end: number;
}

const PRIORITIES: Record<EditHighlightName, number> = {
  'edit-hl-y': 1,
  'edit-hl-g': 1,
  'edit-hl-r': 1,
  'edit-hl-c': 1,
  'edit-bold': 2,
  'edit-italic': 2,
  'edit-bold-italic': 3,
  'edit-tag': 4,
  'edit-tag-active': 4,
  'edit-tag-at': 4,
  'edit-tag-at-active': 4,
  'edit-link': 4,
  'edit-hit': 5,
  'edit-marker': 6,
};

const ALL_NAMES = Object.keys(PRIORITIES) as EditHighlightName[];

/**
 * Splits `text` into CSS Custom Highlight spans using the same `decorate`
 * parser as static rendering, so valid inline formatting keeps its colors
 * while editing and drops them the moment a marker becomes invalid.
 */
export function editHighlightSpans(text: string, query: Query | null = null): EditHighlightSpan[] {
  if (!text) return [];
  const pieces = decorate(text, query?.terms ?? [], true);
  const out: EditHighlightSpan[] = [];
  let pos = 0;
  for (const p of pieces) {
    const start = pos;
    const end = pos + p.text.length;
    pos = end;
    if (start === end) continue;
    if (p.marker) {
      out.push({ name: 'edit-marker', start, end });
      continue;
    }
    if (p.highlight) {
      out.push({ name: `edit-hl-${p.highlight.color}`, start, end });
    }
    if (p.bold && p.italic) {
      out.push({ name: 'edit-bold-italic', start, end });
    } else if (p.bold) {
      out.push({ name: 'edit-bold', start, end });
    } else if (p.italic) {
      out.push({ name: 'edit-italic', start, end });
    }
    if (p.link !== undefined || p.url !== undefined) {
      out.push({ name: 'edit-link', start, end });
    } else if (p.tag) {
      const active = !!query?.tags.some((t) => p.tag!.startsWith(t));
      const at = p.tag.startsWith('@');
      out.push({
        name: at ? (active ? 'edit-tag-at-active' : 'edit-tag-at') : (active ? 'edit-tag-active' : 'edit-tag'),
        start,
        end,
      });
    }
    if (p.hit) {
      out.push({ name: 'edit-hit', start, end });
    }
  }
  return out;
}

let activeEl: HTMLElement | null = null;

function highlightRegistry(): HighlightRegistry | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return null;
  return CSS.highlights;
}

function clearAll(registry: HighlightRegistry): void {
  for (const name of ALL_NAMES) registry.delete(name);
}

/** Collects text nodes in document order so offsets stay valid even during IME splits. */
function textNodesOf(el: HTMLElement): { node: Text; start: number; end: number }[] {
  const first = el.firstChild;
  if (first && first.nodeType === Node.TEXT_NODE && (el.childNodes.length === 1 || (el.childNodes.length === 2 && el.lastElementChild?.tagName === 'BR'))) {
    const t = first as Text;
    return [{ node: t, start: 0, end: t.length }];
  }
  const nodes: { node: Text; start: number; end: number }[] = [];
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let pos = 0;
  for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
    const t = cur as Text;
    nodes.push({ node: t, start: pos, end: pos + t.length });
    pos += t.length;
  }
  return nodes;
}

function makeRange(nodes: { node: Text; start: number; end: number }[], start: number, end: number): Range | null {
  if (nodes.length === 0 || start >= end) return null;
  if (nodes.length === 1) {
    const only = nodes[0];
    const s = Math.max(0, Math.min(start, only.end));
    const e = Math.max(0, Math.min(end, only.end));
    if (s >= e) return null;
    const range = new Range();
    range.setStart(only.node, s);
    range.setEnd(only.node, e);
    return range;
  }
  let startNode: Text | null = null;
  let startOff = 0;
  let endNode: Text | null = null;
  let endOff = 0;
  for (const entry of nodes) {
    if (!startNode && start < entry.end) {
      startNode = entry.node;
      startOff = Math.max(0, start - entry.start);
    }
    if (end <= entry.end) {
      endNode = entry.node;
      endOff = Math.max(0, end - entry.start);
      break;
    }
  }
  if (!startNode || !endNode) return null;
  const range = new Range();
  range.setStart(startNode, startOff);
  range.setEnd(endNode, endOff);
  return range;
}

/** Applies live inline syntax colors to the focused plain-text editor via `CSS.highlights`. */
export function syncEditHighlights(
  el: HTMLElement,
  text: string,
  opts?: { query?: Query | null; done?: boolean },
): void {
  const registry = highlightRegistry();
  if (!registry) return;
  activeEl = el;
  if (!el.isConnected || opts?.done || !text) {
    clearAll(registry);
    return;
  }
  const nodes = textNodesOf(el);
  const spans = editHighlightSpans(text, opts?.query ?? null);
  const buckets = new Map<EditHighlightName, Range[]>();
  for (const span of spans) {
    const range = makeRange(nodes, span.start, span.end);
    if (!range) continue;
    let list = buckets.get(span.name);
    if (!list) {
      list = [];
      buckets.set(span.name, list);
    }
    list.push(range);
  }
  for (const name of ALL_NAMES) {
    const ranges = buckets.get(name);
    if (ranges?.length) {
      const h = new Highlight(...ranges);
      h.priority = PRIORITIES[name];
      registry.set(name, h);
    } else {
      registry.delete(name);
    }
  }
}

/** Clears live highlights when an editor unmounts, unless another editor has already taken over. */
export function clearEditHighlights(el?: HTMLElement): void {
  const registry = highlightRegistry();
  if (!registry) return;
  if (el && activeEl !== el) return;
  activeEl = null;
  clearAll(registry);
}
