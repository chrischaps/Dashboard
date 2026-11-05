import { describe, expect, it } from 'vitest';
import {
  GITHUB_LAG_PATH,
  TOKEN_HEADER,
  type CiRun,
  type GithubLag,
  type GithubQuota,
  type Issue,
  type PullRequest,
  type SignalEvent,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from './store.js';

// #275: one lag sample per GitHub change, by the rules of spike #267's github-lag.mjs. The
// times are the spike's own where it printed them (Flint#245, opened 18:09:27, seen on MSI at
// 18:10:01: 34 s).

const DAY = '2026-11-05';
const t = (hms: string) => `${DAY}T${hms}Z`;
/** Signal started at 16:40, as MSI did that day. */
const START = t('16:40:00');

function meter(start: string | null = START) {
  let now = Date.parse(start ?? t('16:40:00'));
  const store = Store.open({
    path: ':memory:',
    now: () => new Date(now),
    lag: { host: 'MSI', startedAt: start === null ? null : Date.parse(start) },
  });
  /** Publishes `e` as seen at `hms`. */
  const seen = (hms: string, e: SignalEvent) => {
    now = Date.parse(t(hms));
    store.publish(e);
  };
  const at = (hms: string) => (now = Date.parse(t(hms)));
  const lags = () => store.githubLag();
  return { store, seen, at, lags };
}

const pr = (n: number, over: Partial<PullRequest> = {}): PullRequest => ({
  projectId: 'chrischaps/flint',
  n,
  title: `PR ${n}`,
  url: `https://github.com/chrischaps/flint/pull/${n}`,
  state: 'open',
  isDraft: false,
  headRef: `issue-${n}`,
  headSha: 'abc',
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'CLEAN',
  checks: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  comments: 0,
  closes: [],
  issueN: null,
  presentation: null,
  createdAt: t('18:09:27'),
  updatedAt: t('18:09:27'),
  mergedAt: null,
  ...over,
});

const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  projectId: 'chrischaps/flint',
  n,
  title: `Issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: t('17:00:00'),
  claimedBy: null,
  claimedAt: null,
  createdAt: t('17:00:00'),
  ...over,
});

const run = (id: number, over: Partial<CiRun> = {}): CiRun => ({
  projectId: 'chrischaps/flint',
  id,
  workflow: 'CI',
  runNumber: id,
  status: 'in_progress',
  conclusion: null,
  sha: 'abc',
  url: `https://github.com/chrischaps/flint/actions/runs/${id}`,
  createdAt: t('17:00:00'),
  updatedAt: t('17:00:00'),
  ...over,
});

const quota = (observedAt: string, signalUsed: number, resetAt: string): GithubQuota => ({
  observedAt,
  graphql: { limit: 5000, used: 1000, resetAt },
  core: null,
  signalUsed,
  reserve: 500,
  pausedUntil: null,
});

const source = (lag: GithubLag, s: string) => lag.sources.find((x) => x.source === s)!;

