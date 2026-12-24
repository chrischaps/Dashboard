import type {
  CiRun,
  GithubQuota,
  Issue,
  Project,
  PullRequest,
  SignalEvent,
  Snapshot,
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
  toEpicRead,
  type EpicData,
  type EpicRead,
  type IssuePage,
  type RepoData,
} from './github/query.js';
import {
  pollIntervalMs,
  probe,
  probePaths,
  secondaryLimited,
  type ProbeName,
} from './github/probe.js';
import { quotaTracker } from './github/quota.js';
import {
  parseGhOutput,
  rateLimitBudget,
  rateLimitWait,
  type GhResponse,
  type RateLimitWait,
} from './github/response.js';
import { ghProblem } from './problems.js';
import { BUILT_IN_CONFIG } from '../registry/config.js';
import type { SourceProblem } from '@signal/shared';

export interface GithubOptions {
  /** Runs `gh` with these arguments; the real one by default, a fake in tests. */
  gh?: (args: string[]) => Promise<RunResult>;
  now?: () => Date;
  /**
   * How often an active repo is polled, and (#274) how often every repo is probed while its probes
   * answer: GitHub's `X-Poll-Interval` is honoured when it asks for longer.
   */
  activeMs?: number;
  /**
   * The longest a quiet repo waits; it gets there by doubling. 5 minutes since its checks are
   * free probes (#268); it was 15.
   */
  quietMs?: number;
  /**
   * The longest pacing (#179) stretches a repo's wait when the hour's points run short (#265):
   * the 15 minutes the quiet wait used to be. A probe that's free still waits its turn.
   */
  slowMs?: number;
  /**
   * #268: ask GitHub whether a repo changed (two ETag'd REST lists, free when they answer 304)
   * before spending GraphQL points on it. On by default.
   */
  probes?: boolean;
  /** #268: the longest a repo goes without a full read, whatever its probes say. */
  safetyMs?: number;
  /** A repo whose issues or CI moved this recently counts as active. */
  activeWindowMs?: number;
  /** How far back "recently closed" reaches. */
  closedWindowMs?: number;
  /**
   * Points of the hourly budget to leave for everything else that uses gh: the agents, other
   * machines. `githubReserve` in the config (#179); its built-in value when unset.
   */
  reserve?: number;
  /** How many repos are queried at once. */
  concurrency?: number;
  /** The longest the loop sleeps, so a project the registry adds is picked up soon. */
  wakeMs?: number;
  /** How often the budget is read with `gh api rate_limit` (#181), which costs nothing. */
  quotaMs?: number;
  /**
   * How long after a refresh (#228) its one follow-up read comes, for a GitHub that still says
   * open just after `gh pr merge` returns (#148).
   */
  followUpMs?: number;
  log?: (message: string) => void;
}

interface RepoState {
  nextAt: number;
  /** Its schedule's interval, before any pacing stretches it. */
  intervalMs: number;
  failing: boolean;
  /** The points its last poll cost (#179), for pacing; a guess until it has polled. */
  cost: number;
  /** #228: reads asked for out of turn (a merge in PR focus), soonest first. */
  soon: number[];
  /** #228: the PRs those reads are for; once none of them is open, the rest are dropped. */
  awaiting: Set<number>;
  /** #268: the ETag each probe last returned with a 200, kept in memory only. */
  etags: Partial<Record<ProbeName, string>>;
  /** #268: when it was last read in full; 0 until it has been, since a start. */
  readAt: number;
  /**
   * #268: until when it counts as active: a minute's wait, not a doubling one. From its last full
   * read: the newest change it showed, plus `activeWindowMs`; Infinity while CI is pending.
   */
  activeUntil: number;
  /**
   * #268: a 304 can't be trusted for it: an open PR's mergeability is `unknown`, which GitHub
   * works out without bumping either probe. Every check reads it in full until that settles.
   */
  unsettled: boolean;
  /** #268: the share of its checks that spent GraphQL lately, for pacing; 1 until probes skip. */
  readShare: number;
  /**
   * #274: how often it's probed while its probes answer: `activeMs`, or longer if GitHub's
   * `X-Poll-Interval` asks for it.
   */
  probeMs: number;
}

/** When a repo is next read: its schedule, or a refresh asked for sooner (#228). */
const dueAt = (s: RepoState): number => Math.min(s.nextAt, s.soon[0] ?? Infinity);

/** What a repo's poll is taken to cost before it has said: 3–4 points, more with epics. */
const POLL_COST_GUESS = 4;

