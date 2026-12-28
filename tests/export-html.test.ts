import { describe, expect, it } from 'vitest';
import { exportBranchHtml } from '../src/view/export-html';
import { VisibleRows } from '../src/model/rows';
import { TextIndex } from '../src/model/search';
import { build } from './helpers';

function source(lines: string[], top: string | null) {
  // Fixture helpers use text as ids; real ids never contain the row-key separator '/'.
  const doc = build(lines.map(line => line.replaceAll('/', '∕')));
  for (const n of doc.nodes.values()) n.text = n.text.replaceAll('∕', '/');
  top = top?.replaceAll('/', '∕') ?? null;
  const rows = new VisibleRows(doc);
  if (top) rows.setTop(top);
  return { doc, rows, text:new TextIndex(doc), zoom:() => top };
}

describe('standalone branch HTML', () => {
  it('exports every descendant, including collapsed and completed nodes, without ancestors or hidden metadata', () => {
    const o = source(['Ancestor', '  Project', '    Closed [+]', '      Deep', '        Last', '    Complete', 'Outside'], 'Project');
    o.doc.get('Complete').done = true;
    o.doc.get('Complete').todo = true;
    o.doc.get('Closed').note = 'HIDDEN_NOTE';
    o.rows.setHideDone(true);
    o.rows.setFilter({ keep:new Set(['Closed']), open:new Set(), shut:new Set() });
    const { html, filename } = exportBranchHtml(o);
    expect(filename).toBe('Project.html');
    expect(html).toContain('<title>Project</title>');
    expect(html).toContain('<details id="node-0">');
    expect(html).toContain('Last');
    expect(html).toContain('Complete');
    expect(html).toContain('disabled checked');
    for (const outside of ['Ancestor', 'Outside', 'HIDDEN_NOTE', 'contenteditable']) expect(html).not.toContain(outside);
  });

  it('retains rich formatting and links only to targets included in the exported branch', () => {
    const o = source(['Outside', 'Project', '  **Bold** *Italic* ==g:Highlight== [[Inside]] [[Outside]] [Website](https://example.com)', '  Inside'], 'Project');
    const { html } = exportBranchHtml(o);
    expect(html).toContain('.md-marker { color:var(--faint); font-weight:400; font-style:normal }');
    expect(html).toContain('<span class="md-marker">**</span><strong>Bold</strong><span class="md-marker">**</span>');
    expect(html).toContain('<span class="md-marker">*</span><em>Italic</em><span class="md-marker">*</span>');
    expect(html).toContain('<span class="md-marker">==g:</span><mark class="g">Highlight</mark><span class="md-marker">==</span>');
    expect(html).toContain('<a href="#node-1">Inside</a>');
    expect(html).not.toContain('[[Inside]]');
    expect(html).not.toContain('[Website](https://example.com)');
    expect(html).not.toMatch(/<a[^>]*>Outside<\/a>/);
    expect(html).toContain('href="https://example.com"');
  });

  it('escapes hostile text and filenames instead of embedding executable node contents', () => {
    const o = source(['<script>alert("title")</script>', '  </script><img src=x onerror=alert(1)>'], '<script>alert("title")</script>');
    const { html, filename } = exportBranchHtml(o);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>alert');
    expect(filename).not.toMatch(/[<>:"/\\|?*]/);
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html).toContain("default-src 'none'");
  });

  it('includes mirrors and terminates cyclic mirror references', () => {
    const o = source(['Source', '  Child', '  Loop', 'Project', '  Mirror'], 'Project');
    o.doc.apply({ t:'setMirror', id:'Loop', from:null, to:'Source' });
    o.doc.apply({ t:'setMirror', id:'Mirror', from:null, to:'Source' });
    const { html } = exportBranchHtml(o);
    expect(html).toContain('Child');
    expect(html.match(/id="node-/g)?.length).toBe(3);
  });

  it('exports the whole document on Home and handles a leaf as the selected root', () => {
    const o = source(['First', '  Child', 'Second'], null);
    expect(exportBranchHtml(o).html).toContain('Second');
    expect(exportBranchHtml({ ...o, zoom:() => 'Child' }).html).not.toContain('Second');
    expect(exportBranchHtml({ ...o, zoom:() => 'Child' }).filename).toBe('Child.html');
  });

  it('does not truncate a very deep branch', () => {
    const lines = Array.from({ length:1200 }, (_, i) => '  '.repeat(i) + `Depth ${i}`);
    const { html } = exportBranchHtml(source(lines, 'Depth 0'));
    expect(html).toContain('Depth 1199');
    expect(html.match(/id="node-/g)?.length).toBe(1199);
  });
});
