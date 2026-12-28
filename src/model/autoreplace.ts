import { LINK_RE, webLinks } from './format';

export interface AutoReplaceRule {
  id: string;
  pattern: string;
  replace: string;
}

export const DEFAULT_AUTO_REPLACE_RULES: readonly AutoReplaceRule[] = [
  {
    id: 'operpos',
    pattern: 'OPERPOS-(\\d{1,99})',
    replace: '[OPERPOS-$1](https://jira.corp.tander.ru/browse/OPERPOS-$1)',
  },
];

const SEPARATOR_RE = /[\s.,;:!?)\]}»"']/;
const LEFT_WORD_RE = /[\p{L}\p{N}_/]/u;
const RIGHT_WORD_RE = /[\p{L}\p{N}_-]/u;

function cloneDefaults(): AutoReplaceRule[] {
  return DEFAULT_AUTO_REPLACE_RULES.map((r) => ({ ...r }));
}

/** Reads auto-replace rules from `doc.root.note`, falling back to defaults when empty or invalid. */
export function parseAutoReplaceRules(rootNote: string): AutoReplaceRule[] {
  if (!rootNote || !rootNote.trim()) return cloneDefaults();
  try {
    const parsed = JSON.parse(rootNote) as { v?: unknown; autoReplace?: unknown };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.autoReplace)) return cloneDefaults();
    const out: AutoReplaceRule[] = [];
    for (let i = 0; i < parsed.autoReplace.length; i++) {
      const item = parsed.autoReplace[i] as Partial<AutoReplaceRule> | null;
      if (!item || typeof item !== 'object') continue;
      if (typeof item.pattern !== 'string' || typeof item.replace !== 'string') continue;
      const id = typeof item.id === 'string' && item.id.trim() ? item.id : `rule-${i}`;
      out.push({ id, pattern: item.pattern, replace: item.replace });
    }
    return out;
  } catch {
    return cloneDefaults();
  }
}

export function serializeAutoReplaceRules(rules: readonly AutoReplaceRule[]): string {
  return JSON.stringify({
    v: 1,
    autoReplace: rules.map((r) => ({ id: r.id, pattern: r.pattern, replace: r.replace })),
  });
}

/** Validates a user-entered JS regular expression. Returns a Russian error message or null when valid. */
export function validateAutoReplacePattern(pattern: string): string | null {
  if (!pattern.trim()) return 'Введите регулярное выражение';
  let re: RegExp;
  try {
    re = new RegExp(pattern, 'u');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Ошибка в регулярном выражении: ${msg}`;
  }
  if (re.test('')) return 'Регулярное выражение не должно совпадать с пустой строкой';
  return null;
}

function compileRule(pattern: string): RegExp | null {
  if (validateAutoReplacePattern(pattern) !== null) return null;
  return new RegExp(pattern, 'gu');
}

function protectedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const w of webLinks(text)) ranges.push([w.start, w.end]);
  if (text.includes('[[')) {
    for (const m of text.matchAll(LINK_RE)) {
      const start = m.index;
      ranges.push([start, start + m[0].length]);
    }
  }
  return ranges;
}

function overlaps(ranges: ReadonlyArray<[number, number]>, start: number, end: number): boolean {
  for (const [rs, re] of ranges) {
    if (start < re && end > rs) return true;
  }
  return false;
}

function validBoundaries(text: string, start: number, end: number): boolean {
  if (start > 0 && LEFT_WORD_RE.test(text[start - 1])) return false;
  if (end < text.length && RIGHT_WORD_RE.test(text[end])) return false;
  return true;
}

/** Formats a JS replacement template supporting `$$`, `$&`, `$0` (alias for `$&`), and `$1..$99`. */
function formatReplacement(match: RegExpExecArray, template: string): string {
  return template.replace(/\$\$|\$&|\$(\d{1,2})/g, (tok, groupIdx?: string) => {
    if (tok === '$$') return '$';
    if (tok === '$&' || groupIdx === '0') return match[0];
    const idx = Number(groupIdx);
    return match[idx] ?? '';
  });
}

/**
 * Checks whether typing a separator right before `caret` completes a matching
 * auto-replace token ending at `caret - 1`.
 */
export function autoReplaceBeforeCaret(
  text: string,
  caret: number,
  rules: readonly AutoReplaceRule[],
): { start: number; end: number; replacement: string } | null {
  if (caret < 2 || caret > text.length || !rules.length) return null;
  if (!SEPARATOR_RE.test(text[caret - 1])) return null;
  const targetEnd = caret - 1;
  const guarded = protectedRanges(text);
  for (const rule of rules) {
    const re = compileRule(rule.pattern);
    if (!re) continue;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (start > targetEnd) break;
      if (end === targetEnd && m[0].length > 0 && !overlaps(guarded, start, end) && validBoundaries(text, start, end)) {
        const replacement = formatReplacement(m, rule.replace);
        if (replacement !== m[0]) return { start, end, replacement };
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return null;
}

/** Applies all valid auto-replace rules to `text`, skipping matches already inside links/URLs. */
export function applyAutoReplaces(
  text: string,
  rules: readonly AutoReplaceRule[],
): { text: string; changed: boolean } {
  if (!text || !rules.length) return { text, changed: false };
  let current = text;
  let changed = false;
  for (const rule of rules) {
    const re = compileRule(rule.pattern);
    if (!re) continue;
    const guarded = protectedRanges(current);
    const edits: Array<{ start: number; end: number; replacement: string }> = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(current)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      if (overlaps(guarded, start, end) || !validBoundaries(current, start, end)) continue;
      const replacement = formatReplacement(m, rule.replace);
      if (replacement !== m[0]) edits.push({ start, end, replacement });
    }
    if (!edits.length) continue;
    let next = '';
    let pos = 0;
    for (const e of edits) {
      if (e.start < pos) continue;
      next += current.slice(pos, e.start) + e.replacement;
      pos = e.end;
    }
    next += current.slice(pos);
    if (next !== current) {
      current = next;
      changed = true;
    }
  }
  return { text: current, changed };
}
