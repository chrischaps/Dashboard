import { dockedSkills, isRequestWork, skillLabel, type Skill } from '@signal/shared';

/**
 * A `dashboard.icon` word to the glyph the dock draws. Glass draws state with type, not
 * pictures (◇ ● ◆), so icons are glyphs too; an unknown word falls back to the label's
 * first letter in a frame.
 */
const GLYPHS: Record<string, string> = {
  broom: '⌫',
  sweep: '⌫',
  issue: '◇',
  next: '»',
  search: '⌕',
  find: '⌕',
  bug: '✱',
  debug: '✱',
  note: '¶',
  doc: '¶',
  docs: '¶',
  chart: '▤',
  report: '▤',
  clock: '◷',
  time: '◷',
  launch: '↗',
  rocket: '↗',
  review: '✓',
  check: '✓',
  git: '⑂',
  branch: '⑂',
  spark: '✦',
  star: '✦',
  memo: '✎',
  write: '✎',
};

export interface SkillGlyph {
  glyph: string;
  /** True when it's the label's letter, not an icon. */
  monogram: boolean;
}

export function skillGlyph(skill: Skill): SkillGlyph {
  const icon = skill.dashboard?.icon?.toLowerCase();
  const glyph = icon ? GLYPHS[icon] : undefined;
  if (glyph) return { glyph, monogram: false };
  const bare = skillLabel(skill).split(':').pop() ?? '';
  return { glyph: (bare.match(/[a-z0-9]/i)?.[0] ?? '·').toUpperCase(), monogram: true };
}

/** The description's first sentence, for a tooltip or a hint line. */
export function skillGist(skill: Skill, max = 140): string {
  const text = (skill.description ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/** Where a skill comes from, as the dock says it. */
export function skillOrigin(skill: Skill): string {
  if (skill.source === 'repo') return 'this repo';
  if (skill.source === 'plugin') return `plugin · ${skill.name.split(':')[0]}`;
  return 'global';
}

export interface Dock {
  /** Buttons: skills with a `dashboard:` block, then global and repo skills. */
  featured: Skill[];
  /** Plugin skills without a `dashboard:` block, behind "more". */
  more: Skill[];
}

/**
 * What a dock shows: the Field's (`projectId` null) or a project's. The choice of which
 * skills is `dockedSkills` (shared, tested against the registry); this only splits it.
 */
export function dockFor(skills: Record<string, Skill>, projectId: string | null): Dock {
  // Request Work has its own button beside the dock (#107).
  const all = dockedSkills(skills, projectId).filter((s) => !isRequestWork(s));
  const featured = all.filter((s) => s.dashboard || s.source !== 'plugin');
  const more = all.filter((s) => !s.dashboard && s.source === 'plugin');
  return { featured, more };
}
