// The served build (#126): which commit of Signal is running, and how it stands against main.
// On 2026-10-29 the checkout Signal serves from was switched off main by another session, and
// Signal quietly served a build without #106-#108. This is what says so.

/** What signald is running: its checkout's branch and commit, read once at start. */
export interface ServedBuild {
  /** The checkout signald runs from: the repo root above `apps/signald`. */
  root: string;
  /** The branch checked out when signald started; null when HEAD was detached. */
  branch: string | null;
  /** The commit signald started on, in full. */
  commit: string;
  subject: string;
  /** The branch the build is measured against: `main`. */
  base: string;
  /** `origin/<base>`'s commit at the last read; null when there's no such ref. */
  baseCommit: string | null;
  /** Commits on `origin/<base>` the build lacks; null when there's no `origin/<base>`. */
  behind: number | null;
  /** Commits in the build that `origin/<base>` lacks. */
  ahead: number | null;
  /** The issue or PR numbers of the commits it's behind by, ascending (`(#106)` → 106). */
  missing: number[];
}

/** Whether Signal should say it's out of date: off the base branch, or behind it. */
export function buildIsStale(build: ServedBuild | null): boolean {
  if (!build) return false;
  return build.branch !== build.base || (build.behind ?? 0) > 0;
}

/** How many missing numbers a notice names before it counts the rest. */
const NAMED = 4;

/**
 * The notice, in parts, or null when the build is current: e.g. `serving request-resolution`,
 * `5 behind main`, `restart from main for #106 #107 #108`.
 */
export function buildNotice(build: ServedBuild | null): string[] | null {
  if (!build || !buildIsStale(build)) return null;
  const parts = [`serving ${build.branch ?? `detached ${build.commit.slice(0, 7)}`}`];
  if (build.behind) parts.push(`${build.behind} behind ${build.base}`);
  else if (build.behind === 0 && build.ahead) parts.push(`${build.ahead} ahead of ${build.base}`);
  // The newest few by number; the rest are counted.
  const named = build.missing.slice(-NAMED).map((n) => `#${n}`);
  const more = build.missing.length - named.length;
  parts.push(
    `restart from ${build.base}` +
      (named.length > 0 ? ` for ${more > 0 ? `${more} more and ` : ''}${named.join(' ')}` : ''),
  );
  return parts;
}