/** #268: how much each check moves a repo's `readShare`: about the last four checks count. */
const SHARE_WEIGHT = 0.25;

/** #274: the longest the probes back off for a secondary rate limit that keeps refusing them. */
const PROBE_BACKOFF_MOST = 15 * 60_000;

/** Minutes of an hour's readings before the rest of the account's spend is taken as a trend. */
const TREND_MINUTES = 3;

/**
 * GitHub issues, labels, CI (#7, DESIGN.md §6) and pull requests (#77). One GraphQL query per repo through the
 * user's own `gh` sign-in, for every tracked project with a GitHub remote. Active repos are
 * checked every minute, and (#274) so is a quiet one, since each check asks two free ETag'd REST
 * probes first and reads in full only when one moved (#268). A quiet repo whose probes can't
 * answer doubles its wait up to 5 minutes, as every repo did before probes. When GitHub
 * says to wait (Retry-After, or the hourly budget spent) every repo waits. The budget is shared
 * with every agent on the account (#179), so Signal also stops itself at a reserve, and before
 * that it stretches every interval so the points above the reserve last until the reset.
 * It only reads: nothing here creates, edits, labels or closes anything.
 */
export function githubCollector(options: GithubOptions = {}): GithubCollector {
  const log = options.log ?? ((message) => console.log(`github: ${message}`));
  // Until it starts there's no poller, and a refresh has nothing to bring forward.
  let refresh: GithubCollector['refresh'] = () => {};
  let read: GithubCollector['read'] = () => false;
  let pace: GithubCollector['pace'] = () => 1;
  return {
    name: 'github',
    refresh: (projectId, pr) => refresh(projectId, pr),
    read: (projectId) => read(projectId),
    pace: () => pace(),
    start(ctx) {
      const poller = githubPoller(ctx, { ...options, log });
      let timer: NodeJS.Timeout | undefined;
      let running: Promise<void> | undefined;
      let ticking = false;
      let stopped = false;
      const loop = () => {
        running = (async () => {
          let delay: number;
          ticking = true;
          try {
            delay = await poller.tick();
          } catch (err) {
            log(`poll failed: ${(err as Error).message}`);
            delay = options.activeMs ?? 60_000;
          } finally {
            ticking = false;
          }
          if (!stopped) timer = setTimeout(loop, delay);
        })();
      };
      loop();
      // #228: a refresh wakes the loop rather than wait out its sleep (up to wakeMs). A tick
      // under way sees the refresh when it picks its next sleep, and a pause is left to run out.
      const wake = () => {
        if (stopped || ticking) return;
        if ((options.now ?? (() => new Date()))().getTime() < poller.pausedUntil()) return;
        clearTimeout(timer);
        loop();
      };
      refresh = (projectId, pr) => {
        if (poller.refresh(projectId, pr)) wake();
      };
      // #269: one read for this machine's own change, refused under a pause rather than queued.
      read = (projectId) => {
        if (stopped || !poller.read(projectId)) return false;
        wake();
        return true;
      };
      pace = () => poller.pace();
      // #181: the budget is read on its own clock, so the meter stays current while polling waits.
      void poller.readQuota();
      const quota = setInterval(() => void poller.readQuota(), options.quotaMs ?? 60_000);
      return async () => {
        stopped = true;
        refresh = () => {};
        read = () => false;
        pace = () => 1;
        clearTimeout(timer);
        clearInterval(quota);
        await running;
      };
    },
  };
}

/** The GitHub collector, and a way for a route to say "read this repo now" (#228). */
export interface GithubCollector extends Collector {
  /**
   * Reads `projectId` at once and once more `followUpMs` later, as Approve & merge does so the
   * card leaves Review. With `pr`, the second read is skipped when the first already sees it
   * merged or closed. A pause for GitHub's limit or the reserve (#179) still runs its course.
   */
  refresh(projectId: string, pr?: number): void;
  /**
   * #269: reads `projectId` once, out of turn, for a change this machine just made (a push, a
   * session settling); the nudger coalesces those and spaces them out. False, and nothing
   * queued, while a pause holds or for a repo it doesn't read, so a pause spends nothing.
   */
  read(projectId: string): boolean;
  /** How much the budget stretches every interval (#179); 1 before it starts. */
  pace(): number;
}

