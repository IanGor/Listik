import theme from '../theme.css?raw';
import { plainText } from '../model/format';
import { resolveLink } from '../model/links';
import { nodeOf, type RowKey } from '../model/rows';
import { decorate } from '../model/search';
import type { Outliner } from './outliner';

const escape = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

interface Entry { key: RowKey; depth: number; anchor: string; branch: boolean; open: boolean }

const style = `
${theme}
* { box-sizing:border-box } body { margin:0; background:var(--canvas); color:var(--text); font:17px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif }
main { max-width:900px; margin:auto; padding:56px 36px 80px } header { padding-bottom:25px; margin-bottom:22px; border-bottom:1px solid var(--hairline) }
h1 { margin:0; font-size:clamp(26px,4vw,38px); line-height:1.25; letter-spacing:-.025em; overflow-wrap:anywhere; white-space:pre-wrap }
ul { list-style:none; margin:0; padding:0 } li { margin:3px 0; scroll-margin-top:24px }
.children { margin:3px 0 9px 8px; padding-left:var(--step); border-left:1px solid var(--hairline) } .children.deep { margin-left:0; border:0 }
summary,.leaf { padding:5px 0; border-radius:4px; overflow-wrap:anywhere } summary { cursor:pointer; font-weight:550 } summary:focus-visible { outline:2px solid var(--primary); outline-offset:3px }
summary::marker { color:var(--muted); font-size:.8em } .leaf { display:flex; align-items:baseline; gap:9px } .leaf::before { content:'•'; color:var(--muted); flex:none }
.label { white-space:pre-wrap; overflow-wrap:anywhere; min-width:0 } .done > .label { text-decoration:line-through; color:var(--muted) }
input[type=checkbox] { accent-color:var(--primary); width:15px; height:15px; margin:0 8px 0 0; vertical-align:baseline; opacity:1 }
a { color:var(--link); text-underline-offset:3px }
.tag { color:var(--tag); background:var(--tag-chip); border-radius:4px; padding:0 3px }
.tag-at { color:var(--tag-at); background:var(--tag-at-chip) }
.md-marker { color:var(--faint); font-weight:400; font-style:normal }
em + .md-marker, mark:has(em) + .md-marker { margin-left:.14em }
strong { color:var(--bold) } em { color:var(--italic) } strong em, em strong { color:var(--bold-italic) }
mark { color:inherit; background:var(--hl-y); border-radius:3px }
mark.g { background:var(--hl-g) } mark.r { background:var(--hl-r) } mark.c { background:var(--hl-c) }
@media (max-width:600px) { body { font-size:16px } main { padding:28px 20px 48px } }
@page { size:A4; margin:18mm }
@media print {
:root { color-scheme:light }
body { font-size:11pt } main { max-width:none; padding:0 } h1 { font-size:25pt } header { break-after:avoid }
summary { list-style:none; cursor:default; break-after:avoid } summary::-webkit-details-marker { display:none }
details::details-content { display:block!important; content-visibility:visible!important }
a { color:inherit } .label { orphans:3; widows:3 } * { print-color-adjust:exact; -webkit-print-color-adjust:exact }
}`;

// Only interaction in the exported document: reveal local links and expand all for printing.
const script = `
(() => {
  const reveal = () => {
    const target = document.getElementById(location.hash.slice(1));
    if (!target) return;
    for (let d=target.closest('details'); d; d=d.parentElement?.closest('details')) d.open=true;
    target.scrollIntoView({block:'start'});
  };
  addEventListener('hashchange', reveal);
  document.addEventListener('click', e => {
    const a=e.target.closest('a[href^="#"]');
    if (a && a.hash===location.hash) requestAnimationFrame(reveal);
  });
  if (location.hash) reveal();
  let saved=null;
  const expand = () => {
    if (saved) return;
    saved=[...document.querySelectorAll('details')].map(d=>[d,d.open]);
    for (const [d] of saved) d.open=true;
  };
  const restore = () => {
    if (!saved) return;
    for (const [d,open] of saved) d.open=open;
    saved=null;
  };
  addEventListener('beforeprint',expand);
  addEventListener('afterprint',restore);
  matchMedia('print').addEventListener('change',e=>e.matches?expand():restore());
})();`;

