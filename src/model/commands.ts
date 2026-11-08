import { ELEMENT_KEY, projectSchema } from './schema';
import type {
  Animation, AnimationType, ElementAnimation, Page, Project, ProjectMeta, RevealSettings, Section, SectionContent, SectionStyle, SectionType, Theme,
} from './schema';
import { DEFAULT_REVEAL, createAnimation, createSection } from './defaults';
import type { IdGenerator } from './ids';

/**
 * Every edit to a project is a Command. The editor UI, and later the AI
 * assistant, only ever produce Commands; `applyCommand` is the single
 * deterministic place that changes a project. Results are validated against
 * the schema, so an invalid command can never corrupt a project.
 */
export type Command =
  | { kind: 'renameProject'; name: string }
  /** Adds a page with navigation, hero and footer copied from the first page's style. */
  | { kind: 'addPage'; title: string }
  | { kind: 'renamePage'; pageId: string; title: string }
  | { kind: 'removePage'; pageId: string }
  | { kind: 'updateMeta'; patch: Partial<ProjectMeta> }
  | { kind: 'addSection'; pageId: string; sectionType: SectionType; index?: number }
  | { kind: 'removeSection'; pageId: string; sectionId: string }
  | { kind: 'duplicateSection'; pageId: string; sectionId: string }
  | { kind: 'moveSection'; pageId: string; sectionId: string; toIndex: number }
  | { kind: 'renameSection'; pageId: string; sectionId: string; name: string }
  | { kind: 'updateContent'; pageId: string; sectionId: string; patch: Partial<SectionContent> }
  | { kind: 'updateItem'; pageId: string; sectionId: string; itemId: string; patch: { title?: string; text?: string; imageUrl?: string } }
  | { kind: 'addItem'; pageId: string; sectionId: string }
  | { kind: 'removeItem'; pageId: string; sectionId: string; itemId: string }
  | { kind: 'updateStyle'; pageId: string; sectionId: string; patch: Partial<SectionStyle> }
  | { kind: 'addAnimation'; pageId: string; sectionId: string; animationType: AnimationType }
  | { kind: 'removeAnimation'; pageId: string; sectionId: string; animationId: string }
  /** Adds, updates (settings merged) or, with `remove`, deletes the reveal on one element. */
  | { kind: 'setElementAnimation'; pageId: string; sectionId: string; element: string; enabled?: boolean; settings?: Partial<RevealSettings>; remove?: boolean }
  | { kind: 'updateAnimation'; pageId: string; sectionId: string; animationId: string; enabled?: boolean; settings?: Record<string, unknown> }
  | { kind: 'updateTheme'; patch: Partial<Omit<Theme, 'colors' | 'fonts'>> & { colors?: Partial<Theme['colors']>; fonts?: Partial<Theme['fonts']> } }
  | { kind: 'replaceTheme'; theme: Theme };

export type CommandResult = { ok: true; project: Project } | { ok: false; error: string };

class CommandError extends Error {}

function fail(message: string): never {
  throw new CommandError(message);
}

function mapPage(project: Project, pageId: string, fn: (page: Page) => Page): Project {
  if (!project.pages.some((p) => p.id === pageId)) fail(`page not found: ${pageId}`);
  return { ...project, pages: project.pages.map((p) => (p.id === pageId ? fn(p) : p)) };
}

function mapSection(project: Project, pageId: string, sectionId: string, fn: (s: Section) => Section): Project {
  return mapPage(project, pageId, (page) => {
    if (!page.sections.some((s) => s.id === sectionId)) fail(`section not found: ${sectionId}`);
    return { ...page, sections: page.sections.map((s) => (s.id === sectionId ? fn(s) : s)) };
  });
}

/** Horizontal scroll and parallax both own the section's scroll transform; they cannot coexist. */
const EXCLUSIVE: Record<AnimationType, AnimationType[]> = { parallax: ['horizontal'], horizontal: ['parallax'], reveal: [] };

