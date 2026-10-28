import { issueKey, type Session, type Snapshot } from '@signal/shared';

// The Sessions tab (#16), and what the Worktrees tab shares with it: an issue's state as a
// word and a tone, and bytes as a size people read.

export type Tone = 'live' | 'attention' | 'signal' | 'muted';

export interface IssueStatus {
  n: number;
  /** `open`, `claimed`, `decide`, `closed`, or `unknown` before GitHub has reported. */
  text: string;
  tone: Tone;
  title: string | null;
  /** True when it's closed only because GitHub's full list of open issues doesn't have it. */
  inferred: boolean;
}

/**
 * Where an issue stands. The snapshot holds every open issue and those closed lately (#7); an
 * issue it lacks is closed, as long as GitHub has reported this project at all.
 */
export function issueStatus(
  state: Snapshot,
  projectId: string,
  n: number | null,
): IssueStatus | null {
  if (n === null) return null;
  const issue = state.issues[issueKey(projectId, n)];
  if (!issue) {
    const reported = Object.values(state.issues).some((i) => i.projectId === projectId);
    return reported
      ? { n, text: 'closed', tone: 'muted', title: null, inferred: true }
      : { n, text: 'unknown', tone: 'muted', title: null, inferred: false };
  }
  const base = { n, title: issue.title, inferred: false };
  if (issue.state === 'closed') return { ...base, text: 'closed', tone: 'muted' };
  if (issue.labels.includes('needs-decision'))
    return { ...base, text: 'decide', tone: 'attention' };
  if (issue.claimedBy) return { ...base, text: 'claimed', tone: 'signal' };
  return { ...base, text: 'open', tone: 'signal' };
}

/** 1.2 GB, 340 MB, 12 KB: binary units, one decimal from GB up. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${u >= 3 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

/** A session's state as a glyph and a word, so it never rests on color alone. */
export const SESSION_STATUS: Record<Session['status'], { glyph: string; tone: Tone }> = {
  working: { glyph: '●', tone: 'live' },
  waiting: { glyph: '◆', tone: 'attention' },
  idle: { glyph: '○', tone: 'muted' },
  done: { glyph: '✓', tone: 'muted' },
  failed: { glyph: '✗', tone: 'attention' },
};

const ORDER: Session['status'][] = ['waiting', 'working', 'idle', 'failed', 'done'];

export interface SessionRow {
  session: Session;
  issue: IssueStatus | null;
  /** The folder it runs in, last segment: `TheCapitol-216`, `m2-16-tabs-a456da`. */
  where: string;
  /** Idle on an issue that's closed: what Sweep (§9) would offer to stop. */
  stale: boolean;
}

export interface SessionsView {
  rows: SessionRow[];
  rssBytes: number;
  /** RAM held by the stale ones. */
  staleBytes: number;
  stale: number;
}

/** This project's sessions: waiting for you first, then working, then idle; newest first within. */
export function sessionsView(state: Snapshot, projectId: string): SessionsView {
  const rows = Object.values(state.sessions)
    .filter((s) => s.projectId === projectId)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.startedAt.localeCompare(a.startedAt),
    )
    .map((session): SessionRow => {
      const issue = issueStatus(state, projectId, session.issueN);
      return {
        session,
        issue,
        where: lastSegment(session.cwd),
        stale: session.status === 'idle' && issue?.text === 'closed',
      };
    });
  const sum = (xs: SessionRow[]) => xs.reduce((t, r) => t + r.session.rssBytes, 0);
  const stale = rows.filter((r) => r.stale);
  return { rows, rssBytes: sum(rows), staleBytes: sum(stale), stale: stale.length };
}

export const lastSegment = (path: string): string =>
  path.replaceAll('\\', '/').replace(/\/+$/, '').split('/').at(-1) ?? path;

/** Days since an ISO time, for `age()`; Infinity when there's none. */
export const daysSince = (iso: string | null, now: number): number =>
  iso ? (now - Date.parse(iso)) / 86_400_000 : Infinity;
