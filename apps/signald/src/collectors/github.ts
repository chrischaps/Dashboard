import type {
  CiRun,
  GithubQuota,
  Issue,
  Project,
  PullRequest,
  SignalEvent,
  Snapshot,
  SubIssueLink,
} from '@signal/shared';
import { isEpic, issueKey, pullKey } from '@signal/shared';
import { run, type RunResult } from '../run.js';
import type { Collector, CollectorContext } from './collector.js';
import {
  EPICS_PER_POLL,
  OPEN_PAGE_QUERY,
  REPO_QUERY,
  epicQuery,
  toCiRuns,
  toIssue,
  toPullRequest,
  toSubIssueLinks,
  type EpicData,
  type IssuePage,
  type RepoData,
} from './github/query.js';
import { quotaTracker } from './github/quota.js';
import { parseGhOutput, rateLimitWait, type GhResponse } from './github/response.js';
import { ghProblem } from './problems.js';
import type { SourceProblem } from '@signal/shared';

export interface GithubOptions {
  /** Runs `gh` with these arguments; the real one by default, a fake in tests. */
  gh?: (args: string[]) => Promise<RunResult>;
  now?: () => Date;
  /** How often an active repo is polled. */
  activeMs?: number;
  /** The longest a quiet repo waits; it gets there by doubling. */
  quietMs?: number;
  /** A repo whose issues or CI moved this recently counts as active. */
  activeWindowMs?: number;
  /** How far back "recently closed" reaches. */
  closedWindowMs?: number;
  /** Points of the hourly budget to leave for everything else that uses gh. */
  reserve?: number;
  /** How many repos are queried at once. */
  concurrency?: number;
  /** The longest the loop sleeps, so a project the registry adds is picked up soon. */
  wakeMs?: number;
  /** How often the budget is read with `gh api rate_limit` (#181), which costs nothing. */
  quotaMs?: number;
  log?: (message: string) => void;
}

interface RepoState {
  nextAt: number;
  intervalMs: number;
  failing: boolean;
}

/**
 * GitHub issues, labels, CI (#7, DESIGN.md §6) and pull requests (#77). One GraphQL query per repo through the
 * user's own `gh` sign-in, for every tracked project with a GitHub remote. Active repos are
 * polled every minute; a repo that stays quiet doubles its wait up to 15 minutes. When GitHub
 * says to wait (Retry-After, or the hourly budget nearly spent) every repo waits.
 * It only reads: nothing here creates, edits, labels or closes anything.
 */
export function githubCollector(options: GithubOptions = {}): Collector {
  const log = options.log ?? ((message) => console.log(`github: ${message}`));
  return {
    name: 'github',
    start(ctx) {
      const poller = githubPoller(ctx, { ...options, log });
      let timer: NodeJS.Timeout | undefined;
      let running: Promise<void> | undefined;
      let stopped = false;
      const loop = () => {
        running = (async () => {
          let delay: number;
          try {
            delay = await poller.tick();
          } catch (err) {
            log(`poll failed: ${(err as Error).message}`);
            delay = options.activeMs ?? 60_000;
          }
          if (!stopped) timer = setTimeout(loop, delay);
        })();
      };
      loop();
      // #181: the budget is read on its own clock, so the meter stays current while polling waits.
      void poller.readQuota();
      const quota = setInterval(() => void poller.readQuota(), options.quotaMs ?? 60_000);
      return async () => {
        stopped = true;
        clearTimeout(timer);
        clearInterval(quota);
        await running;
      };
    },
  };
}

export interface GithubPoller {
  /** Polls every repo that's due. Returns how long to sleep before the next tick. */
  tick(): Promise<number>;
  /** When polling resumes after GitHub asked us to wait, or 0. */
  pausedUntil(): number;
  /** Reads the budget with `gh api rate_limit` (free) and hands it to the meter (#181). */
  readQuota(): Promise<void>;
  /** Each repo's schedule, for tests and the manual script. */
  schedule(): ReadonlyMap<string, Readonly<RepoState>>;
}

