import type { Snapshot } from './events.ts';
import { stalls } from './field/epicRuns.ts';
import { reviewQueue } from './field/pulls.ts';

// Telling a phone when something needs you (#250, DESIGN.md §5). The selector here is the one
// truth about what's alertable: signald reads it to decide when to push, and the /alerts page
// reads it to list what's waiting. What it returns stays on the machine. What crosses to the
// phone is an `AlertPayload`, which holds counts only.

export const ALERT_KINDS = ['waiting', 'review', 'failed', 'stalled'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/** Quiet by default: a phone that turns alerts on hears only about sessions waiting on it. */
export const DEFAULT_ALERT_KINDS: readonly AlertKind[] = ['waiting'];

export const ALERTS_PATH = '/api/alerts';
export const ALERTS_SUBSCRIBE_PATH = '/api/alerts/subscribe';
export const ALERTS_UNSUBSCRIBE_PATH = '/api/alerts/unsubscribe';
export const ALERTS_KINDS_PATH = '/api/alerts/kinds';
export const ALERTS_DISMISS_PATH = '/api/alerts/dismiss';
export const ALERTS_TEST_PATH = '/api/alerts/test';

/** Where an alert lands: the page that lists what's waiting, or goes straight to a lone item. */
export const ALERTS_PAGE_PATH = '/alerts';

/** A failure older than this isn't news, for instance in a repo Signal has just started reading. */
export const ALERT_FAILURE_WINDOW_MS = 24 * 60 * 60_000;

/** The conclusions of a CI run that mean it failed, and not that someone cancelled it. */
const CI_FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

/** One thing that may need you. All of it stays on the machine: it's never in a push. */
export interface AlertItem {
  /** Stable for one occurrence: a new commit, or a later failure, is a new key. */
  key: string;
  kind: AlertKind;
  projectId: string | null;
  projectName: string | null;
  /** The issue or PR it's about, when there's one. */
  n: number | null;
  title: string;
  /** When it began, as well as anyone knows. */
  since: string;
  /** A GitHub page, for a CI run. */
  url?: string;
}

/**
 * Everything alertable now, in kind order then oldest first. A hidden project's items don't
 * count, as they don't on the Field (#154).
 */
export function alertItems(state: Snapshot, now = Date.now()): AlertItem[] {
  const shown = (projectId: string | null) => !projectId || !state.projects[projectId]?.hidden;
  const nameOf = (projectId: string | null) =>
    (projectId && state.projects[projectId]?.name) || null;
  const recent = (at: string | null) =>
    at !== null && now - Date.parse(at) <= ALERT_FAILURE_WINDOW_MS;

  const items: AlertItem[] = [];

  for (const s of Object.values(state.sessions)) {
    if (s.status !== 'waiting' || !shown(s.projectId)) continue;
    items.push({
      key: `waiting:${s.sessionId}`,
      kind: 'waiting',
      projectId: s.projectId,
      projectName: nameOf(s.projectId),
      n: s.issueN,
      title: s.name,
      since: s.startedAt,
    });
  }

  for (const p of reviewQueue(state, now).ready) {
    items.push({
      // By commit: new work on a PR is worth another look, the same commit going grey and green
      // again isn't.
      key: `review:${p.key}@${p.pr.headSha}`,
      kind: 'review',
      projectId: p.pr.projectId,
      projectName: p.projectName,
      n: p.pr.n,
      title: p.pr.title,
      since: p.pr.updatedAt,
    });
  }

  for (const [projectId, runs] of Object.entries(state.ci)) {
    if (!shown(projectId) || !state.projects[projectId]) continue;
    // The newest finished run of each workflow is its last word: a green one answers a red one.
    const last = new Map<string, (typeof runs)[number]>();
    for (const run of runs) {
      if (run.status !== 'completed') continue;
      const seen = last.get(run.workflow);
      if (!seen || run.createdAt > seen.createdAt) last.set(run.workflow, run);
    }
    for (const run of last.values()) {
      if (!CI_FAILED.has(run.conclusion ?? '') || !recent(run.updatedAt)) continue;
      items.push({
        key: `failed:ci:${projectId}:${run.id}`,
        kind: 'failed',
        projectId,
        projectName: nameOf(projectId),
        n: null,
        title: `${run.workflow} #${run.runNumber}`,
        since: run.updatedAt,
        url: run.url,
      });
    }
  }

  // An agent or a skill Signal ran. A later run on the same issue is the answer to this one.
  const runs = Object.values(state.runs);
  for (const run of runs) {
    if (run.status !== 'failed' || run.kind === 'action' || !shown(run.projectId)) continue;
    if (!recent(run.endedAt ?? run.startedAt)) continue;
    const answered =
      run.issueN !== null &&
      runs.some(
        (r) =>
          r.id !== run.id &&
          r.projectId === run.projectId &&
          r.issueN === run.issueN &&
          r.startedAt > run.startedAt,
      );
    if (answered) continue;
    items.push({
      key: `failed:run:${run.id}`,
      kind: 'failed',
      projectId: run.projectId,
      projectName: nameOf(run.projectId),
      n: run.issueN,
      title: run.issueN !== null ? `#${run.issueN}` : (run.skillId ?? 'A run'),
      since: run.endedAt ?? run.startedAt,
    });
  }

  for (const s of stalls(state, now)) {
    items.push({
      // By when it began: an epic run that recovers and stalls again is a new stall.
      key: `stalled:${s.key}@${s.since}`,
      kind: 'stalled',
      projectId: s.projectId,
      projectName: s.projectName,
      n: s.epic.n,
      title: s.epic.title ?? `#${s.epic.n}`,
      since: s.since,
    });
  }

  const order = (kind: AlertKind) => ALERT_KINDS.indexOf(kind);
  return items.sort(
    (a, b) =>
      order(a.kind) - order(b.kind) || a.since.localeCompare(b.since) || a.key.localeCompare(b.key),
  );
}

export type AlertCounts = Partial<Record<AlertKind, number>>;

const NOUNS: Record<AlertKind, (n: number) => string> = {
  waiting: (n) => `${n} ${n === 1 ? 'session' : 'sessions'} waiting`,
  review: (n) => `${n} ${n === 1 ? 'PR' : 'PRs'} ready`,
  failed: (n) => `${n} ${n === 1 ? 'run' : 'runs'} failed`,
  stalled: (n) => `${n} ${n === 1 ? 'epic' : 'epics'} stalled`,
};

/** "2 sessions waiting · 1 PR ready": everything a push may say, which is only how many. */
export function alertLine(counts: AlertCounts): string {
  return ALERT_KINDS.flatMap((kind) => {
    const n = counts[kind] ?? 0;
    return n > 0 ? [NOUNS[kind](n)] : [];
  }).join(' · ');
}

/**
 * The whole of what's encrypted to a phone. It names neither the machine, which the service
 * worker knows from its own origin, nor any project, issue or path: the page finds those over
 * the tailnet after a tap.
 */
export interface AlertPayload {
  /** Counts, in words. */
  body: string;
  /** Which send this is, so dismissing it can say how far it read. Absent on a test. */
  seq?: number;
}

/** Every body is padded to this many bytes, so a push's size says nothing about its contents. */
export const ALERT_PAYLOAD_BYTES = 256;

/** `GET /api/alerts`. */
export interface AlertsStatus {
  /** This request came from a paired device. Alerts belong to a phone, not to the machine. */
  onDevice: boolean;
  /** The key a browser subscribes with; null on the loopback UI. */
  publicKey: string | null;
  subscribed: boolean;
  kinds: AlertKind[];
  lastSentAt: string | null;
  /** The keys the last alert counted, so a tap can find the one it meant among older ones. */
  lastAlert: string[];
  /** Why the last push didn't get through; null when it did. */
  lastError: string | null;
}

/** `POST /api/alerts/subscribe`: the browser's `PushSubscription.toJSON()`. */
export interface AlertSubscribeBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