function reIdSection(section: Section, ids: IdGenerator): Section {
  const itemIds = new Map(section.content.items.map((i) => [i.id, ids('item')]));
  const rekey = (element: string) => (element.startsWith('item:') ? `item:${itemIds.get(element.slice(5)) ?? element.slice(5)}` : element);
  return {
    ...section,
    id: ids('sec'),
    name: `${section.name} copy`,
    content: { ...section.content, items: section.content.items.map((i) => ({ ...i, id: itemIds.get(i.id) as string })) },
    elementAnimations: section.elementAnimations.map((e) => ({ ...e, id: ids('anim'), element: rekey(e.element) })),
    animations: section.animations.map((a) => {
      const copy = { ...a, id: ids('anim') } as Animation;
      if (copy.type === 'parallax') {
        return { ...copy, settings: { ...copy.settings, layers: copy.settings.layers.map((l) => ({ ...l, id: ids('layer') })) } };
      }
      return copy;
    }),
  };
}

/** URL-safe page slug from a title. */
export function slugify(title: string): string {
  return title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'page';
}

function uniqueSlug(project: Project, wanted: string): string {
  const taken = new Set(project.pages.map((p) => p.slug));
  if (!taken.has(wanted)) return wanted;
  let n = 2;
  while (taken.has(`${wanted}-${n}`)) n++;
  return `${wanted}-${n}`;
}

