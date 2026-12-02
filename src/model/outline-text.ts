import { own } from '../util/own';
import type { NodeId } from './types';

/** A bullet with its children, outside any document: what templates, calendar and paste build. */
export interface Tree {
  text: string;
  note?: string;
  /** A task: `- [ ]`, or `- [x]` when done. */
  todo?: boolean;
  done?: boolean;
  /** Folded (the calendar's years, months, weeks and days). */
  collapsed?: boolean;
  /**
   * The id to take, unless the document has it already: bullets the app
   * builds by itself, alike on every device (the calendar, a day's
   * template), so two devices building the same at once end with one
   * (merge.ts: an insert of a bullet that is there is a move).
   */
  id?: NodeId;
  children: Tree[];
}

export function countTrees(trees: Tree[]): number {
  let n = 0;
  const stack = [...trees];
  while (stack.length) {
    const t = stack.pop()!;
    n++;
    for (const c of t.children) stack.push(c);
  }
  return n;
}

const MARKER = /^(?:[-*+•]|\d+[.)])\s+/;
const HEADING = /^#{1,6}\s+/;
const CHECKBOX = /^\[([ xX])\]\s+/;

/**
 * Indented text → trees: Markdown lists, plain-text outlines, or any text
 * indented by a consistent amount of spaces or tabs (a tab counts as 4).
 * A line indented deeper than the one before becomes its child. List markers
 * (-, *, +, •, 1.) and heading marks are dropped; `#tag` stays. Blank lines
 * are skipped.
 */
export function parseIndented(text: string): Tree[] {
  const roots: Tree[] = [];
  const stack: { indent: number; node: Tree; listed: boolean }[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    const lead = /^[ \t]*/.exec(line)![0];
    let indent = 0;
    for (const c of lead) indent += c === '\t' ? 4 : 1;
    let body = line.slice(lead.length).trimEnd();
    const marker = MARKER.exec(body);
    const last = stack[stack.length - 1];
    if (!marker && last?.listed && indent > last.indent && !HEADING.test(body)) {
      last.node.note = last.node.note ? `${last.node.note}\n${body}` : own(body);
      continue;
    }
    body = marker ? body.slice(marker[0].length) : body.replace(HEADING, '');
    const node: Tree = { text: own(body), children: [] };
    const box = marker && CHECKBOX.exec(body);
    if (box) {
      node.text = own(body.slice(box[0].length));
      node.todo = true;
      if (box[1] !== ' ') node.done = true;
    }
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    (stack.length ? stack[stack.length - 1].node.children : roots).push(node);
    stack.push({ indent, node, listed: !!marker });
  }
  return roots;
}
