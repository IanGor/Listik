import { periodAt, periodName, periodText } from '../model/calendar';
import type { Doc } from '../model/doc';
import type { NodeId } from '../model/types';
import { narrow } from './screen';

/** Shorten only the generated calendar prefix. Keep custom titles intact. */
export function navigationTitle(doc: Doc, id: NodeId, text: string): string {
  if (!narrow() || !text.startsWith('@d')) return text;
  const day = periodAt(doc, id);
  if (day?.kind !== 'day') return text;
  const prefix = periodText(day);
  if (text !== prefix && !text.startsWith(prefix + ' ')) return text;
  const name = text.slice(prefix.length).trim();
  const date = periodName(day);
  return name ? `${date} · ${name}` : date;
}
