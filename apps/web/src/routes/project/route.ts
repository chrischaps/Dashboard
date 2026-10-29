/**
 * The project shell's URLs: `/p/<project id>/<tab>`, plus `?issue=N` while Issue focus is
 * open. A project id is `owner/repo` (or a folder name for a repo with no remote), so it keeps
 * its slash: `/p/chrischaps/dashboard/issues`. Each segment is URI-encoded on the way out and
 * decoded on the way in. The tab always comes last, so every link names one.
 */

/** The tabs, in the order the shell shows them (DESIGN.md §4). */
export const PROJECT_TAB_KEYS = [
  'board',
  'issues',
  'sessions',
  'vault',
  'worktrees',
  'ci',
] as const;
export type ProjectTabKey = (typeof PROJECT_TAB_KEYS)[number];
export const DEFAULT_TAB: ProjectTabKey = 'board';

/** The search param that names the focused issue (#17). */
export const ISSUE_PARAM = 'issue';

/** The search param that names the PR in PR focus (#79), opened from a Review card (#78). */
export const PR_PARAM = 'pr';

/** Where the shell lives under the root; `router.tsx` registers `${PROJECT_ROOT}/*`. */
export const PROJECT_ROOT = 'p';

export const isTabKey = (s: string): s is ProjectTabKey =>
  (PROJECT_TAB_KEYS as readonly string[]).includes(s);

/**
 * A project's page: `/p/owner/repo/board`, with an issue in focus `…/issues?issue=557`, or
 * with a PR in PR focus `…/board?pr=82`.
 */
export function projectPath(
  projectId: string,
  tab: ProjectTabKey = DEFAULT_TAB,
  opts: { issue?: number | null; pr?: number | null } = {},
): string {
  const id = projectId.split('/').map(encodeURIComponent).join('/');
  const params = [
    opts.issue != null ? `${ISSUE_PARAM}=${opts.issue}` : null,
    opts.pr != null ? `${PR_PARAM}=${opts.pr}` : null,
  ].filter(Boolean);
  const query = params.length ? `?${params.join('&')}` : '';
  return `/${PROJECT_ROOT}/${id}/${tab}${query}`;
}

export interface ProjectRoute {
  projectId: string;
  tab: ProjectTabKey;
  /** False when the URL should be rewritten to `projectPath(projectId, tab)` (no tab, stray slashes). */
  canonical: boolean;
}

/**
 * Reads the part of the path after `/p/`. The last segment is the tab when it names one and
 * something is left for the id; otherwise the whole path is the id and the tab is Board.
 * `find` returns the stored id a spelling names (GitHub ignores case, so `TheCapitol` finds
 * `thecapitol`), or undefined. It breaks the one tie, `/p/owner/board` is project `owner/board`
 * when `owner` isn't a project and `owner/board` is, and a spelling that differs from the
 * stored id isn't canonical, so the URL settles on it.
 */
export function parseProjectPath(
  splat: string | undefined,
  find?: (projectId: string) => string | undefined,
): ProjectRoute | null {
  const raw = (splat ?? '').split('/').filter(Boolean);
  let segments: string[];
  try {
    segments = raw.map(decodeURIComponent);
  } catch {
    return null; // a malformed escape
  }
  if (segments.length === 0) return null;

  const last = segments[segments.length - 1]!;
  const whole = segments.join('/');
  if (segments.length > 1 && isTabKey(last)) {
    const spelled = segments.slice(0, -1).join('/');
    const found = find?.(spelled);
    if (find && found === undefined) {
      const asWhole = find(whole);
      if (asWhole !== undefined) return { projectId: asWhole, tab: DEFAULT_TAB, canonical: false };
    }
    const projectId = found ?? spelled;
    return { projectId, tab: last, canonical: splat === raw.join('/') && projectId === spelled };
  }
  return { projectId: find?.(whole) ?? whole, tab: DEFAULT_TAB, canonical: false };
}

/** `?issue=557` (or `?pr=82`) → 557; anything that isn't a positive whole number → null. */
export function parseIssueParam(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n > 0 && Number.isSafeInteger(n) ? n : null;
}