function reduce(project: Project, cmd: Command, ids: IdGenerator): Project {
  switch (cmd.kind) {
    case 'addPage': {
      const slug = uniqueSlug(project, slugify(cmd.title));
      const sections = (['navigation', 'hero', 'footer'] as const).map((type) => {
        const copy = project.pages[0].sections.find((s) => s.type === type);
        const fresh = createSection(type, ids);
        // Keep the site's navigation and footer content so every page looks like one site.
        return copy && type !== 'hero' ? { ...reIdSection(copy, ids), name: copy.name } : fresh;
      });
      return { ...project, pages: [...project.pages, { id: ids('page'), slug, title: cmd.title, sections }] };
    }

    case 'renamePage':
      return mapPage(project, cmd.pageId, (page) => ({
        ...page,
        title: cmd.title,
        // The home page keeps the empty slug; other pages follow their title.
        slug: page.slug === '' ? '' : uniqueSlug({ ...project, pages: project.pages.filter((p) => p.id !== page.id) }, slugify(cmd.title)),
      }));

    case 'removePage': {
      const target = project.pages.find((p) => p.id === cmd.pageId);
      if (!target) fail(`page not found: ${cmd.pageId}`);
      if (target.slug === '') fail('the home page cannot be removed');
      return { ...project, pages: project.pages.filter((p) => p.id !== cmd.pageId) };
    }

    case 'renameProject':
      return { ...project, name: cmd.name };

    case 'updateMeta': {
      const meta = { ...project.meta, ...cmd.patch };
      // Keep the primary language first in the language list.
      const languages = [meta.language, ...meta.languages.filter((l) => l !== meta.language)];
      return { ...project, meta: { ...meta, languages } };
    }

    case 'addSection':
      return mapPage(project, cmd.pageId, (page) => {
        const sections = [...page.sections];
        const at = cmd.index === undefined ? sections.length : Math.max(0, Math.min(cmd.index, sections.length));
        sections.splice(at, 0, createSection(cmd.sectionType, ids));
        return { ...page, sections };
      });

    case 'removeSection':
      return mapPage(project, cmd.pageId, (page) => {
        if (!page.sections.some((s) => s.id === cmd.sectionId)) fail(`section not found: ${cmd.sectionId}`);
        return { ...page, sections: page.sections.filter((s) => s.id !== cmd.sectionId) };
      });

    case 'duplicateSection':
      return mapPage(project, cmd.pageId, (page) => {
        const index = page.sections.findIndex((s) => s.id === cmd.sectionId);
        if (index < 0) fail(`section not found: ${cmd.sectionId}`);
        const sections = [...page.sections];
        sections.splice(index + 1, 0, reIdSection(page.sections[index], ids));
        return { ...page, sections };
      });

    case 'moveSection':
      return mapPage(project, cmd.pageId, (page) => {
        const from = page.sections.findIndex((s) => s.id === cmd.sectionId);
        if (from < 0) fail(`section not found: ${cmd.sectionId}`);
        const to = Math.max(0, Math.min(cmd.toIndex, page.sections.length - 1));
        const sections = [...page.sections];
        const [moved] = sections.splice(from, 1);
        sections.splice(to, 0, moved);
        return { ...page, sections };
      });

    case 'renameSection':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => ({ ...s, name: cmd.name }));

    case 'updateContent':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => ({ ...s, content: { ...s.content, ...cmd.patch } }));

    case 'updateItem':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => {
        if (!s.content.items.some((i) => i.id === cmd.itemId)) fail(`item not found: ${cmd.itemId}`);
        return { ...s, content: { ...s.content, items: s.content.items.map((i) => (i.id === cmd.itemId ? { ...i, ...cmd.patch } : i)) } };
      });

    case 'addItem':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => ({
        ...s,
        content: { ...s.content, items: [...s.content.items, { id: ids('item'), title: '[New item]', text: '', imageUrl: '' }] },
      }));

    case 'removeItem':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => ({
        ...s,
        content: { ...s.content, items: s.content.items.filter((i) => i.id !== cmd.itemId) },
        // An item's own animation goes with it.
        elementAnimations: s.elementAnimations.filter((e) => e.element !== `item:${cmd.itemId}`),
      }));

    case 'updateStyle':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => ({ ...s, style: { ...s.style, ...cmd.patch } }));

    case 'addAnimation':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => {
        if (s.animations.some((a) => a.type === cmd.animationType)) fail(`section already has a ${cmd.animationType} animation`);
        const clash = s.animations.find((a) => EXCLUSIVE[cmd.animationType].includes(a.type));
        if (clash) fail(`${cmd.animationType} cannot be combined with ${clash.type} on the same section`);
        return { ...s, animations: [...s.animations, createAnimation(cmd.animationType, ids)] };
      });

    case 'setElementAnimation':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => {
        if (!ELEMENT_KEY.test(cmd.element)) fail(`unknown element: ${cmd.element}`);
        if (cmd.element.startsWith('item:') && !s.content.items.some((i) => `item:${i.id}` === cmd.element)) fail(`item not found: ${cmd.element}`);
        const existing = s.elementAnimations.find((e) => e.element === cmd.element);
        if (cmd.remove) return { ...s, elementAnimations: s.elementAnimations.filter((e) => e.element !== cmd.element) };
        if (!existing) {
          const created: ElementAnimation = {
            id: ids('anim'), element: cmd.element, enabled: cmd.enabled ?? true,
            settings: { ...DEFAULT_REVEAL, target: 'section', stagger: 0, ...cmd.settings },
          };
          return { ...s, elementAnimations: [...s.elementAnimations, created] };
        }
        return {
          ...s,
          elementAnimations: s.elementAnimations.map((e) => (e.element === cmd.element
            ? { ...e, enabled: cmd.enabled ?? e.enabled, settings: { ...e.settings, ...cmd.settings } }
            : e)),
        };
      });

    case 'removeAnimation':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => ({ ...s, animations: s.animations.filter((a) => a.id !== cmd.animationId) }));

    case 'updateAnimation':
      return mapSection(project, cmd.pageId, cmd.sectionId, (s) => {
        if (!s.animations.some((a) => a.id === cmd.animationId)) fail(`animation not found: ${cmd.animationId}`);
        return {
          ...s,
          animations: s.animations.map((a) =>
            a.id === cmd.animationId
              ? ({ ...a, enabled: cmd.enabled ?? a.enabled, settings: { ...a.settings, ...(cmd.settings ?? {}) } } as Animation)
              : a,
          ),
        };
      });

    case 'updateTheme': {
      const { colors, fonts, ...rest } = cmd.patch;
      const theme = project.theme;
      return { ...project, theme: { ...theme, ...rest, colors: { ...theme.colors, ...colors }, fonts: { ...theme.fonts, ...fonts } } };
    }

    case 'replaceTheme':
      return { ...project, theme: cmd.theme };
  }
}

export function applyCommand(project: Project, cmd: Command, ids: IdGenerator, now: () => string = () => new Date().toISOString()): CommandResult {
  let next: Project;
  try {
    next = reduce(project, cmd, ids);
  } catch (err) {
    if (err instanceof CommandError) return { ok: false, error: err.message };
    throw err;
  }
  const parsed = projectSchema.safeParse({ ...next, updatedAt: now() });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `invalid result at ${issue.path.join('.')}: ${issue.message}` };
  }
  return { ok: true, project: parsed.data };
}