describe('the lag meter (#275)', () => {
  it('times a PR an agent here opened by the claim on the issue it closes', () => {
    const m = meter();
    m.seen('18:05:17', {
      kind: 'claim.taken',
      projectId: 'chrischaps/flint',
      n: 244,
      by: 'MSI-1793917470-9483',
      at: t('18:05:00'),
    });
    m.seen('18:10:01', { kind: 'pr.opened', pr: pr(245, { issueN: 244 }) });
    const lag = m.lags();
    expect(lag.kinds['claim.taken']?.hour).toMatchObject({ n: 1, p50: 17_000 });
    expect(lag.kinds['pr.opened']?.hour).toMatchObject({ n: 1, p50: 34_000 });
    expect(source(lag, 'here').hour).toMatchObject({ n: 2, max: 34_000 });
  });

  it("names another machine's claim, and a PR with no claim, by machine", () => {
    const m = meter();
    m.seen('18:00:25', {
      kind: 'claim.taken',
      projectId: 'chrischaps/flint',
      n: 9,
      by: 'LEGION-1793917000-1',
      at: t('18:00:00'),
    });
    m.seen('18:10:30', { kind: 'pr.opened', pr: pr(10, { issueN: 9 }) });
    m.seen('18:10:31', { kind: 'pr.opened', pr: pr(11) }); // a chore PR
    const lag = m.lags();
    expect(source(lag, 'elsewhere').hour.n).toBe(2);
    expect(source(lag, 'unknown').hour).toMatchObject({ n: 1, p50: 64_000 });
  });

  it('falls back on the issue table for a claim taken before this signald started', () => {
    const m = meter();
    // The claims collector folds the holder into the issue; its claim.taken came before 16:40.
    m.seen('16:40:05', {
      kind: 'issue.updated',
      issue: issue(30, { claimedBy: 'MSI-1-2', updatedAt: t('16:00:00') }),
    });
    m.seen('18:10:01', { kind: 'pr.opened', pr: pr(31, { issueN: 30 }) });
    expect(source(m.lags(), 'here').hour.n).toBe(1);
  });

  it('times a merge, and the close it causes, as Chris', () => {
    const m = meter();
    m.seen('17:59:00', { kind: 'issue.updated', issue: issue(5, { updatedAt: t('17:58:30') }) });
    m.seen('18:20:36', {
      kind: 'pr.merged',
      pr: pr(6, { state: 'merged', mergedAt: t('18:20:00') }),
    });
    m.seen('18:20:39', {
      kind: 'issue.updated',
      issue: issue(5, { state: 'closed', updatedAt: t('18:20:00') }),
    });
    const lag = m.lags();
    expect(lag.kinds['pr.merged']?.hour.p50).toBe(36_000);
    expect(lag.kinds['issue.closed']?.hour.p50).toBe(39_000);
    expect(source(lag, 'chris').hour.n).toBe(2);
  });

  it('splits issue changes into filed, claimed and edited, and skips one GitHub never made', () => {
    const m = meter();
    m.seen('18:00:13', {
      kind: 'issue.updated',
      issue: issue(40, {
        labels: ['requested'],
        createdAt: t('18:00:00'),
        updatedAt: t('18:00:00'),
      }),
    });
    m.seen('18:00:30', {
      kind: 'issue.updated',
      issue: issue(41, { createdAt: t('18:00:00'), updatedAt: t('18:00:02') }),
    });
    m.seen('18:01:00', {
      kind: 'claim.taken',
      projectId: 'chrischaps/flint',
      n: 40,
      by: 'MSI-1-2',
      at: t('18:00:50'),
    });
    m.seen('18:01:45', {
      kind: 'issue.updated',
      issue: issue(40, {
        labels: ['requested', 'claimed'],
        createdAt: t('18:00:00'),
        updatedAt: t('18:01:00'),
      }),
    });
    // Signal folding its claim into the issue: updatedAt didn't move.
    m.seen('18:01:50', {
      kind: 'issue.updated',
      issue: issue(40, {
        labels: ['requested', 'claimed'],
        claimedBy: 'MSI-1-2',
        createdAt: t('18:00:00'),
        updatedAt: t('18:01:00'),
      }),
    });
    m.seen('18:03:46', {
      kind: 'issue.updated',
      issue: issue(41, { title: 'renamed', createdAt: t('18:00:00'), updatedAt: t('18:03:00') }),
    });
    const lag = m.lags();
    expect(lag.kinds['issue.filed']?.hour).toMatchObject({ n: 2, p50: 13_000, max: 28_000 });
    expect(lag.kinds['issue.claimed']?.hour).toMatchObject({ n: 1, p50: 45_000 });
    expect(lag.kinds['issue.edited']?.hour).toMatchObject({ n: 1, p50: 46_000 });
    expect(source(lag, 'request').hour.n).toBe(1);
    expect(source(lag, 'here').hour.n).toBe(2); // the claim and the label it put on
    expect(source(lag, 'other').hour.n).toBe(2); // #41 filed, then edited
  });

  it("leaves out an issue Signal wrote itself: a claim's stub, a close through its button", () => {
    const m = meter();
    // Seen live on a fresh database: every claim's stub carried Signal's own clock, 0 s.
    m.seen('18:00:00', {
      kind: 'issue.updated',
      issue: issue(50, { title: '#50', createdAt: undefined, updatedAt: t('18:00:00') }),
      local: true,
    });
    m.seen('18:05:00', {
      kind: 'issue.updated',
      issue: issue(51, { state: 'closed', updatedAt: t('18:05:00') }),
      local: true,
    });
    expect(m.lags().hour.n).toBe(0);
  });

  it('times a run that changed status, and nothing on a repo’s first read', () => {
    const m = meter();
    m.seen('17:01:00', { kind: 'ci.runs', projectId: 'chrischaps/flint', runs: [run(1)] });
    m.seen('17:05:28', {
      kind: 'ci.runs',
      projectId: 'chrischaps/flint',
      runs: [
        run(1, { status: 'completed', conclusion: 'success', updatedAt: t('17:04:45') }),
        run(2, { createdAt: t('17:05:00'), updatedAt: t('17:05:10') }),
      ],
    });
    // Unchanged: no sample.
    m.seen('17:06:30', {
      kind: 'ci.runs',
      projectId: 'chrischaps/flint',
      runs: [
        run(1, { status: 'completed', conclusion: 'success', updatedAt: t('17:04:45') }),
        run(2, { createdAt: t('17:05:00'), updatedAt: t('17:05:10') }),
      ],
    });
    const lag = m.lags();
    expect(lag.kinds['ci.finished']?.hour).toMatchObject({ n: 1, p50: 43_000 });
    expect(lag.kinds['ci.started']?.hour).toMatchObject({ n: 1, p50: 28_000 }); // from createdAt
    expect(source(lag, 'ci').hour.n).toBe(2);
  });

  it("skips a change from before Signal's start that its first reads find", () => {
    const m = meter();
    // Flint's 15:12 merge, seen at 16:41 when MSI woke: 89 minutes Signal was off.
    m.seen('16:41:00', {
      kind: 'pr.merged',
      pr: pr(7, { state: 'merged', mergedAt: t('15:12:00') }),
    });
    m.seen('16:42:00', {
      kind: 'pr.merged',
      pr: pr(8, { state: 'merged', mergedAt: t('16:41:30') }),
    });
    const lag = m.lags();
    expect(lag.kinds['pr.merged']?.hour).toMatchObject({ n: 1, p50: 30_000 });
  });

  it('skips what a wake finds too: a quota reading after 70 minutes without one', () => {
    const m = meter();
    m.at('17:00:00');
    m.store.reportQuota(quota(t('17:00:00'), 40, t('17:30:00')));
    // MSI sleeps from 17:01 to 18:30; the merge at 17:45 is read at 18:30:20, before the
    // first quota reading after the wake at 18:30:40.
    m.seen('18:30:20', {
      kind: 'pr.merged',
      pr: pr(9, { state: 'merged', mergedAt: t('17:45:00') }),
    });
    expect(m.lags().kinds['pr.merged']?.hour.n).toBe(1);
    m.at('18:30:40');
    m.store.reportQuota(quota(t('18:30:40'), 10, t('19:00:00')));
    expect(m.lags().kinds['pr.merged']).toBeUndefined();
  });

  it("doesn't take a live signald at Signal's 0 mid-hour for a restart", () => {
    const m = meter();
    m.at('17:00:00');
    m.store.reportQuota(quota(t('17:00:00'), 0, t('17:30:00')));
    m.seen('17:00:30', {
      kind: 'pr.merged',
      pr: pr(9, { state: 'merged', mergedAt: t('17:00:00') }),
    });
    m.at('17:01:00');
    m.store.reportQuota(quota(t('17:01:00'), 0, t('17:30:00')));
    expect(m.lags().kinds['pr.merged']?.hour.n).toBe(1);
  });

  it('replaying a log, takes its first reading and a mid-hour 0 for starts, as the spike did', () => {
    const m = meter(null);
    m.at('17:00:00');
    m.store.reportQuota(quota(t('17:00:00'), 40, t('17:30:00')));
    m.seen('17:00:30', {
      kind: 'pr.merged',
      pr: pr(1, { state: 'merged', mergedAt: t('16:59:00') }),
    });
    m.seen('17:20:00', {
      kind: 'pr.merged',
      pr: pr(2, { state: 'merged', mergedAt: t('17:19:00') }),
    });
    m.at('17:20:30');
    m.store.reportQuota(quota(t('17:20:30'), 0, t('17:30:00'))); // a restart at 17:20
    m.seen('17:21:40', {
      kind: 'pr.merged',
      pr: pr(3, { state: 'merged', mergedAt: t('17:21:00') }),
    });
    // #1 predates the log's first reading, #2 the restart; only #3 is a poll's wait.
    expect(m.lags().kinds['pr.merged']?.hour).toMatchObject({ n: 1, p50: 40_000 });
  });

  it('clamps a claimant’s small clock skew to 0 and drops what is skew or a first read', () => {
    const m = meter();
    const claim = (n: number, at: string) =>
      ({ kind: 'claim.taken', projectId: 'p/q', n, by: 'LEGION-1', at }) as const;
    m.seen('18:00:00', claim(1, t('18:00:03'))); // 3 s ahead: 0
    m.seen('18:00:10', claim(2, t('18:00:20'))); // 10 s ahead: skew, dropped
    m.seen('20:59:00', claim(3, t('18:30:00'))); // 2.5 h: a first read, dropped
    const lag = m.lags();
    expect(lag.kinds['claim.taken']?.day).toMatchObject({ n: 1, p50: 0, max: 0 });
  });

  it('keeps an hour and a day, and says which target an hour missed', () => {
    const m = meter();
    // Five PRs from here, 40–59 s: a p90 over its 30 s target.
    m.seen('17:00:00', {
      kind: 'claim.taken',
      projectId: 'chrischaps/flint',
      n: 1,
      by: 'MSI-1',
      at: t('16:59:50'),
    });
    for (const [i, lag] of [40, 45, 50, 55, 59].entries())
      m.seen(`17:1${i}:${lag}`, {
        kind: 'pr.opened',
        pr: pr(100 + i, { issueN: 1, createdAt: t(`17:1${i}:00`), updatedAt: t(`17:1${i}:00`) }),
      });
    m.at('17:30:00');
    let lag = m.lags();
    expect(source(lag, 'here').missed).toMatch(/^p90 .* over 30 s$/);
    expect(source(lag, 'elsewhere').missed).toBeNull();
    // Two hours on, the hour is empty and judged on nothing; the day still holds them.
    m.at('19:30:00');
    lag = m.lags();
    expect(source(lag, 'here').hour.n).toBe(0);
    expect(source(lag, 'here').day.n).toBe(6);
    expect(source(lag, 'here').missed).toBeNull();
  });

  it('says a wait over 15 minutes, whatever the count', () => {
    const m = meter();
    m.seen('18:37:41', {
      kind: 'pr.merged',
      pr: pr(205, { state: 'merged', mergedAt: t('18:02:00') }),
    });
    expect(source(m.lags(), 'chris').missed).toBe('max 35.7 min, over 15.0 min');
  });
});

describe('GET /api/github/lag (#275)', () => {
  it('serves the report, with the token only', async () => {
    const config = loadConfig(['--dev'], { SIGNAL_HOME: 'C:/nowhere' });
    const store = Store.open({ path: ':memory:' });
    const app = createApp(config, { store });
    const url = `http://127.0.0.1:${config.port}${GITHUB_LAG_PATH}`;
    expect((await app.request(url)).status).toBe(403);
    const res = await app.request(url, { headers: { [TOKEN_HEADER]: config.token } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as GithubLag;
    expect(body.hour.n).toBe(0);
    expect(body.sources.map((s) => s.source)).toContain('here');
  });
});
