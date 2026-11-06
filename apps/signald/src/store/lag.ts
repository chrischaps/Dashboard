import {
  LAG_CEILING_MS,
  LAG_FLOOR_MS,
  LAG_SOURCES,
  LAG_TARGET_P90_MS,
  lagMissed,
  lagStats,
  type GithubLag,
  type GithubQuota,
  type LagKind,
  type LagSource,
  type SignalEvent,
} from '@signal/shared';

// The lag meter (#275). The store hands it every event it applies, with the rows the event is
// about to replace; it keeps one sample per GitHub change: when Signal saw it minus when GitHub
// says it happened. These are spike #267's rules (docs/spikes/github-lag.mjs), kept here in one
// place: a change to one is a change to both, and `lag.test.ts` holds the spike's samples.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A start's first reads: changes from before it seen this soon after it measure the time off. */
const FIRST_READS_MS = 15 * 60_000;
/** The first quota reading lands after the first reads begin, by up to this. */
const START_LEAD_MS = 60_000;
/** Quota readings come at least hourly while Signal runs: a longer gap is a sleep. */
const WAKE_GAP_MS = 70 * 60_000;
/** A claim may be pushed a little after the PR or label it explains. */
const CLAIM_SLACK_MS = 60_000;

export interface Sample {
  kind: LagKind;
  source: LagSource;
  /** When GitHub says it changed. */
  ghMs: number;
  /** When Signal saw it. */
  ms: number;
  /** `ms - ghMs`, a small negative (a claimant's clock) clamped to 0. */
  lag: number;
}

/** What an event is about to replace, read from the store's tables before it writes. */
export interface LagBefore {
  /** The issue row `issue.updated` replaces; null when it's new. */
  issue?: { updatedAt: string; state: string; labels: readonly string[] } | null;
  /** The repo's runs `ci.runs` replaces, by id; null when Signal holds none for it. */
  runs?: ReadonlyMap<number, { status: string; conclusion: string | null }> | null;
}

export interface LagMeterOptions {
  /** This machine's name as claims carry it (`MSI` in `MSI-1793917470-9483`). */
  host: string;
  /** When signald started: a start, as the spike marks one. Null in a replay of a log. */
  startedAt: number | null;
  /** Who holds a claim, from the issue table, for a claim taken before this signald started. */
  claimedBy?: (projectId: string, n: number) => string | null;
}

/** `MSI-1793917470-9483` → `MSI`. */
const machineOf = (by: string | null | undefined): string | null =>
  String(by ?? '')
    .split('-')[0]!
    .toUpperCase() || null;

export class LagMeter {
  private readonly host: string;
  private readonly claimedBy: (projectId: string, n: number) => string | null;
  private samples: Sample[] = [];
  private starts: number[] = [];
  private lastQuota: number | null = null;
  private readonly since: number | null;
  /** Each claim seen, by `project#n`: which machine and when, to say whose a PR is. */
  private readonly claims = new Map<string, { by: string; ms: number }[]>();
  /** Repos whose runs Signal has read once: the first read has nothing to diff against. */
  private readonly ciRead = new Set<string>();

  constructor(options: LagMeterOptions) {
    this.host = options.host.toUpperCase();
    this.claimedBy = options.claimedBy ?? (() => null);
    this.since = options.startedAt;
    if (options.startedAt !== null) this.start(options.startedAt);
  }

  /**
   * A quota reading, published or not. A reading after more than 70 minutes without one is a
   * wake. Replaying a log, where nothing says when signald started, the spike's other marks
   * count too: the log's first reading, and "Signal's 0" in the middle of GitHub's hour (a
   * fresh signald has spent nothing; a running one has, unless the hour has only just begun).
   * A live meter knows its start, and a signald paused all hour is at 0 without restarting.
   */
  quota(q: GithubQuota, ms: number): void {
    const woke = this.lastQuota !== null && ms - this.lastQuota > WAKE_GAP_MS;
    const reset = q.graphql ? Date.parse(q.graphql.resetAt) : NaN;
    const fresh =
      this.since === null &&
      (this.lastQuota === null || (q.signalUsed === 0 && reset - ms < 58 * 60_000));
    if (woke || fresh) this.start(ms);
    this.lastQuota = ms;
  }

