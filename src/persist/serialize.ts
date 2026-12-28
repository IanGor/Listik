import { Doc, TRASH } from '../model/doc';
import type { NodeId, Op, Stroke } from '../model/types';
import { own } from '../util/own';

/**
 * One node; `parent` is the index of the parent's row, -1 for the root and
 * -2 for the trash (v4). Version 1 rows end at `updated`; version 2 adds
 * `done` and `note`; version 3 adds `todo` (in v2, anything done was in
 * effect a task); version 4 adds the trash's rows after the outline's;
 * version 5 adds `mirror`, the id a mirror bullet points at ('' for none);
 * version 6 adds `strokes`, the bullet's sketch, only on rows that have one;
 * version 7 adds `doneAt`, when a done task was checked, only on rows that
 * have one (`strokes` is then null on a row without a sketch).
 * Version 8 adds paraOrigin, the first source of a family born in PARA.
 * Version 9 adds the favorite flag, only for starred nodes.
 */
export type SnapshotRow = [
  id: NodeId, parent: number, order: string, text: string, collapsed: 0 | 1, created: number, updated: number,
  done?: 0 | 1, note?: string, todo?: 0 | 1, mirror?: string, strokes?: Stroke[] | null, doneAt?: number | null, paraOrigin?: NodeId | null, favorite?: 0 | 1,
];

/** Rows in pre-order, so children arrive already sorted. */
export interface Snapshot {
  v: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  root: NodeId;
  /** Document-level metadata stored on the hidden root node (e.g. synced auto-replace rules). */
  rootNote?: string;
  rows: SnapshotRow[];
}

export function serialize(doc: Doc): string {
  const rows: SnapshotRow[] = [];
  const stackIds: NodeId[] = [];
  const stackParents: number[] = [];
  const pushChildren = (children: NodeId[], parent: number) => {
    for (let k = children.length - 1; k >= 0; k--) {
      stackIds.push(children[k]);
      stackParents.push(parent);
    }
  };
  // The trash's rows come after the whole outline: pushed first, popped last.
  pushChildren(doc.get(TRASH).children, -2);
  pushChildren(doc.get(doc.root).children, -1);
  while (stackIds.length) {
    const n = doc.get(stackIds.pop()!);
    const parent = stackParents.pop()!;
    const index = rows.length;
    const row: SnapshotRow = [n.id, parent, n.order, n.text, n.collapsed ? 1 : 0, n.created, n.updated, n.done ? 1 : 0, n.note, n.todo ? 1 : 0, n.mirrorOf ?? ''];
    if (n.strokes || n.doneAt !== undefined) row.push(n.strokes ?? null);
    if (n.doneAt !== undefined) row.push(n.doneAt);
    if (n.paraOrigin) {
      row[11] = n.strokes ?? null;
      row[12] = n.doneAt ?? null;
      row[13] = n.paraOrigin;
    }
    if (n.favorite) {
      row[11] = n.strokes ?? null; row[12] = n.doneAt ?? null; row[13] = n.paraOrigin ?? null; row[14] = 1;
    }
    rows.push(row);
    pushChildren(n.children, index);
  }
  const rootNote = doc.get(doc.root).note;
  const snapshot: Snapshot = { v: 9, root: doc.root, ...(rootNote ? { rootNote } : {}), rows };
  return JSON.stringify(snapshot);
}


/**
 * Bulk load: fills the node map directly, bypassing ops (nothing is subscribed
 * yet). Strings are copied out of the snapshot (`own`): on 200k bullets the
 * doc takes 63 MB instead of 113 MB, for ~70 ms more loading.
 */
export function deserialize(json: string): Doc {
  const s = JSON.parse(json) as Snapshot;
  if (s.v !== 1 && s.v !== 2 && s.v !== 3 && s.v !== 4 && s.v !== 5 && s.v !== 6 && s.v !== 7 && s.v !== 8 && s.v !== 9) throw new Error(`Unsupported snapshot version ${s.v}`);
  const doc = new Doc(s.root);
  if (s.rootNote) doc.get(s.root).note = own(s.rootNote);
  const ids = new Array<NodeId>(s.rows.length);
  s.rows.forEach(([rawId, p, order, text, collapsed, created, updated, done, note, todo, mirror, strokes, doneAt, paraOrigin, favorite], i) => {
    const parent = p === -1 ? s.root : p === -2 ? TRASH : ids[p];
    const id = own(rawId);
    ids[i] = id;
    doc.nodes.set(id, {
      id, parent, children: [], order: own(order), text: own(text), note: note ? own(note) : '',
      collapsed: collapsed === 1, todo: todo === 1 || done === 1, done: done === 1, created, updated,
      mirrorOf: mirror ? own(mirror) : null,
      ...(done === 1 && doneAt != null ? { doneAt } : {}),
      ...(favorite === 1 ? { favorite: true } : {}),
      paraOrigin: paraOrigin ? own(paraOrigin) : null,
      ...(strokes?.length ? { strokes: strokes.map((t) => ({ id: own(t.id), tool: t.tool, d: own(t.d) })) } : {}),
    });
    doc.get(parent).children.push(id);
  });
  doc.indexMirrors();
  if (s.v < 8) {
    // Older snapshots have no birthplace: adopt their current physical PARA originals once.
    for (const n of doc.nodes.values()) if (!n.mirrorOf && n.parent !== null && doc.inPara(n.id)) n.paraOrigin = n.id;
    for (const n of doc.nodes.values()) if (n.mirrorOf) n.paraOrigin = doc.content(n.id).paraOrigin ?? null;
  }
  return doc;
}

/** Merges adjacent edits of the same bullet's text (or note): a typing burst becomes one op. */
export function coalesce(ops: Op[]): Op[] {
  const out: Op[] = [];
  for (const op of ops) coalesceInto(out, op);
  return out;
}

/** Appends `op` to `out`, folded into the last op when it edits the same text (or note) after it. */
export function coalesceInto(out: Op[], op: Op): void {
  const prev = out[out.length - 1];
  if (prev && (op.t === 'setText' || op.t === 'setNote') && prev.t === op.t && prev.id === op.id) {
    out[out.length - 1] = { ...prev, to: op.to, at: op.at };
  } else {
    out.push(op);
  }
}
