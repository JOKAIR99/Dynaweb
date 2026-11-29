import { describe, expect, it } from 'vitest';
import { applyCommand } from '../src/model/commands';
import type { Command } from '../src/model/commands';
import { createSequentialIds } from '../src/model/ids';
import type { Project } from '../src/model/schema';
import { siteFiles } from '../src/editor/exportSite';
import { buildZip, crc32 } from '../src/export/zip';
import { sampleProject } from './helpers';

const ids = createSequentialIds(9900);
function run(p: Project, cmd: Command): Project {
  const r = applyCommand(p, cmd, ids);
  if (!r.ok) throw new Error(r.error);
  return r.project;
}

describe('pages', () => {
  it('adds pages with unique, accent-free slugs and keeps the shared navigation', () => {
    let p = run(sampleProject(), { kind: 'addPage', title: 'Notre Équipe' });
    p = run(p, { kind: 'addPage', title: 'Notre équipe' });
    expect(p.pages.map((x) => x.slug)).toEqual(['', 'notre-equipe', 'notre-equipe-2']);
    const nav = (pg: Project['pages'][number]) => pg.sections.find((s) => s.type === 'navigation')!;
    expect(nav(p.pages[1]).content.heading).toBe(nav(p.pages[0]).content.heading);
    expect(nav(p.pages[1]).id).not.toBe(nav(p.pages[0]).id);
  });

  it('renames a page and its slug, but the home page keeps its address', () => {
    let p = run(sampleProject(), { kind: 'addPage', title: 'Menu' });
    p = run(p, { kind: 'renamePage', pageId: p.pages[1].id, title: 'La carte' });
    p = run(p, { kind: 'renamePage', pageId: p.pages[0].id, title: 'Accueil' });
    expect(p.pages.map((x) => [x.title, x.slug])).toEqual([['Accueil', ''], ['La carte', 'la-carte']]);
  });

  it('removes a page but never the home page', () => {
    const p = run(sampleProject(), { kind: 'addPage', title: 'Contact' });
    expect(run(p, { kind: 'removePage', pageId: p.pages[1].id }).pages).toHaveLength(1);
    expect(applyCommand(p, { kind: 'removePage', pageId: p.pages[0].id }, ids).ok).toBe(false);
  });
});

describe('multi-page export', () => {
  it('writes one file per page with working links between pages', () => {
    const p = run(sampleProject(), { kind: 'addPage', title: 'Contact' });
    const files = siteFiles(p, '');
    expect(files.map((f) => f.path)).toEqual(['index.html', 'contact/index.html']);
    expect(files[0].data).toContain('href="contact/"');
    expect(files[1].data).toContain('href="../"');
  });
});

describe('zip writer', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('writes a valid archive with each file stored once', () => {
    const zip = buildZip([{ path: 'index.html', data: '<p>home</p>' }, { path: 'contact/index.html', data: 'é' }]);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const text = new TextDecoder().decode(zip);
    expect(text).toContain('contact/index.html');
    expect(text).toContain('<p>home</p>');
  });

  it('refuses paths that would escape the archive', () => {
    expect(() => buildZip([{ path: '../evil.html', data: 'x' }])).toThrow(/Unsafe path/);
  });
});