export function githubPoller(ctx: CollectorContext, options: GithubOptions = {}): GithubPoller {
  const gh = options.gh ?? ((args) => run('gh', args));
  const now = options.now ?? (() => new Date());
  const activeMs = options.activeMs ?? 60_000;
  const quietMs = options.quietMs ?? 15 * 60_000;
  const activeWindowMs = options.activeWindowMs ?? 60 * 60_000;
  const closedWindowMs = options.closedWindowMs ?? 48 * 60 * 60_000;
  const reserve = options.reserve ?? 200;
  const concurrency = options.concurrency ?? 4;
  const wakeMs = options.wakeMs ?? 10_000;
  const log = options.log ?? (() => {});

  const repos = new Map<string, RepoState>();
  // #31: GitHub reads as well as its best repo this tick. A quiet repo waits up to quietMs.
  const health = ctx.health('github', quietMs);
  let pausedUntil = 0;
  let firstRound = true;
  // #181: the budget as Signal's own queries and the free read see it, and Signal's share.
  const quota = quotaTracker({ reserve, now });
  const shareQuota = () => {
    const reading = quota.reading(now(), pausedUntil);
    if (reading) ctx.quota(reading);
  };
  let quotaFailing = false;

  /** Records a wait GitHub asked for. Returns true if polling should stop now. */
  const honour = (res: GhResponse, stderr: string): boolean => {
    const wait = rateLimitWait(res, now(), { reserve, stderr });
    if (!wait) return false;
    if (wait.untilMs > pausedUntil) {
      if (pausedUntil <= now().getTime())
        log(`pausing until ${new Date(wait.untilMs).toISOString()} (${wait.why})`);
      pausedUntil = wait.untilMs;
    }
    return true;
  };

  const query = async (args: string[]) => {
    const result = await gh(['api', 'graphql', '-i', ...args]);
    const res = parseGhOutput(result.stdout);
    quota.observe(res);
    return { result, res, limited: honour(res, result.stderr) };
  };

  // #164: the open epics' sub-issues and their dependencies, in a second query only a repo with
  // epics pays for. A GitHub that doesn't know `blockedBy` is asked again without it, and its
  // bodies' Depends on lines are all the graph has. Undefined when the read failed, so the
  // links already stored stay as they were.
  const readEpics = async (
    id: string,
    vars: string[],
    nodes: RepoData['open']['nodes'],
  ): Promise<Map<number, SubIssueLink[]> | undefined> => {
    const epics = openEpics(id, nodes);
    if (epics.length === 0) return new Map();
    for (const relations of [true, false]) {
      const res = await query(['-f', `query=${epicQuery(epics, relations)}`, ...vars]);
      const data = res.res.body?.data?.repository as unknown as EpicData | null | undefined;
      if (res.result.exitCode === 0 && data)
        return new Map(
          epics.map((n) => [n, toSubIssueLinks(id, data[`e${n}`] ?? null, relations)]),
        );
      const unknownField = res.res.body?.errors?.some((e) => /blockedBy/.test(e.message));
      if (!relations || !unknownField || res.limited) break;
    }
    log(`${id}: couldn't read its epics' sub-issues; keeping what was stored`);
    return undefined;
  };

  /** How one repo's poll went: read, told to wait, or failed and why. */
  type Outcome = 'ok' | 'limited' | SourceProblem;

  const pollRepo = async (id: string, state: RepoState): Promise<Outcome> => {
    const [owner, name] = id.split('/') as [string, string];
    const since = new Date(now().getTime() - closedWindowMs).toISOString();
    const vars = ['-f', `owner=${owner}`, '-f', `name=${name}`];
    const first = await query(['-f', `query=${REPO_QUERY}`, ...vars, '-f', `since=${since}`]);
    const repo = first.res.body?.data?.repository;
    if (first.result.exitCode !== 0 || !repo) {
      if (first.limited) {
        // Not a failure: try again as soon as the wait is over.
        state.nextAt = pausedUntil;
        return 'limited';
      }
      if (!state.failing) log(`${id}: ${problem(first.result, first.res)}; backing off`);
      state.failing = true;
      state.intervalMs = Math.min(state.intervalMs * 2, quietMs);
      state.nextAt = now().getTime() + state.intervalMs;
      // A repo GitHub answered for, with an error of its own, is that repo's trouble.
      return first.result.exitCode !== 0
        ? ghProblem(first.result)
        : {
            code: 'repo',
            message: `${id}: ${problem(first.result, first.res)}`,
            hint: 'Check the repo still exists and gh can see it: `gh repo view ' + id + '`.',
          };
    }
    if (state.failing) log(`${id}: reachable again`);
    state.failing = false;

    // More than 100 open issues: page through the rest. If a page fails, the open set is
    // incomplete, so nothing missing from it is taken as closed this round.
    const open = repo.open.nodes.slice();
    let page: IssuePage = repo.open;
    let complete = true;
    while (page.pageInfo.hasNextPage && page.pageInfo.endCursor) {
      const next = await query([
        '-f',
        `query=${OPEN_PAGE_QUERY}`,
        ...vars,
        '-f',
        `after=${page.pageInfo.endCursor}`,
      ]);
      const more = next.res.body?.data?.repository?.open;
      if (next.result.exitCode !== 0 || !more) {
        complete = false;
        break;
      }
      open.push(...more.nodes);
      page = more;
    }

    const links = await readEpics(id, vars, open);
    const events = diffGithub(ctx.snapshot(), id, repo, open, complete, startOfDay(now()), links);
    if (events.length > 0) ctx.publish(...events);

    const at = now().getTime();
    const active =
      events.length > 0 || recentlyActive(id, repo, open, at - activeWindowMs, startOfDay(now()));
    state.intervalMs = active
      ? activeMs
      : Math.min(Math.max(state.intervalMs, activeMs) * 2, quietMs);
    state.nextAt = Math.max(at + state.intervalMs, pausedUntil);
    return 'ok';
  };

  return {
    async tick() {
      const at = now().getTime();
      if (at < pausedUntil) return pausedUntil - at;

      const ids = githubProjects(ctx.snapshot());
      // Nothing to ask GitHub about is not a failure: there's simply no GitHub data.
      if (ids.length === 0) health.ok();
      for (const id of repos.keys()) if (!ids.includes(id)) repos.delete(id);
      for (const id of ids)
        if (!repos.has(id)) repos.set(id, { nextAt: 0, intervalMs: activeMs, failing: false });

      const due = [...repos]
        .filter(([, s]) => s.nextAt <= at)
        .sort((a, b) => a[1].nextAt - b[1].nextAt);
      const outcomes: Outcome[] = [];
      for (let i = 0; i < due.length; i += concurrency) {
        if (now().getTime() < pausedUntil) break;
        outcomes.push(
          ...(await Promise.all(due.slice(i, i + concurrency).map(([id, s]) => pollRepo(id, s)))),
        );
      }
      // #181: a pause says so even when a repo read before it, since nothing more is read until then.
      if (outcomes.includes('ok') && now().getTime() >= pausedUntil) health.ok();
      else if (outcomes.includes('limited') || now().getTime() < pausedUntil)
        health.fail({
          code: 'rate-limited',
          message: spentMessage(quota.reading(now(), pausedUntil)),
          hint: `Reading resumes by ${new Date(pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} on its own. The GitHub meter in the Field's header shows who spent the hour.`,
        });
      else {
        const failed = outcomes.filter((o): o is SourceProblem => typeof o === 'object');
        // A tool or network failure says more than one repo's own trouble.
        const worst = failed.find((p) => p.code !== 'repo') ?? failed[0];
        if (worst) health.fail(worst);
      }

      if (firstRound && due.length > 0) {
        firstRound = false;
        const state = ctx.snapshot();
        const open = Object.values(state.issues).filter(
          (i) => i.state === 'open' && repos.has(i.projectId),
        ).length;
        log(`${repos.size} repos, ${open} open issues`);
      }

      shareQuota();
      const later = now().getTime();
      if (later < pausedUntil) return pausedUntil - later;
      const soonest = Math.min(...[...repos.values()].map((s) => s.nextAt), later + wakeMs);
      return Math.max(1_000, Math.min(soonest - later, wakeMs));
    },
    pausedUntil: () => pausedUntil,
    async readQuota() {
      let read = false;
      try {
        const result = await gh(['api', 'rate_limit']);
        read = result.exitCode === 0 && quota.observeRateLimit(result.stdout);
      } catch {
        // Counted as a failed read below.
      }
      if (read === quotaFailing) {
        quotaFailing = !read;
        log(read ? 'reading the quota again' : "couldn't read the quota; the meter shows the last");
      }
      shareQuota();
    },
    schedule: () => repos,
  };
}

