import { describe, expect, it } from 'vitest';
import { parseQuery } from '../src/model/search';
import { editHighlightSpans } from '../src/view/edit-highlights';

const slice = (text: string, query?: string) =>
  editHighlightSpans(text, query ? parseQuery(query) : null).map((s) => [s.name, text.slice(s.start, s.end)]);

describe('live edit highlights', () => {
  it('marks valid tags, bold, italic, bold-italic, highlights, links, and dimmed markers', () => {
    expect(slice('#work @home')).toEqual([
      ['edit-tag', '#work'],
      ['edit-tag-at', '@home'],
    ]);
    expect(slice('**bold** *ital* ***both***')).toEqual([
      ['edit-marker', '**'],
      ['edit-bold', 'bold'],
      ['edit-marker', '**'],
      ['edit-marker', '*'],
      ['edit-italic', 'ital'],
      ['edit-marker', '*'],
      ['edit-marker', '**'],
      ['edit-marker', '*'],
      ['edit-bold-italic', 'both'],
      ['edit-marker', '*'],
      ['edit-marker', '**'],
    ]);
    expect(slice('==y== ==g:green== ==r:red== ==c:cyan== [[note]]')).toEqual([
      ['edit-marker', '=='],
      ['edit-hl-y', 'y'],
      ['edit-marker', '=='],
      ['edit-marker', '==g:'],
      ['edit-hl-g', 'green'],
      ['edit-marker', '=='],
      ['edit-marker', '==r:'],
      ['edit-hl-r', 'red'],
      ['edit-marker', '=='],
      ['edit-marker', '==c:'],
      ['edit-hl-c', 'cyan'],
      ['edit-marker', '=='],
      ['edit-marker', '[['],
      ['edit-link', 'note'],
      ['edit-marker', ']]'],
    ]);
  });

  it('combines highlight background with nested bold color', () => {
    expect(slice('==g:**important**==')).toEqual([
      ['edit-marker', '==g:**'],
      ['edit-hl-g', 'important'],
      ['edit-bold', 'important'],
      ['edit-marker', '**=='],
    ]);
  });

  it('drops colors when formatting markers are broken or unclosed', () => {
    expect(slice('**unclosed ==also unclosed [[broken')).toEqual([]);
    expect(slice('==g:broken=')).toEqual([]);
  });

  it('marks active filter tags and search hits', () => {
    expect(slice('hello #work @home', '#work hello')).toEqual([
      ['edit-hit', 'hello'],
      ['edit-tag-active', '#work'],
      ['edit-tag-at', '@home'],
    ]);
  });

  it('marks Markdown web links and bare URLs with dimmed syntax markers', () => {
    expect(slice('[Документация](https://example.com) и https://listik.app')).toEqual([
      ['edit-marker', '['],
      ['edit-link', 'Документация'],
      ['edit-marker', '](https://example.com)'],
      ['edit-link', 'https://listik.app'],
    ]);
  });
});