/** Snapshot the entire open branch, independent of filtering, completion visibility or virtualization. */
export function exportBranchHtml(o: Pick<Outliner, 'doc' | 'rows' | 'text' | 'zoom'>): { html: string; filename: string } {
  const top = o.zoom();
  const title = top ? plainText(o.doc.content(top).text, true).trim() || 'Без названия' : 'Главная';
  const entries: Entry[] = [];
  const visible = new Set(o.rows.ids);
  const anchors = new Map<string, string>();
  if (top) anchors.set(o.doc.origin(top), 'branch');
  const root = top ?? o.doc.root;
  const keys = (o.rows.host(root)?.children ?? []).map(id => o.rows.childKey(root, id));
  const stack = keys.slice().reverse().map(key => ({ key, depth:0 }));
  while (stack.length) {
    const { key, depth } = stack.pop()!;
    const children = o.rows.host(key)?.children ?? [];
    const anchor = `node-${entries.length}`;
    entries.push({ key, depth, anchor, branch:children.length > 0, open:visible.has(key) ? o.rows.unfolded(key) : !o.rows.folded(key) });
    const origin = o.doc.origin(nodeOf(key));
    if (!anchors.has(origin)) anchors.set(origin, anchor);
    for (let i=children.length-1;i>=0;i--) stack.push({ key:o.rows.childKey(key, children[i]), depth:depth+1 });
  }
  const linkCache = new Map<string, string | undefined>();
  const inline = (text: string) => decorate(text, [], true).filter(p => !p.linkSyntax).map(p => {
    if (p.marker) return `<span class="md-marker">${escape(p.text)}</span>`;
    let html = escape(p.text);
    if (p.link !== undefined) {
      if (!linkCache.has(p.link)) {
        const target = resolveLink(o.doc, o.text, p.link);
        linkCache.set(p.link, target ? anchors.get(o.doc.origin(target)) : undefined);
      }
      const anchor = linkCache.get(p.link);
      if (anchor) html = `<a href="#${anchor}">${html}</a>`;
    } else if (p.url && /^(https?:|mailto:)/i.test(p.url)) {
      html = `<a href="${escape(p.url)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
    } else if (p.tag) html = `<span class="tag${p.tag.startsWith('@') ? ' tag-at' : ''}">${html}</span>`;
    if (p.bold) html = `<strong>${html}</strong>`;
    if (p.italic) html = `<em>${html}</em>`;
    if (p.highlight) html = `<mark class="${p.highlight.color}">${html}</mark>`;
    return html;
  }).join('');
  const content = (key: RowKey) => {
    const node = o.doc.content(nodeOf(key));
    const check = node.todo || node.done ? `<input type="checkbox" disabled${node.done ? ' checked' : ''} aria-label="${node.done ? 'Выполнено' : 'Не выполнено'}">` : '';
    return { html:`${check}<span class="label">${inline(node.text) || 'Без названия'}</span>`, done:node.done };
  };
  const output: string[] = [];
  const closing: string[] = [];
  for (const entry of entries) {
    while (closing.length > entry.depth) output.push(closing.pop()!);
    const { html, done } = content(entry.key);
    const classes = done ? 'done' : '';
    if (entry.branch) {
      output.push(`<li><details id="${entry.anchor}"${entry.open ? ' open' : ''}><summary class="${classes}">${html}</summary><ul class="children${entry.depth >= 6 ? ' deep' : ''}" style="--step:${Math.max(0,20-entry.depth*3)}px">`);
      closing.push('</ul></details></li>');
    } else output.push(`<li id="${entry.anchor}" class="leaf ${classes}">${html}</li>`);
  }
  while (closing.length) output.push(closing.pop()!);
  const heading = top ? content(top) : { html:escape(title), done:false };
  const html = `<!doctype html>\n<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escape(title)}</title><style>${style}</style></head><body><main><header id="branch"><h1 class="${heading.done ? 'done' : ''}">${heading.html}</h1></header><ul class="tree">${output.join('')}</ul></main><script>${script}</script></body></html>`;
  const filename = (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').slice(0,100) || 'Listik') + '.html';
  return { html, filename };
}

export function downloadBranchHtml(o: Outliner): void {
  o.settleTitle();
  const { html, filename } = exportBranchHtml(o);
  const url = URL.createObjectURL(new Blob([html], { type:'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try { link.click(); } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
