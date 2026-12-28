import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUTO_REPLACE_RULES,
  applyAutoReplaces,
  autoReplaceBeforeCaret,
  parseAutoReplaceRules,
  serializeAutoReplaceRules,
  validateAutoReplacePattern,
} from '../src/model/autoreplace';
import { Doc } from '../src/model/doc';
import { applyMerged } from '../src/model/merge';
import { TagIndex } from '../src/model/tags';
import { deserialize, serialize } from '../src/persist/serialize';

describe('autoreplace rules', () => {
  it('replaces strict OPERPOS-number on separator and in bulk text', () => {
    const m = autoReplaceBeforeCaret('OPERPOS-5418 ', 13, DEFAULT_AUTO_REPLACE_RULES);
    expect(m).toEqual({
      start: 0,
      end: 12,
      replacement: '[OPERPOS-5418](https://jira.corp.tander.ru/browse/OPERPOS-5418)',
    });

    expect(autoReplaceBeforeCaret('Задача OPERPOS-5418,', 20, DEFAULT_AUTO_REPLACE_RULES)).toEqual({
      start: 7,
      end: 19,
      replacement: '[OPERPOS-5418](https://jira.corp.tander.ru/browse/OPERPOS-5418)',
    });

    const bulk = applyAutoReplaces('См. OPERPOS-1 и OPERPOS-123456789012', DEFAULT_AUTO_REPLACE_RULES);
    expect(bulk.changed).toBe(true);
    expect(bulk.text).toBe(
      'См. [OPERPOS-1](https://jira.corp.tander.ru/browse/OPERPOS-1) и [OPERPOS-123456789012](https://jira.corp.tander.ru/browse/OPERPOS-123456789012)',
    );
  });

  it('respects case sensitivity, digit bounds, word boundaries, and existing links', () => {
    expect(autoReplaceBeforeCaret('operpos-5418 ', 13, DEFAULT_AUTO_REPLACE_RULES)).toBeNull();
    expect(autoReplaceBeforeCaret('OPERPOS- ', 9, DEFAULT_AUTO_REPLACE_RULES)).toBeNull();
    expect(autoReplaceBeforeCaret('XOPERPOS-5418 ', 14, DEFAULT_AUTO_REPLACE_RULES)).toBeNull();
    expect(autoReplaceBeforeCaret('OPERPOS-5418a ', 14, DEFAULT_AUTO_REPLACE_RULES)).toBeNull();

    const ninetyNine = '9'.repeat(99);
    const hundred = '9'.repeat(100);
    expect(applyAutoReplaces(`OPERPOS-${ninetyNine}`, DEFAULT_AUTO_REPLACE_RULES).changed).toBe(true);
    expect(applyAutoReplaces(`OPERPOS-${hundred}`, DEFAULT_AUTO_REPLACE_RULES).changed).toBe(false);

    const existing = '[OPERPOS-5418](https://jira.corp.tander.ru/browse/OPERPOS-5418)';
    expect(applyAutoReplaces(existing, DEFAULT_AUTO_REPLACE_RULES)).toEqual({ text: existing, changed: false });

    const bareUrl = 'https://example.com/OPERPOS-5418';
    expect(applyAutoReplaces(bareUrl, DEFAULT_AUTO_REPLACE_RULES)).toEqual({ text: bareUrl, changed: false });
  });

  it('supports $&, $0, $1, $2, and $$ in replacement templates', () => {
    const rules = [
      { id: 'r1', pattern: '([A-Z]+)-(\\d+)', replace: '$$ $& / $0 / $1:$2' },
    ];
    const res = applyAutoReplaces('TASK-42', rules);
    expect(res).toEqual({ text: '$ TASK-42 / TASK-42 / TASK:42', changed: true });
  });

  it('validates regex patterns', () => {
    expect(validateAutoReplacePattern('OPERPOS-(\\d{1,99})')).toBeNull();
    expect(validateAutoReplacePattern('')).toBeTruthy();
    expect(validateAutoReplacePattern('[unclosed')).toBeTruthy();
    expect(validateAutoReplacePattern('a*')).toBeTruthy();
  });

  it('falls back to defaults on empty/corrupt rootNote and keeps empty array when explicitly saved', () => {
    expect(parseAutoReplaceRules('')).toEqual(DEFAULT_AUTO_REPLACE_RULES);
    expect(parseAutoReplaceRules('{broken')).toEqual(DEFAULT_AUTO_REPLACE_RULES);
    expect(parseAutoReplaceRules(serializeAutoReplaceRules([]))).toEqual([]);
  });

  it('persists rootNote through serialize/deserialize, syncs LWW on merge, and stays out of TagIndex', () => {
    const rules = [
      ...DEFAULT_AUTO_REPLACE_RULES,
      { id: 'task', pattern: 'TASK-(\\d+)', replace: '[TASK-$1](https://example.com/$1)' },
    ];
    const doc = new Doc('root');
    const serialized = serializeAutoReplaceRules(rules);
    doc.apply({ t: 'setNote', id: doc.root, from: '', to: serialized, at: 100 });

    const roundtrip = deserialize(serialize(doc));
    expect(parseAutoReplaceRules(roundtrip.get(roundtrip.root).note)).toEqual(rules);

    // TagIndex ignores metadata on root.
    const docWithHash = new Doc('root');
    docWithHash.apply({ t: 'setNote', id: docWithHash.root, from: '', to: JSON.stringify({ v: 1, autoReplace: [{ id: 'h', pattern: '#secretword', replace: 'x' }] }), at: 10 });
    const tags = new TagIndex(docWithHash);
    expect(tags.nodesWith('#secretword').size).toBe(0);

    // Merge on root.note uses last-write-wins without creating conflict markers.
    const local = new Doc('root');
    const older = serializeAutoReplaceRules([{ id: 'a', pattern: 'AAA', replace: '1' }]);
    const newer = serializeAutoReplaceRules([{ id: 'b', pattern: 'BBB', replace: '2' }]);
    local.apply({ t: 'setNote', id: local.root, from: '', to: older, at: 100 });

    const appliedOlder = applyMerged(local, { t: 'setNote', id: local.root, from: '', to: serialized, at: 50 });
    expect(appliedOlder).toEqual([]);

    const appliedNewer = applyMerged(local, { t: 'setNote', id: local.root, from: '', to: newer, at: 200 });
    expect(appliedNewer).toEqual([{ t: 'setNote', id: local.root, from: older, to: newer, at: 200 }]);
  });
});
