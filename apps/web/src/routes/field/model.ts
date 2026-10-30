import type { CiRun, Snapshot } from '@signal/shared';
import { depthForDays, sizeForOpen, type PaneDepth, type PaneSize } from '../../ui/encodings';
import { stalls } from './epicRuns';
import { readyByProject } from './pulls';

/** Each size's box in px. Keep in step with `.pane[data-size]` in ui/Pane.css. */
export const PANE_PX: Record<PaneSize, { w: number; h: number }> = {
  xs: { w: 132, h: 76 },
  s: { w: 184, h: 132 },
  m: { w: 236, h: 164 },
  l: { w: 320, h: 220 },
  xl: { w: 430, h: 300 },
};

/** One project as the Field draws it. */
export interface FieldProject {
  id: string;
  name: string;
  /** Its page on GitHub; the project shell's header links to it. Its pane opens the shell. */
  href: string | null;
  open: number;
  /** Open issues labelled `needs-decision`, and epic runs a failure has paused (#167). */
  needs: number;
  /** Open PRs ready for review (#78): its pane's badge. */
  review: number;
  branch: string | null;
  ci: CiRun | null;
  weekly: number[];
  lastSubject: string | null;
  /** The latest of the last commit, session activity and note; null if never touched. */
  touchedAt: string | null;
  days: number;
  notes: number;
  links: string[];
  size: PaneSize;
  depth: PaneDepth;
}

const DAY = 86_400_000;

const latest = (...isos: (string | null | undefined)[]): string | null =>
  isos.reduce<string | null>((a, b) => (b && (!a || b > a) ? b : a), null);

/** The Field's projects, ranked busiest first, then most recently touched. */
export function fieldProjects(state: Snapshot, now = Date.now()): FieldProject[] {
  const visible = Object.values(state.projects).filter((p) => !p.hidden);
  const open = new Map<string, number>();
  const needs = new Map<string, number>();
  for (const issue of Object.values(state.issues)) {
    if (issue.state !== 'open') continue;
    open.set(issue.projectId, (open.get(issue.projectId) ?? 0) + 1);
    if (issue.labels.includes('needs-decision'))
      needs.set(issue.projectId, (needs.get(issue.projectId) ?? 0) + 1);
  }
  for (const s of stalls(state, now)) needs.set(s.projectId, (needs.get(s.projectId) ?? 0) + 1);
  const review = readyByProject(state);
  const touched = new Map<string, string>();
  const bump = (id: string | null, at: string) => {
    if (id) touched.set(id, latest(touched.get(id), at)!);
  };
  for (const s of Object.values(state.sessions)) bump(s.projectId, s.seenAt);
  const notes = new Map<string, number>();
  for (const n of Object.values(state.notes)) {
    bump(n.projectId, n.mtime);
    if (n.projectId) notes.set(n.projectId, (notes.get(n.projectId) ?? 0) + 1);
  }

  const max = Math.max(0, ...visible.map((p) => open.get(p.id) ?? 0));
  return visible
    .map((p): FieldProject => {
      const git = state.git[p.id];
      const touchedAt = latest(git?.lastCommitAt, touched.get(p.id));
      const days = touchedAt ? Math.max(0, (now - Date.parse(touchedAt)) / DAY) : Infinity;
      const n = open.get(p.id) ?? 0;
      return {
        id: p.id,
        name: p.name,
        href: webUrl(p.remote),
        open: n,
        needs: needs.get(p.id) ?? 0,
        review: review.get(p.id) ?? 0,
        branch: git?.branch ?? null,
        ci: state.ci[p.id]?.[0] ?? null,
        weekly: git?.weekly ?? [],
        lastSubject: git?.lastCommitSubject ?? null,
        touchedAt,
        days,
        notes: notes.get(p.id) ?? 0,
        links: p.links.filter((id) => state.projects[id] && !state.projects[id].hidden),
        size: sizeForOpen(n, max),
        depth: depthForDays(days),
      };
    })
    .sort((a, b) => b.open - a.open || a.days - b.days || a.name.localeCompare(b.name));
}

/** A remote as a page: `https://…/x.git` and `git@host:owner/x.git` both become `https://host/owner/x`. */
export function webUrl(remote: string | null): string | null {
  if (!remote) return null;
  const ssh = /^git@([^:]+):(.+?)(\.git)?$/.exec(remote);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return /^https?:\/\//.test(remote) ? remote.replace(/\.git$/, '') : null;
}

/** "now", "40m", "8h", "3 days": how long since the last touch. */
export function age(days: number): string {
  if (!Number.isFinite(days)) return 'untouched';
  const minutes = days * 1440;
  if (minutes < 5) return 'now';
  if (minutes < 60) return `${Math.round(minutes)}m`;
  if (days < 1) return `${Math.round(minutes / 60)}h`;
  const d = Math.floor(days);
  return d === 1 ? '1 day' : `${d} days`;
}

/** The latest CI run as a glyph and a word, so its state never rests on color alone. */
export function ciLabel(
  run: CiRun | null,
): { text: string; tone: 'live' | 'attention' | 'muted' } | null {
  if (!run) return null;
  if (run.status !== 'completed') return { text: 'ci …', tone: 'muted' };
  if (run.conclusion === 'success') return { text: 'ci ✓', tone: 'live' };
  if (run.conclusion === 'failure' || run.conclusion === 'timed_out')
    return { text: 'ci ✗', tone: 'attention' };
  return { text: `ci ${run.conclusion ?? '?'}`, tone: 'muted' };
}