export interface GithubPoller {
  /** Polls every repo that's due. Returns how long to sleep before the next tick. */
  tick(): Promise<number>;
  /** When polling resumes after GitHub asked us to wait, or 0. */
  pausedUntil(): number;
  /** Reads the budget with `gh api rate_limit` (free) and hands it to the meter (#181). */
  readQuota(): Promise<void>;
  /**
   * How much every interval is stretched to make the budget last (#179): 1 when it isn't,
   * Infinity below the reserve.
   */
  pace(): number;
  /**
   * #228: makes a repo due now and once more `followUpMs` later, without touching its
   * schedule. False for a repo the poller doesn't read. `tick()` still honours a pause.
   */
  refresh(projectId: string, pr?: number): boolean;
  /**
   * #269: makes a repo due now, once, with no follow-up. False for a repo the poller doesn't
   * read, and while a pause holds (GitHub's limit or the reserve): then nothing is queued.
   */
  read(projectId: string): boolean;
  /** Each repo's schedule, for tests and the manual script. */
  schedule(): ReadonlyMap<string, Readonly<RepoState>>;
}

export function githubPoller(ctx: CollectorContext, options: GithubOptions = {}): GithubPoller {
  const gh = options.gh ?? ((args) => run('gh', args));
  const now = options.now ?? (() => new Date());
  const activeMs = options.activeMs ?? 60_000;
  const quietMs = options.quietMs ?? 5 * 60_000;
  const slowMs = Math.max(options.slowMs ?? 15 * 60_000, quietMs);
  const probes = options.probes ?? true;
  const safetyMs = options.safetyMs ?? 60 * 60_000;
  const activeWindowMs = options.activeWindowMs ?? 60 * 60_000;
  const closedWindowMs = options.closedWindowMs ?? 48 * 60 * 60_000;
  const reserve = options.reserve ?? BUILT_IN_CONFIG.githubReserve;
  const concurrency = options.concurrency ?? 4;
  const wakeMs = options.wakeMs ?? 10_000;
  const followUpMs = options.followUpMs ?? 5_000;
  const log = options.log ?? (() => {});

  const repos = new Map<string, RepoState>();
  // #31: GitHub reads as well as its best repo this tick. A paced repo waits up to slowMs.
  const health = ctx.health('github', slowMs);
  let pausedUntil = 0;
  let pausedBy: RateLimitWait['kind'] = 'limited';
  // #274: the pause is the probes' own: GitHub's secondary limit refused them `refusals` times in
  // a row. Each refusal doubles the backoff from a minute, as GitHub's docs ask.
  let pausedByProbes = false;
  let refusals = 0;
  let firstRound = true;
  // #181: the budget as Signal's own queries and the free read see it, and Signal's share.
  const quota = quotaTracker({ reserve, now });
  const shareQuota = () => {
    const reading = quota.reading(now(), pausedUntil);
    if (reading) ctx.quota(reading);
  };
  let quotaFailing = false;
  // #179: the hour's budget, as the lowest `remaining` read before its reset; a high reading
  // never raises it. `first` and `own` say how much of the drop since the hour's first reading
  // was Signal's: the rest is the agents and other machines.
  //
  // #265: GitHub charges each GraphQL request to one of two counters, each with its own reset a
  // few seconds from the other's (docs/spikes/github-rate-limits.md). Mixed into one budget, the
  // gap between them (4,400 left on one, 3,300 on the other on 2026-11-05) read as 1,100 points
  // the agents had spent, a trend of hundreds a minute, and pacing went to its maximum for the
  // hour. So each counter, told apart by its reset, keeps its own hour, and is measured only
  // against the readings that came back on it.
  type Counter = {
    remaining: number;
    limit: number | null;
    resetMs: number;
    first: number;
    firstAt: number;
    own: number;
  };
  const counters = new Map<number, Counter>();
  let pacing = false;

  /** The counters whose hour hasn't reset yet, tightest first. */
  const live = (at: number): Counter[] => {
    for (const [resetMs] of counters) if (resetMs <= at) counters.delete(resetMs);
    return [...counters.values()].sort((a, b) => a.remaining - b.remaining);
  };
  /** The tightest counter: the reserve and the Field's hint go by it. */
  const tightest = (at: number): Counter | null => live(at)[0] ?? null;

  const note = (res: GhResponse) => {
    const read = rateLimitBudget(res);
    if (!read) return;
    const at = now().getTime();
    const cost = res.body?.data?.rateLimit?.cost ?? 0;
    live(at);
    const counter = counters.get(read.resetMs);
    if (!counter)
      counters.set(read.resetMs, { ...read, first: read.remaining, firstAt: at, own: 0 });
    else {
      counter.remaining = Math.min(counter.remaining, read.remaining);
      counter.own += cost;
      counter.limit = read.limit ?? counter.limit;
    }
  };

  /** Points a minute the rest of the account spends on `c` this hour; 0 until there's a trend. */
  const othersPerMinute = (c: Counter, at: number): number => {
    const minutes = (at - c.firstAt) / 60_000;
    if (minutes < TREND_MINUTES) return 0;
    return Math.max(0, c.first - c.remaining - c.own) / minutes;
  };

  /** Records a wait GitHub asked for, or the reserve calls for. True if polling should stop now. */
  const honour = (res: GhResponse, stderr: string): boolean => {
    note(res);
    const at = now().getTime();
    const low = tightest(at);
    const wait: RateLimitWait | null =
      rateLimitWait(res, new Date(at), { reserve, stderr }) ??
      (low && low.remaining < reserve
        ? { untilMs: low.resetMs, why: `${low.remaining} points left`, kind: 'reserve' }
        : null);
    if (!wait) return false;
    pauseFor(wait, at);
    return true;
  };

  const pauseFor = (wait: RateLimitWait, at: number, byProbes = false) => {
    // GitHub's own word wins over the reserve when both end at once.
    if (wait.untilMs > pausedUntil || (wait.untilMs === pausedUntil && wait.kind !== 'reserve')) {
      if (pausedUntil <= at)
        log(`pausing until ${new Date(wait.untilMs).toISOString()} (${wait.why})`);
      pausedUntil = wait.untilMs;
      pausedBy = wait.kind;
      pausedByProbes = byProbes;
    }
  };

  /**
   * #179: how much to stretch every interval so the points above the reserve last until the
   * reset. 1 while they will; above it when the schedule, at what each repo's polls cost, would
   * spend them sooner. What the rest of the account spends at its rate so far comes off first,
   * since the agents' work matters more than a fresher Signal. Never more than turns a minute
   * into the quiet wait, so the data thins out instead of stopping dead at the reserve.
   */
  const paceOn = (c: Counter, at: number): number => {
    const spare = c.remaining - reserve;
    if (spare <= 0) return Infinity;
    const minutes = (c.resetMs - at) / 60_000;
    // All of Signal's spend is counted against each counter, though it splits across both:
    // GitHub's choice of counter isn't known, so the guess errs toward leaving points. A repo
    // whose probes mostly say 304 (#268) spends on only that share of its checks.
    const wanted =
      minutes *
      [...repos.values()].reduce(
        (sum, s) => sum + (s.cost * s.readShare) / (s.intervalMs / 60_000),
        0,
      );
    const left = spare - othersPerMinute(c, at) * minutes;
    const most = slowMs / activeMs;
    return left <= 0 ? most : Math.min(most, Math.max(1, wanted / left));
  };

  /** The pace the most pressed counter calls for, and that counter (#265). */
  const pressed = (at: number): { p: number; on: Counter | null } => {
    let best: { p: number; on: Counter | null } = { p: 1, on: null };
    for (const c of live(at)) {
      const p = paceOn(c, at);
      if (p > best.p) best = { p, on: c };
    }
    return best;
  };
  const pace = (at: number): number => pressed(at).p;

  /**
   * When a repo polled at `at` is next due: its interval, paced. A paced wait never runs past the
   * quiet wait (#265: pacing multiplies the repo's own interval, so a quiet repo at four minutes
   * once waited an hour), nor past the reset when that's sooner.
   */
  const nextPoll = (at: number, intervalMs: number): number => {
    const { p, on } = pressed(at);
    // Below the reserve the pace is Infinity, and the pause says so instead.
    const stretching = p > 1 && Number.isFinite(p);
    if (stretching !== pacing) {
      pacing = stretching;
      log(
        pacing && on
          ? `pacing: ${on.remaining - reserve} points above the reserve until ${new Date(on.resetMs).toISOString()}, the rest of the account spending ${Math.round(othersPerMinute(on, at))} a minute; polls stretched ×${p.toFixed(1)}`
          : 'pacing off: the budget lasts until the reset',
      );
    }
    if (p === 1 || !on) return at + intervalMs;
    const ceiling = Number.isFinite(p) ? Math.min(on.resetMs, at + slowMs) : on.resetMs;
    return Math.min(at + intervalMs * p, Math.max(at + intervalMs, ceiling));
  };

  /** Why the poller is waiting and until when, for the Field's GitHub health (#179). */
  const pauseProblem = (): SourceProblem => {
    const until = new Date(pausedUntil).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    if (pausedByProbes)
      return {
        code: 'rate-limited',
        message: `GitHub's secondary rate limit refused Signal's probes${refusals > 1 ? ` ${refusals} times in a row` : ''}`,
        hint: `Signal backs off and probes again by ${until} on its own, waiting twice as long each time it's refused. The limit is per account, so a second Signal or a busy agent on the same GitHub sign-in adds to it.`,
      };
    if (pausedBy !== 'reserve')
      return {
        code: 'rate-limited',
        // #181: how much of the hour is gone, and how much was Signal's, when the meter knows.
        message: spentMessage(quota.reading(now(), pausedUntil)),
        hint: `Reading resumes by ${until} on its own. The GitHub meter in the Field's header shows who spent the hour.`,
      };
    const points = (n: number) => n.toLocaleString('en-US');
    const budget = tightest(now().getTime());
    const left = budget
      ? `${points(budget.remaining)}${budget.limit ? ` of ${points(budget.limit)}` : ''} GitHub points are left this hour. `
      : '';
    return {
      code: 'reserve',
      message: `Signal paused until ${until} to leave GitHub quota for agents`,
      hint: `${left}Signal keeps the last ${points(reserve)} for agents and other machines, and reads again at ${until} on its own. \`githubReserve\` in config.local.json sets how many. The GitHub meter in the Field's header shows who spent the hour.`,
    };
  };

  const query = async (args: string[], tally?: { points: number }) => {
    const result = await gh(['api', 'graphql', '-i', ...args]);
    const res = parseGhOutput(result.stdout);
    quota.observe(res);
    if (tally) tally.points += res.body?.data?.rateLimit?.cost ?? 0;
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
    tally: { points: number },
  ): Promise<Map<number, EpicRead> | undefined> => {
    const epics = openEpics(id, nodes);
    if (epics.length === 0) return new Map();
    for (const relations of [true, false]) {
      const res = await query(['-f', `query=${epicQuery(epics, relations)}`, ...vars], tally);
      const data = res.res.body?.data?.repository as unknown as EpicData | null | undefined;
      if (res.result.exitCode === 0 && data)
        return new Map(epics.map((n) => [n, toEpicRead(id, data[`e${n}`] ?? null, relations)]));
      const unknownField = res.res.body?.errors?.some((e) => /blockedBy/.test(e.message));
      if (!relations || !unknownField || res.limited) break;
    }
    log(`${id}: couldn't read its epics' sub-issues; keeping what was stored`);
    return undefined;
  };

  /** How one repo's poll went: read, told to wait, or failed and why. */
  type Outcome = 'ok' | 'limited' | SourceProblem;
  const isTimeout = (o: Outcome) => typeof o === 'object' && o.code === 'timeout';

  /**
   * One repo's read, and its refreshes (#228) settled: those asked for before the read began
   * are answered by it, and once every PR they wait on reads merged or closed the follow-up
   * isn't needed. One asked for during the read stays, as the read may predate the merge.
   */
  const pollRepo = async (id: string, state: RepoState, at: number): Promise<Outcome> => {
    const outcome = await readRepo(id, state, state.nextAt > at);
    state.soon = state.soon.filter((t) => t > at);
    if (outcome === 'ok' && state.awaiting.size > 0) {
      const pulls = ctx.snapshot().pulls;
      for (const n of state.awaiting)
        if (pulls[pullKey(id, n)]?.state !== 'open') state.awaiting.delete(n);
      if (state.awaiting.size === 0) state.soon = [];
    }
    if (state.soon.length === 0) state.awaiting.clear();
    return outcome;
  };

  /**
   * #268: asks both probes whether the repo moved. `same` only when both said 304; `etags` are
   * what to ask with next time, kept by the caller only once a full read has seen the change.
   * 'limited' when GitHub said to wait (a secondary limit's Retry-After counts 304s too).
   */
  const probeRepo = async (
    id: string,
    state: RepoState,
  ): Promise<
    { same: boolean; answered: boolean; etags: RepoState['etags']; late?: RunResult } | 'limited'
  > => {
    const paths = probePaths(id);
    const names = Object.keys(paths) as ProbeName[];
    const answers = await Promise.all(names.map((n) => probe(gh, paths[n], state.etags[n])));
    const etags = { ...state.etags };
    for (const [i, answer] of answers.entries()) {
      // REST readings feed the meter's core bucket; they never touch the GraphQL counters.
      quota.observe(answer.res);
      if (answer.kind === 'changed') {
        if (answer.etag) etags[names[i]!] = answer.etag;
        else delete etags[names[i]!];
      }
      if (answer.kind === 'failed') {
        // Only a secondary limit stops the poller: the core hour running out costs probes, not
        // GraphQL, so the repo is simply read in full as it was before probes.
        const at = now().getTime();
        const wait = rateLimitWait(answer.res, new Date(at), { reserve: 0, stderr: answer.stderr });
        if (wait?.kind === 'retry-after' || secondaryLimited(answer)) {
          // #274: at least GitHub's Retry-After, and at least a minute doubled for each refusal
          // in a row, so a second Signal on the account backs off as well as this one.
          refusals++;
          const backoff = Math.min(60_000 * 2 ** (refusals - 1), PROBE_BACKOFF_MOST);
          const untilMs = Math.max(wait?.kind === 'retry-after' ? wait.untilMs : 0, at + backoff);
          const why = `secondary rate limit on the probes, ${refusals} in a row; backing off ${Math.round((untilMs - at) / 1000)}s`;
          pauseFor({ untilMs, why, kind: 'retry-after' }, at, true);
          return 'limited';
        }
      } else {
        // #274: GitHub may ask to be polled less often; never more often than every activeMs.
        const asked = pollIntervalMs(answer.res);
        if (asked) state.probeMs = Math.max(activeMs, asked);
      }
    }
    refusals = 0;
    return {
      same: answers.every((a) => a.kind === 'same'),
      answered: answers.every((a) => a.kind !== 'failed'),
      etags,
      late: answers.map((a) => (a.kind === 'failed' ? a.late : undefined)).find(Boolean),
    };
  };

  /** Moves a repo's `readShare` toward 1 for a check that read in full, toward 0 for a skip. */
  const shareOf = (state: RepoState, read: boolean) =>
    state.readShare * (1 - SHARE_WEIGHT) + (read ? SHARE_WEIGHT : 0);

  /** A repo whose read failed waits twice as long for the next, up to the quiet wait. */
  const backOff = (id: string, state: RepoState, why: string) => {
    if (!state.failing) log(`${id}: ${why}; backing off`);
    state.failing = true;
    state.intervalMs = Math.min(state.intervalMs * 2, quietMs);
    state.nextAt = now().getTime() + state.intervalMs;
  };

  const readRepo = async (id: string, state: RepoState, outOfTurn: boolean): Promise<Outcome> => {
    const [owner, name] = id.split('/') as [string, string];
    // #228: a refresh reads out of turn; with nothing new, the repo keeps the schedule it had.
    const scheduled = { nextAt: state.nextAt, intervalMs: state.intervalMs };

    // #268: ask first. A 304 from both is trusted only after a full read since the start, within
    // the hourly safety read, with no PR's mergeability still being worked out, and never for a
    // refresh, which was asked for because something just changed.
    const probed = probes ? await probeRepo(id, state) : null;
    if (probed === 'limited') {
      state.nextAt = pausedUntil;
      return 'limited';
    }
    // #331: gh hung on the probe, so the full read isn't started just to hang behind it.
    if (probed?.late) {
      backOff(id, state, probed.late.stderr);
      return ghProblem(probed.late);
    }
    const checkedAt = now().getTime();
    if (
      probed?.same &&
      !outOfTurn &&
      state.readAt > 0 &&
      !state.unsettled &&
      checkedAt - state.readAt < safetyMs
    ) {
      state.readShare = shareOf(state, false);
      // #274: nothing moved, and asking cost nothing, so ask again at GitHub's pace: a quiet repo
      // is probed as often as an active one. Pacing still stretches it, for the read it may lead to.
      state.intervalMs = state.probeMs;
      state.nextAt = Math.max(nextPoll(checkedAt, state.intervalMs), pausedUntil);
      return 'ok';
    }

    const since = new Date(now().getTime() - closedWindowMs).toISOString();
    const vars = ['-f', `owner=${owner}`, '-f', `name=${name}`];
    const tally = { points: 0 };
    const first = await query(
      ['-f', `query=${REPO_QUERY}`, ...vars, '-f', `since=${since}`],
      tally,
    );
    const repo = first.res.body?.data?.repository;
    if (first.result.exitCode !== 0 || !repo) {
      if (first.limited) {
        // Not a failure: try again as soon as the wait is over.
        state.nextAt = pausedUntil;
        return 'limited';
      }
      backOff(id, state, problem(first.result, first.res));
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
      const next = await query(
        ['-f', `query=${OPEN_PAGE_QUERY}`, ...vars, '-f', `after=${page.pageInfo.endCursor}`],
        tally,
      );
      const more = next.res.body?.data?.repository?.open;
      if (next.result.exitCode !== 0 || !more) {
        complete = false;
        break;
      }
      open.push(...more.nodes);
      page = more;
    }

    const links = await readEpics(id, vars, open, tally);
    if (tally.points > 0) state.cost = tally.points;
    const events = diffGithub(ctx.snapshot(), id, repo, open, complete, startOfDay(now()), links);
    if (events.length > 0) ctx.publish(...events);

    // #268: the read has seen whatever the probes saw move, so their ETags can be kept now. A
    // read that failed above keeps the old ones, and the next probe says "changed" again.
    const at = now().getTime();
    if (probed) state.etags = probed.etags;
    state.readAt = at;
    state.readShare = shareOf(state, true);
    state.activeUntil = activeUntil(id, repo, open, activeWindowMs, startOfDay(now()));
    state.unsettled = Object.values(ctx.snapshot().pulls).some(
      (p) => p.projectId === id && p.state === 'open' && p.mergeable === 'unknown',
    );

    if (outOfTurn && events.length === 0) {
      Object.assign(state, scheduled);
      return 'ok';
    }
    const active = events.length > 0 || at <= state.activeUntil;
    // #274: a read the probes didn't ask for (the safety read, an unsettled PR) leaves the next
    // check a free probe at GitHub's pace. Without probes (off, or one failed), or when a list
    // moved for something the Field doesn't show, a quiet repo doubles its wait as it did (#268),
    // so a list that keeps moving can't turn into a GraphQL read every minute.
    state.intervalMs = active
      ? activeMs
      : probed?.answered && probed.same
        ? state.probeMs
        : Math.min(Math.max(state.intervalMs, activeMs) * 2, quietMs);
    state.nextAt = Math.max(nextPoll(at, state.intervalMs), pausedUntil);
    return 'ok';
  };

  return {
    async tick() {
      const at = now().getTime();
      if (at < pausedUntil) {
        health.fail(pauseProblem());
        return pausedUntil - at;
      }

      const ids = githubProjects(ctx.snapshot());
      // Nothing to ask GitHub about is not a failure: there's simply no GitHub data.
      if (ids.length === 0) health.ok();
      for (const id of repos.keys()) if (!ids.includes(id)) repos.delete(id);
      for (const id of ids)
        if (!repos.has(id))
          repos.set(id, {
            nextAt: 0,
            intervalMs: activeMs,
            failing: false,
            cost: POLL_COST_GUESS,
            soon: [],
            awaiting: new Set(),
            etags: {},
            readAt: 0,
            activeUntil: 0,
            unsettled: false,
            readShare: 1,
            probeMs: activeMs,
          });

      const due = [...repos]
        .filter(([, s]) => dueAt(s) <= at)
        .sort((a, b) => dueAt(a[1]) - dueAt(b[1]));
      const outcomes: Outcome[] = [];
      let hung: SourceProblem | null = null;
      for (let i = 0; i < due.length; i += concurrency) {
        if (now().getTime() < pausedUntil) break;
        const batch = due.slice(i, i + concurrency);
        const read = await Promise.all(batch.map(([id, s]) => pollRepo(id, s, at)));
        outcomes.push(...read);
        const late = read.findIndex(isTimeout);
        if (late < 0) continue;
        const said = read[late] as SourceProblem;
        hung = { ...said, message: `${batch[late]![0]}: ${said.message}` };
        // #331: a whole batch hung, so gh hangs for everyone: say so now, and read the rest on
        // the next tick, rather than wait out a limit for every batch first.
        if (read.every(isTimeout)) break;
      }
      // A read that came back is fresh even when it also started a pause: record it, then say
      // why Signal stops reading and when it starts again (#179).
      const paused = now().getTime() < pausedUntil;
      if (outcomes.includes('ok')) health.ok();
      if (paused || (outcomes.includes('limited') && !outcomes.includes('ok')))
        health.fail(pauseProblem());
      else if (!outcomes.includes('ok')) {
        const failed = outcomes.filter((o): o is SourceProblem => typeof o === 'object');
        // A tool or network failure says more than one repo's own trouble.
        const worst = failed.find((p) => p.code !== 'repo') ?? failed[0];
        if (worst) health.fail(worst);
      }
      // #331: a gh that never came back is said even when other repos read well.
      if (hung && !paused && outcomes.includes('ok')) health.fail(hung);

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
      const soonest = Math.min(...[...repos.values()].map(dueAt), later + wakeMs);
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
    pace: () => pace(now().getTime()),
    refresh(projectId, pr) {
      const state = repos.get(projectId);
      if (!state) return false;
      const at = now().getTime();
      state.soon = [...state.soon, at, at + followUpMs].sort((a, b) => a - b);
      if (pr !== undefined) state.awaiting.add(pr);
      return true;
    },
    read(projectId) {
      const state = repos.get(projectId);
      const at = now().getTime();
      if (!state || at < pausedUntil) return false;
      // One already due now covers it.
      if (!state.soon.some((t) => t <= at)) state.soon = [at, ...state.soon];
      return true;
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
 * `diffPulls`'. `links` are the open epics' sub-issues (#164), with how many the read missed
 * (#298); undefined keeps the stored ones.
 */
export function diffGithub(
  state: Snapshot,
  projectId: string,
  repo: RepoData,
  open: RepoData['open']['nodes'],
  complete: boolean,
  midnight: Date = startOfDay(new Date()),
  links?: ReadonlyMap<number, EpicRead>,
): SignalEvent[] {
  const events: SignalEvent[] = [];
  const seen = new Set<number>();
  const upsert = (fresh: Issue) => {
    seen.add(fresh.n);
    const current = state.issues[issueKey(projectId, fresh.n)];
    const read: Partial<EpicRead> | undefined =
      fresh.state !== 'open'
        ? undefined
        : links
          ? links.get(fresh.n)
          : current && { links: current.subIssueLinks, unread: current.subIssuesUnread };
    const next: Issue = {
      ...fresh,
      claimedBy: current?.claimedBy ?? null,
      claimedAt: current?.claimedAt ?? null,
      ...(read?.links ? { subIssueLinks: read.links } : {}),
      ...(read?.links && read.unread ? { subIssuesUnread: read.unread } : {}),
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
  const project = defaultBranchMoved(state.projects[projectId], repo);
  if (project) events.push({ kind: 'project.upserted', project });
  return events;
}

/**
 * The project with the default branch GitHub names now (#200), when that's news; else null. The
 * collector owns `defaultBranch`, and the registry's scans keep it (`diffRegistry`). A repo with
 * no commits has no default branch to name, and changes nothing.
 */
export function defaultBranchMoved(project: Project | undefined, repo: RepoData): Project | null {
  const name = repo.defaultBranchRef?.name;
  if (!project || !name || project.defaultBranch === name) return null;
  return { ...project, defaultBranch: name };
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
  ].map((node) => toPullRequest(projectId, node, repo.defaultBranchRef?.name));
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

/**
 * Until when a repo counts as active: its newest change plus `windowMs`. Infinity while something
 * is about to change: a CI run not finished, a PR whose checks are running, or whose mergeability
 * GitHub is still working out. Those keep it at a minute's wait until they settle.
 */
function activeUntil(
  projectId: string,
  repo: RepoData,
  open: RepoData['open']['nodes'],
  windowMs: number,
  midnight: Date,
): number {
  const runs = toCiRuns('', repo);
  if (runs.some((r) => r.status !== 'completed')) return Infinity;
  const pulls = (repo.openPulls?.nodes ?? []).map((p) => toPullRequest(projectId, p));
  if (
    pulls.some(
      (p) => p.mergeable === 'unknown' || p.checks === 'pending' || p.checks === 'expected',
    )
  )
    return Infinity;
  const times = [
    ...pulls.map((p) => p.updatedAt),
    ...(repo.mergedPulls?.nodes ?? [])
      .filter((p) => p.mergedAt && Date.parse(p.mergedAt) >= midnight.getTime())
      .map((p) => p.updatedAt),
    ...open.map((i) => i.updatedAt),
    ...(repo.closed?.nodes ?? []).map((i) => i.updatedAt),
    ...runs.map((r) => r.updatedAt),
  ];
  const newest = Math.max(0, ...times.map((t) => Date.parse(t)).filter(Number.isFinite));
  return newest > 0 ? newest + windowMs : 0;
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
    JSON.stringify(a.subIssueLinks) === JSON.stringify(b.subIssueLinks) &&
    a.subIssuesUnread === b.subIssuesUnread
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
