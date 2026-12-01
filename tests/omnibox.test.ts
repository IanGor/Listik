import { describe, expect, it } from 'vitest';
import { defaultOmniboxNodes, searchOmnibox } from '../src/model/omnibox';
import { TextIndex } from '../src/model/search';
import { TagIndex } from '../src/model/tags';
import { build } from './helpers';

describe('omnibox search and ranking', () => {
  it('ranks exact, prefix, word-start and substring matches by priority', () => {
    const doc = build([
      'Закупки',
      'Пойти купить хлеб',
      'Купить',
      'Купить молоко',
      '  Кефир',
    ]);
    const tags = new TagIndex(doc);
    const text = new TextIndex(doc);

    const res = searchOmnibox(doc, tags, text, 'куп', null);
    expect(res.scopeTotal).toBe(4);
    expect(res.outside).toHaveLength(0);
    // Prefix matches come before word-start, which come before substring.
    expect(res.inScope.map((h) => h.title)).toEqual([
      'Купить',
      'Купить молоко',
      'Пойти купить хлеб',
      'Закупки',
    ]);
  });

  it('splits matches into current scope and rest of document, respecting #secret', () => {
    const doc = build([
      'Работа',
      '  Проект #финтех',
      '    Деталь',
      '  Секрет #secret',
      '    Скрытый #финтех',
      'Дом',
      '  Личный #финтех',
      '  Купить продукты',
    ]);
    const tags = new TagIndex(doc);
    const text = new TextIndex(doc);
    const work = doc.get(doc.root).children[0];

    const tagRes = searchOmnibox(doc, tags, text, '#финтех', work);
    expect(tagRes.scopeTotal).toBe(1);
    expect(tagRes.inScope.map((h) => h.title)).toEqual(['Проект #финтех']);
    expect(tagRes.outside.map((h) => h.title)).toEqual(['Личный #финтех']);
    expect(tagRes.outside[0].path).toEqual(['Дом']);

    const wordRes = searchOmnibox(doc, tags, text, 'куп', work);
    expect(wordRes.scopeTotal).toBe(0);
    expect(wordRes.inScope).toHaveLength(0);
    expect(wordRes.outside.map((h) => h.title)).toEqual(['Купить продукты']);
  });

  it('shows highlighted titles and ancestor paths as readable text', () => {
    const doc = build(['==g:Работа==', '  ==Купить==', 'Купить молоко']);
    const result = searchOmnibox(doc, new TagIndex(doc), new TextIndex(doc), 'купить', null);
    expect(result.inScope.map(({ title, path }) => [title, path])).toEqual([
      ['Купить', ['Работа']],
      ['Купить молоко', []],
    ]);
    expect(defaultOmniboxNodes(doc, null)[0].title).toBe('Работа');
  });

  it('lists direct children of scope when query is empty', () => {
    const doc = build(['Работа', '  Задача А', '  Задача Б', 'Дом']);
    const work = doc.get(doc.root).children[0];
    expect(defaultOmniboxNodes(doc, null).map((h) => h.title)).toEqual(['Работа', 'Дом']);
    expect(defaultOmniboxNodes(doc, work).map((h) => h.title)).toEqual(['Задача А', 'Задача Б']);
  });
});
