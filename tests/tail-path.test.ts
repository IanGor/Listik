import { describe, expect, it } from 'vitest';
import { tailPath } from '../src/view/tail-path';

const fit = (limit: number) => (text: string) => text.length <= limit;

describe('favorite path from the end', () => {
  it('keeps the whole path when it fits', () => {
    expect(tailPath([], fit(10))).toBe('');
    expect(tailPath(['Том первый'], fit(20))).toBe('Том первый');
    expect(tailPath(['Том первый', 'Часть первая'], fit(80))).toBe('Том первый › Часть первая');
  });

  it('drops ancestors from the start and keeps the nearest ones', () => {
    const parts = ['Корень', 'Середина', 'Близкий'];
    expect(tailPath(parts, fit('… › Середина › Близкий'.length))).toBe('… › Середина › Близкий');
    expect(tailPath(parts, fit('… › Близкий'.length))).toBe('… › Близкий');
  });

  it('keeps the end of one ancestor that does not fit', () => {
    const name = 'Очень длинное название ветки';
    const out = tailPath([name], fit(8));
    expect(out.startsWith('…')).toBe(true);
    expect(name.endsWith(out.slice(1))).toBe(true);
    expect(out.length).toBeLessThanOrEqual(8);
  });
});