/** The open epics among a repo's issues (#164), the most recently updated first. */
export function openEpics(projectId: string, nodes: RepoData['open']['nodes']): number[] {
  return nodes
    .filter((node) => isEpic(toIssue(projectId, node, 'open')))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((node) => node.number)
    .slice(0, EPICS_PER_POLL);
}

/** The projects worth asking GitHub about: shown, with a github.com remote and an owner/repo id. */
export function githubProjects(state: Snapshot): string[] {
  return Object.values(state.projects)
    .filter(
      (p: Project) => !p.hidden && p.id.includes('/') && /github\.com[/:]/i.test(p.remote ?? ''),
    )
    .map((p) => p.id)
    .sort();
}

/**
 * The events that bring the store in line with what GitHub said about one repo. Claims are
 * #8's, so an issue keeps the claim the store already has. An open issue that's no longer
 * open on GitHub and wasn't in the recently-closed list (closed long ago, transferred,
 * deleted) is marked closed, but only when the open list is known to be complete. PRs are
 * `diffPulls`'. `links` are the open epics' sub-issues (#164); undefined keeps the stored ones.
 */
export function diffGithub(
  state: Snapshot,
  projectId: string,
  repo: RepoData,
  open: RepoData['open']['nodes'],
  complete: boolean,
  midnight: Date = startOfDay(new Date()),
  links?: ReadonlyMap<number, SubIssueLink[]>,
): SignalEvent[] {
  const events: SignalEvent[] = [];
  const seen = new Set<number>();
  const upsert = (fresh: Issue) => {
    seen.add(fresh.n);
    const current = state.issues[issueKey(projectId, fresh.n)];
    const subIssueLinks =
      fresh.state !== 'open' ? undefined : links ? links.get(fresh.n) : current?.subIssueLinks;
    const next: Issue = {
      ...fresh,
      claimedBy: current?.claimedBy ?? null,
      claimedAt: current?.claimedAt ?? null,
      ...(subIssueLinks ? { subIssueLinks } : {}),
    };
    if (!sameIssue(current, next)) events.push({ kind: 'issue.updated', issue: next });
  };
  for (const node of repo.closed?.nodes ?? []) upsert(toIssue(projectId, node, 'closed'));
  for (const node of open) upsert(toIssue(projectId, node, 'open'));

  if (complete)
    for (const issue of Object.values(state.issues))
      if (issue.projectId === projectId && issue.state === 'open' && !seen.has(issue.n))
        events.push({ kind: 'issue.updated', issue: { ...issue, state: 'closed' } });

  const runs = toCiRuns(projectId, repo);
  if (!sameRuns(state.ci[projectId] ?? [], runs)) events.push({ kind: 'ci.runs', projectId, runs });
  events.push(...diffPulls(state, projectId, repo, midnight));
  return events;
}

