import runtimeJs from '../runtime/engine.js?raw';
import type { Project } from '../model/schema';
import { renderPage } from '../render/html';
import { buildZip } from '../export/zip';
import type { ZipEntry } from '../export/zip';

export function exportHtml(project: Project): string {
  return renderPage(project, { mode: 'export', runtimeJs });
}

/** One file per page: the home page is index.html, every other page is <slug>/index.html. */
export function siteFiles(project: Project, js: string = runtimeJs): ZipEntry[] {
  return project.pages.map((page) => ({
    path: page.slug ? `${page.slug}/index.html` : 'index.html',
    data: renderPage(project, { pageId: page.id, mode: 'export', runtimeJs: js }),
  }));
}

/** The whole multi-page site as one ZIP archive. */
export function exportSiteZip(project: Project): Uint8Array {
  return buildZip(siteFiles(project));
}

export function download(filename: string, content: string | Uint8Array, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'site';
