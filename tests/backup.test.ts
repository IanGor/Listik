// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Doc, TRASH } from '../src/model/doc';
import { checkInvariants } from '../src/model/invariants';
import { serialize } from '../src/persist/serialize';
import { Outliner } from '../src/view/outliner';
import * as cmd from '../src/model/commands';

describe('Outliner.restoreFromSnapshot', () => {
  it('restores outline, trash, tasks, favorites, and mirrors while preserving invariants and undo', () => {
    const doc = Doc.withEmptyBullet();
    const o = new Outliner(doc);
    const first = doc.get(doc.root).children[0];
    o.run((ctx) => {
      cmd.setText(ctx, first, 'Проект');
      cmd.toggleTask(ctx, [first]);
      cmd.toggleDone(ctx, [first]);
    });
    doc.apply({ t: 'setFavorite', id: first, from: false, to: true });
    let childId = '';
    let mirrorId = '';
    let trashedId = '';
    o.run((ctx) => {
      const c = cmd.appendChild(ctx, first);
      childId = c.id;
      cmd.setText(ctx, childId, 'Задача');
      const m = cmd.appendChild(ctx, doc.root);
      mirrorId = m.id;
      cmd.makeMirror(ctx, mirrorId, childId, 0, 0);
      const t = cmd.appendChild(ctx, doc.root);
      trashedId = t.id;
      cmd.setText(ctx, trashedId, 'В корзине');
    });
    o.deleteRows([trashedId], true);
    const snapshot = serialize(doc);

    // Mutate document after taking snapshot.
    o.run((ctx) => {
      cmd.setText(ctx, first, 'Изменённый проект');
      const extra = cmd.appendChild(ctx, doc.root);
      cmd.setText(ctx, extra.id, 'Лишнее');
    });
    expect(doc.get(first).text).toBe('Изменённый проект');

    o.restoreFromSnapshot(snapshot);
    checkInvariants(doc);
    expect(doc.get(first).text).toBe('Проект');
    expect(doc.get(first).todo).toBe(true);
    expect(doc.get(first).done).toBe(true);
    expect(doc.get(first).favorite).toBe(true);
    expect(doc.get(childId).text).toBe('Задача');
    expect(doc.get(mirrorId).mirrorOf).toBe(childId);
    expect(doc.get(TRASH).children).toContain(trashedId);
    expect(doc.get(doc.root).children).toHaveLength(2);

    // Undo restores the pre-rollback state.
    o.undo();
    checkInvariants(doc);
    expect(doc.get(first).text).toBe('Изменённый проект');
  });

  it('rejects corrupt snapshot JSON without modifying the document', () => {
    const doc = Doc.withEmptyBullet();
    const o = new Outliner(doc);
    const first = doc.get(doc.root).children[0];
    o.run((ctx) => cmd.setText(ctx, first, 'Целый'));

    expect(() => o.restoreFromSnapshot('{broken')).toThrow();
    expect(doc.get(first).text).toBe('Целый');
    checkInvariants(doc);
  });
});