/**
 * The PR events for one repo (#77). The list is the open PRs and those merged since `midnight`
 * (local). Each change is one event, and its kind is what the Stream says:
 *   pr.opened   a PR the store hasn't seen, opened today. One opened earlier (the first poll
 *               after a restart, a PR from yesterday) comes in quietly as pr.updated.
 *   pr.checks   an open PR's checks finished: pending before and settled now, or settled on a
 *               new head commit without being seen pending.
 *   pr.merged   a PR merged today that the store didn't have as merged.
 *   pr.updated  anything else that changed.
 *   pr.removed  a stored PR that's off the list: closed unmerged, or merged before today. Only
 *               when the open list is complete (30 or fewer), so a PR isn't dropped for falling
 *               off the page.
 * The query brings 20 merged PRs, so if more than 20 merged today the oldest of them drop out.
 */
export function diffPulls(
  state: Snapshot,
  projectId: string,
  repo: RepoData,
  midnight: Date,
): PullEvent[] {
  if (!repo.openPulls) return [];
  const events: PullEvent[] = [];
  const since = midnight.getTime();
  // #148: a merge moves its base, and GitHub resets every other PR on that base to UNKNOWN. The
  // list can still say MERGEABLE in the same poll, so a PR the store had open and now sees merged
  // marks its siblings unknown until the next poll (a minute away, since this one changed
  // something) answers. Only a 'mergeable' is downgraded: a conflict stays a conflict.
  const rebased = new Set(
    (repo.mergedPulls?.nodes ?? [])
      .filter((p) => state.pulls[pullKey(projectId, p.number)]?.state === 'open')
      .map((p) => p.baseRefName),
  );
  const fresh: PullRequest[] = [
    ...(repo.mergedPulls?.nodes ?? []).filter((p) => p.mergedAt && Date.parse(p.mergedAt) >= since),
    ...repo.openPulls.nodes,
  ].map((node) => toPullRequest(projectId, node));
  for (const [i, pr] of fresh.entries())
    if (pr.state === 'open' && pr.mergeable === 'mergeable' && rebased.has(pr.baseRef))
      fresh[i] = { ...pr, mergeable: 'unknown', mergeState: 'unknown' };

  const seen = new Set<number>();
  for (const pr of fresh) {
    seen.add(pr.n);
    const current = state.pulls[pullKey(projectId, pr.n)];
    if (samePull(current, pr)) continue;
    let kind: 'pr.opened' | 'pr.checks' | 'pr.merged' | 'pr.updated' = 'pr.updated';
    if (pr.state === 'merged' && current?.state !== 'merged') kind = 'pr.merged';
    else if (!current && Date.parse(pr.createdAt) >= since) kind = 'pr.opened';
    else if (current && pr.state === 'open' && checksFinished(current, pr)) kind = 'pr.checks';
    events.push({ kind, pr });
  }

  const complete = repo.openPulls.totalCount <= repo.openPulls.nodes.length;
  if (complete)
    for (const pr of Object.values(state.pulls))
      if (pr.projectId === projectId && !seen.has(pr.n))
        events.push({ kind: 'pr.removed', projectId, n: pr.n });
  return events;
}

