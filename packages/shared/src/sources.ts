// Source health (#31): how each collector last fared, so the screen says when data is missing,
// failing or old instead of going blank. Real data only: a pane that can't be current says so.

/** The collectors whose data the screen shows. */
export type SourceName = 'registry' | 'git' | 'github' | 'claims' | 'sessions' | 'vault' | 'usage';

export const SOURCE_NAMES: readonly SourceName[] = [
  'registry',
  'git',
  'github',
  'claims',
  'sessions',
  'vault',
  'usage',
];

/** How each source is named on screen. */
export const SOURCE_LABEL: Record<SourceName, string> = {
  registry: 'projects',
  git: 'git',
  github: 'GitHub',
  claims: 'claims',
  sessions: 'sessions',
  vault: 'Vault',
  usage: 'usage',
};

/** What went wrong, and what Chris can do about it. */
export interface SourceProblem {
  /** Stable, for tests and for telling one failure from the next: `signed-out`, `offline`… */
  code: string;
  /** One line, e.g. "gh isn't signed in". */
  message: string;
  /** The fix, e.g. "Run `gh auth login`, then wait a minute." */
  hint: string;
}

export interface SourceHealth {
  source: SourceName;
  state: 'ok' | 'error';
  /** When the source last read successfully: how old its data is. Null if it never has. */
  okAt: string | null;
  /** When it last tried, whatever happened. */
  checkedAt: string;
  /** How often it reads when well. Data older than `staleAfter(everyMs)` is stale. */
  everyMs: number;
  problem: SourceProblem | null;
}

/** Each source's latest health, kept in signald's memory (it's this process's, not history). */
export type Sources = Partial<Record<SourceName, SourceHealth>>;

/** Data is stale once it has missed two reads, and never sooner than a minute and a half. */
export const staleAfter = (everyMs: number): number => Math.max(2 * everyMs, 90_000);

/**
 * What the screen should say about some data:
 *   waiting  no source has reported yet (signald is starting, or the line is down from the start)
 *   fresh    read recently
 *   stale    the source is well but hasn't read for a while (or the line to signald is down)
 *   error    the source is failing; `ageMs` is how old the data it kept is, null if it has none
 */
export type Freshness =
  | { kind: 'waiting' }
  | { kind: 'fresh'; ageMs: number }
  | { kind: 'stale'; ageMs: number; source: SourceName }
  | { kind: 'error'; ageMs: number | null; source: SourceName; problem: SourceProblem };

/** One source's freshness at `now` (ms since the epoch). */
export function freshness(health: SourceHealth | undefined, now: number): Freshness {
  if (!health) return { kind: 'waiting' };
  const ageMs = health.okAt === null ? null : Math.max(0, now - Date.parse(health.okAt));
  if (health.state === 'error' && health.problem)
    return { kind: 'error', ageMs, source: health.source, problem: health.problem };
  if (ageMs === null) return { kind: 'waiting' };
  if (ageMs > staleAfter(health.everyMs)) return { kind: 'stale', ageMs, source: health.source };
  return { kind: 'fresh', ageMs };
}

const RANK: Record<Freshness['kind'], number> = { fresh: 0, waiting: 1, stale: 2, error: 3 };

/**
 * The freshness of data that several sources feed: the worst of them, and among equals the
 * oldest. A pane is only as current as the least current thing it shows.
 */
export function worstFreshness(
  sources: Sources,
  names: readonly SourceName[],
  now: number,
): Freshness {
  let worst: Freshness | null = null;
  for (const name of names) {
    const f = freshness(sources[name], now);
    if (
      !worst ||
      RANK[f.kind] > RANK[worst.kind] ||
      (RANK[f.kind] === RANK[worst.kind] && older(f, worst))
    )
      worst = f;
  }
  return worst ?? { kind: 'waiting' };
}

function older(a: Freshness, b: Freshness): boolean {
  const age = (f: Freshness) => ('ageMs' in f ? (f.ageMs ?? Infinity) : 0);
  return age(a) > age(b);
}

/** A data age in words: `just now`, `40 s`, `12 min`, `3 h`, `2 d`. */
export function ageText(ms: number): string {
  if (ms < 10_000) return 'just now';
  if (ms < 60_000) return `${Math.floor(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} h`;
  return `${Math.floor(ms / 86_400_000)} d`;
}

/**
 * Whether two reports differ in what they'd show: the state or the problem. A report that only
 * moves the clock rides the heartbeat instead of becoming an event.
 */
export function sameHealth(a: SourceHealth | undefined, b: SourceHealth): boolean {
  return (
    a !== undefined &&
    a.state === b.state &&
    a.problem?.code === b.problem?.code &&
    a.problem?.message === b.problem?.message
  );
}