  /** One applied event, seen at `ms`. */
  observe(e: SignalEvent, ms: number, before: LagBefore = {}): void {
    switch (e.kind) {
      case 'pr.opened': {
        // Agents open every PR here; the claim on the issue it closes names the machine.
        const pr = e.pr;
        const source =
          pr.issueN === null
            ? 'unknown'
            : this.where(this.holder(pr.projectId, pr.issueN, Date.parse(pr.createdAt)));
        this.add('pr.opened', source, pr.createdAt, ms);
        return;
      }
      case 'pr.merged':
        this.add('pr.merged', 'chris', e.pr.mergedAt, ms);
        return;
      case 'claim.taken': {
        const key = `${e.projectId}#${e.n}`;
        (this.claims.get(key) ?? this.claims.set(key, []).get(key)!).push({
          by: e.by,
          ms: Date.parse(e.at),
        });
        this.add('claim.taken', this.where(machineOf(e.by)), e.at, ms);
        return;
      }
      case 'issue.updated': {
        const i = e.issue;
        const was = before.issue ?? null;
        // A claim's stub or a close Signal made itself carries Signal's clock (#275); Signal
        // folding its own claims in leaves updatedAt where it was. Neither is GitHub's change.
        if (e.local || !i.updatedAt || was?.updatedAt === i.updatedAt) return;
        // What changed says who changed it.
        let kind: LagKind;
        if (
          !was &&
          i.createdAt &&
          Math.abs(Date.parse(i.createdAt) - Date.parse(i.updatedAt)) < 60_000
        )
          kind = 'issue.filed';
        else if (was && was.state !== i.state && i.state === 'closed') kind = 'issue.closed';
        else if (was && !was.labels.includes('claimed') && i.labels.includes('claimed'))
          kind = 'issue.claimed';
        else kind = 'issue.edited';
        const source: LagSource =
          kind === 'issue.filed'
            ? i.labels.includes('requested')
              ? 'request'
              : 'other'
            : kind === 'issue.closed'
              ? 'chris'
              : kind === 'issue.claimed'
                ? this.where(this.holder(i.projectId, i.n, Date.parse(i.updatedAt)))
                : 'other';
        this.add(kind, source, i.updatedAt, ms);
        return;
      }
      case 'ci.runs': {
        const first = !this.ciRead.has(e.projectId) && !before.runs?.size;
        this.ciRead.add(e.projectId);
        if (first) return; // the first read: no "before" to diff against
        for (const run of e.runs) {
          const old = before.runs?.get(run.id);
          if (old && old.status === run.status && old.conclusion === run.conclusion) continue;
          const kind = run.status === 'completed' ? 'ci.finished' : 'ci.started';
          this.add(kind, 'ci', kind === 'ci.started' && !old ? run.createdAt : run.updatedAt, ms);
        }
        return;
      }
      default:
        return;
    }
  }

  /** Every sample kept, oldest first: for tests and the replay. */
  kept(): readonly Sample[] {
    return this.samples;
  }

  /** The last hour and the last day at `now`, per source and kind, against the targets. */
  report(now: number): GithubLag {
    this.prune(now);
    const inHour = (s: Sample) => s.ms > now - HOUR_MS && s.ms <= now;
    const inDay = (s: Sample) => s.ms > now - DAY_MS && s.ms <= now;
    const stats = (pick: (s: Sample) => boolean) => ({
      hour: lagStats(this.samples.filter((s) => pick(s) && inHour(s)).map((s) => s.lag)),
      day: lagStats(this.samples.filter((s) => pick(s) && inDay(s)).map((s) => s.lag)),
    });
    const all = stats(() => true);
    const sources = LAG_SOURCES.map((source) => {
      const { hour, day } = stats((s) => s.source === source);
      const targetMs = LAG_TARGET_P90_MS[source];
      return { source, hour, day, targetMs, missed: lagMissed(hour, targetMs) };
    });
    const kinds: GithubLag['kinds'] = {};
    for (const kind of new Set(this.samples.map((s) => s.kind)))
      kinds[kind] = stats((s) => s.kind === kind);
    const since = this.since ?? this.samples[0]?.ms ?? now;
    return {
      at: new Date(now).toISOString(),
      since: new Date(Math.max(since, this.starts.at(-1) ?? since)).toISOString(),
      ...all,
      sources,
      kinds,
    };
  }

  private add(
    kind: LagKind,
    source: LagSource,
    ghTime: string | null | undefined,
    ms: number,
  ): void {
    if (!ghTime) return;
    const ghMs = Date.parse(ghTime);
    if (Number.isNaN(ghMs)) return;
    const raw = ms - ghMs;
    // Clock skew below, a first read of a newly tracked repo above.
    if (raw < LAG_FLOOR_MS || raw > LAG_CEILING_MS) return;
    if (this.starts.some((s) => this.onStart(s, ghMs, ms))) return;
    this.samples.push({ kind, source, ghMs, ms, lag: Math.max(0, raw) });
    if (this.samples[0]!.ms <= ms - DAY_MS) this.prune(ms);
  }

  /** A change from before start `s`, seen on its first reads: time Signal was off. */
  private onStart(s: number, ghMs: number, ms: number): boolean {
    return ghMs < s && ms >= s - START_LEAD_MS && ms - s < FIRST_READS_MS;
  }

  private start(s: number): void {
    this.starts.push(s);
    // The first quota reading can come a little after the first reads it explains.
    this.samples = this.samples.filter((x) => !this.onStart(s, x.ghMs, x.ms));
  }

  /** The machine holding `project#n` at `beforeMs`, from the claims seen or the issue table. */
  private holder(projectId: string, n: number, beforeMs: number): string | null {
    const seen = this.claims.get(`${projectId}#${n}`);
    if (!seen) return machineOf(this.claimedBy(projectId, n));
    let best: { by: string; ms: number } | null = null;
    for (const c of seen)
      if (c.ms <= beforeMs + CLAIM_SLACK_MS && (!best || c.ms > best.ms)) best = c;
    return best ? machineOf(best.by) : null;
  }

  private where(machine: string | null): LagSource {
    return machine === null ? 'unknown' : machine === this.host ? 'here' : 'elsewhere';
  }

  private prune(now: number): void {
    // Samples arrive in the order Signal saw them, so the old ones are at the front.
    let old = 0;
    while (old < this.samples.length && this.samples[old]!.ms <= now - DAY_MS) old++;
    if (old) this.samples = this.samples.slice(old);
    this.starts = this.starts.filter((s) => s > now - DAY_MS - FIRST_READS_MS);
  }
}