type PullEvent = Extract<SignalEvent, { kind: `pr.${string}` }>;

const SETTLED = new Set(['success', 'failure', 'error']);

function checksFinished(before: PullRequest, after: PullRequest): boolean {
  if (!after.checks || !SETTLED.has(after.checks)) return false;
  if (before.headSha !== after.headSha) return true;
  return before.checks === null || !SETTLED.has(before.checks);
}

function samePull(a: PullRequest | undefined, b: PullRequest): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}

/** 00:00 local time on the day of `at`: where "merged today" starts. */
export function startOfDay(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

function recentlyActive(
  projectId: string,
  repo: RepoData,
  open: RepoData['open']['nodes'],
  sinceMs: number,
  midnight: Date,
): boolean {
  const runs = toCiRuns('', repo);
  if (runs.some((r) => r.status !== 'completed')) return true;
  // A PR whose checks are running, or whose mergeability GitHub is still working out, is about
  // to change: keep polling every minute until it settles.
  const pulls = (repo.openPulls?.nodes ?? []).map((p) => toPullRequest(projectId, p));
  if (
    pulls.some(
      (p) => p.mergeable === 'unknown' || p.checks === 'pending' || p.checks === 'expected',
    )
  )
    return true;
  const times = [
    ...pulls.map((p) => p.updatedAt),
    ...(repo.mergedPulls?.nodes ?? [])
      .filter((p) => p.mergedAt && Date.parse(p.mergedAt) >= midnight.getTime())
      .map((p) => p.updatedAt),
    ...open.map((i) => i.updatedAt),
    ...(repo.closed?.nodes ?? []).map((i) => i.updatedAt),
    ...runs.map((r) => r.updatedAt),
  ];
  return times.some((t) => Date.parse(t) >= sinceMs);
}

function sameIssue(a: Issue | undefined, b: Issue): boolean {
  if (!a) return false;
  return (
    a.title === b.title &&
    a.state === b.state &&
    a.updatedAt === b.updatedAt &&
    (a.closedAt ?? null) === (b.closedAt ?? null) &&
    a.createdAt === b.createdAt &&
    JSON.stringify(a.labels) === JSON.stringify(b.labels) &&
    // Closing a sub-issue changes its parent's counts but not always its updatedAt.
    a.subIssues?.total === b.subIssues?.total &&
    a.subIssues?.completed === b.subIssues?.completed &&
    // A sub-issue's blocker or Depends on line can change without touching the epic.
    JSON.stringify(a.subIssueLinks) === JSON.stringify(b.subIssueLinks)
  );
}

function sameRuns(a: CiRun[], b: CiRun[]): boolean {
  return JSON.stringify(a.map(runKey)) === JSON.stringify(b.map(runKey));
}

const runKey = (r: CiRun) => [r.id, r.status, r.conclusion, r.updatedAt, r.workflow, r.runNumber];

/** Signal's health while it waits (#181): how much of the hour is gone, and how much was Signal's. */
export function spentMessage(q: GithubQuota | null): string {
  const g = q?.graphql;
  if (!q || !g) return 'GitHub asked Signal to wait';
  const n = (v: number) => v.toLocaleString('en-US');
  const spent = g.used >= g.limit ? 'spent' : 'nearly spent';
  return `GitHub's hour is ${spent}: ${n(g.used)} of ${n(g.limit)} GraphQL points used, ${n(Math.min(q.signalUsed, g.used))} of them Signal's`;
}

function problem(result: RunResult, res: GhResponse): string {
  const message =
    res.body?.errors?.[0]?.message ??
    result.stderr.split(/\r?\n/).find((line) => line.trim()) ??
    (res.body?.data && !res.body.data.repository ? 'repository not found' : undefined);
  return message ?? `gh exited ${result.exitCode}`;
}
