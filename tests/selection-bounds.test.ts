import { describe, expect, it } from 'vitest';
import { Outliner } from '../src/view/outliner';
import { setup } from './helpers';

describe('Outliner.selectionBounds', () => {
  it('returns empty bounds when nothing is selected', () => {
    const { doc } = setup(['a', '  b', 'c']);
    const o = new Outliner(doc);
    expect(o.selectionBounds()).toEqual({ first: null, last: null, minDepth: 0 });
  });

  it('tracks single row selection bounds and depth', () => {
    const { doc } = setup(['a', '  b', 'c']);
    const o = new Outliner(doc);
    const b = o.rows.ids[1];
    o.select({ anchor: b, head: b });
    expect(o.selectionBounds()).toEqual({ first: b, last: b, minDepth: 1 });
  });

  it('tracks multiple sibling rows with shared depth', () => {
    const { doc } = setup(['a', '  b', '  c', '  d', 'e']);
    const o = new Outliner(doc);
    const [, b, , d] = o.rows.ids;
    o.select({ anchor: d, head: b });
    expect(o.selectionBounds()).toEqual({ first: b, last: d, minDepth: 1 });
  });

  it('uses the shallowest depth across parent and nested descendants', () => {
    const { doc } = setup(['parent', '  child', '    grandchild', 'sibling']);
    const o = new Outliner(doc);
    const [parent, , grandchild] = o.rows.ids;
    o.select({ anchor: parent, head: parent });
    expect(o.selectionBounds()).toEqual({ first: parent, last: grandchild, minDepth: 0 });
  });

  it('uses the minimum depth when selection spans deeper and shallower rows', () => {
    const { doc } = setup(['parent', '  child', '    grandchild', 'sibling']);
    const o = new Outliner(doc);
    const [, child, grandchild, sibling] = o.rows.ids;
    o.select({ anchor: child, head: sibling, exact: true });
    expect(o.selectionBounds()).toEqual({ first: child, last: sibling, minDepth: 0 });
    expect(grandchild).toBeTruthy();
  });
});
