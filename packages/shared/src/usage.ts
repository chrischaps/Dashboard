// Claude usage (#88): how much of the session (5-hour) and weekly windows is used, and when
// each resets. The numbers are the `rate_limits` block Claude Code hands its status line
// command; a status-line hook (scripts/usage-hook.sh) writes that input to
// `<usage dir>/<host>.json`, and signald's usage collector reads the newest file.

/** One limit window, as the status line reports it. */
export interface UsageWindow {
  /** 0 to 100; a decimal. */
  usedPct: number;
  /** When the window resets; null when the status line gave no time. */
  resetsAt: string | null;
}

/** One reading of the limits. */
export interface UsageReading {
  /** Where it came from: always the status line today; the meter says so. */
  source: 'statusline';
  /** The machine whose Claude Code wrote it. */
  host: string;
  /** When Claude Code wrote it (the file's mtime): how old the numbers are. */
  observedAt: string;
  /** The 5-hour window; null when Claude Code left it out (it drops a window once it resets). */
  session: UsageWindow | null;
  week: UsageWindow | null;
  /** A weekly limit per model tier (`seven_day_<tier>`), when one applies. Usually empty. */
  tiers: Record<string, UsageWindow>;
}

/** The usage picture: the latest reading, and the session window's hourly peaks for a week. */
export interface Usage {
  latest: UsageReading | null;
  /** Peak session-window % per hour, keyed by the hour's start (ISO, UTC), the last 7 days. */
  hours: Record<string, number>;
}

export const emptyUsage = (): Usage => ({ latest: null, hours: {} });

/** How long the hourly history reaches back. */
export const USAGE_HISTORY_HOURS = 24 * 7;

/** A reading older than this is stale: no Claude Code session has drawn a status line since. */
export const USAGE_STALE_MS = 15 * 60_000;

/** The hour a moment falls in, as `hours` keys it. */
export function usageHour(at: string): string {
  const d = new Date(at);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

/**
 * The usage after a reading: it becomes the latest (unless it's older than the one held), its
 * session % raises its hour's peak, and hours more than a week before it fall away. signald's
 * store does the same in SQLite, so a client that applies every reading matches a snapshot.
 */
export function withReading(usage: Usage, reading: UsageReading): Usage {
  const latest =
    usage.latest && usage.latest.observedAt > reading.observedAt ? usage.latest : reading;
  const hours = { ...usage.hours };
  if (reading.session) {
    const hour = usageHour(reading.observedAt);
    hours[hour] = Math.max(hours[hour] ?? 0, reading.session.usedPct);
  }
  const floor = usageFloor(latest.observedAt);
  for (const hour of Object.keys(hours)) if (hour < floor) delete hours[hour];
  return { latest, hours };
}

/** The oldest hour a week of history keeps, counted back from a reading. */
export function usageFloor(observedAt: string): string {
  const hour = new Date(usageHour(observedAt)).getTime();
  return new Date(hour - (USAGE_HISTORY_HOURS - 1) * 3_600_000).toISOString();
}

/** How full a window looks: quiet with headroom, amber past 75%, red past 90%. */
export type UsageTone = 'quiet' | 'amber' | 'red';

export function usageTone(pct: number): UsageTone {
  return pct >= 90 ? 'red' : pct >= 75 ? 'amber' : 'quiet';
}

/** What a meter bar can honestly show at `now`. */
export type WindowView =
  | { state: 'none' }
  /** The window reset after the reading: its number is gone, and the next one isn't known. */
  | { state: 'reset' }
  | { state: 'ok'; usedPct: number; tone: UsageTone; resetsInMs: number | null };

export function windowView(window: UsageWindow | null, now: number): WindowView {
  if (!window) return { state: 'none' };
  const resets = window.resetsAt ? Date.parse(window.resetsAt) : null;
  if (resets !== null && resets <= now) return { state: 'reset' };
  return {
    state: 'ok',
    usedPct: window.usedPct,
    tone: usageTone(window.usedPct),
    resetsInMs: resets === null ? null : resets - now,
  };
}

/** none: no reading yet; stale: older than `USAGE_STALE_MS`; live otherwise. */
export function usageFreshness(usage: Usage, now: number): 'none' | 'stale' | 'live' {
  if (!usage.latest) return 'none';
  return now - Date.parse(usage.latest.observedAt) > USAGE_STALE_MS ? 'stale' : 'live';
}

/** The last week of session peaks, oldest first, one per hour ending at `now`'s hour; null for an hour with no reading. */
export function usageSparkline(usage: Usage, now: number): (number | null)[] {
  const last = new Date(usageHour(new Date(now).toISOString())).getTime();
  const out: (number | null)[] = [];
  for (let i = USAGE_HISTORY_HOURS - 1; i >= 0; i--) {
    const hour = new Date(last - i * 3_600_000).toISOString();
    out.push(usage.hours[hour] ?? null);
  }
  return out;
}

/**
 * The reading in a status line's input JSON, or null when it has no `rate_limits` (an API-key
 * login, or before a session's first response). `resets_at` is Unix epoch seconds.
 */
export function parseStatusLine(
  input: unknown,
  host: string,
  observedAt: string,
): UsageReading | null {
  const limits = (input as { rate_limits?: unknown } | null)?.rate_limits;
  if (!limits || typeof limits !== 'object') return null;
  const windows = limits as Record<string, unknown>;
  const tiers: Record<string, UsageWindow> = {};
  for (const [key, value] of Object.entries(windows)) {
    const tier = /^seven_day_(\w+)$/.exec(key)?.[1];
    const w = tier ? toWindow(value) : null;
    if (tier && w) tiers[tier] = w;
  }
  const session = toWindow(windows.five_hour);
  const week = toWindow(windows.seven_day);
  if (!session && !week && Object.keys(tiers).length === 0) return null;
  return { source: 'statusline', host, observedAt, session, week, tiers };
}

function toWindow(value: unknown): UsageWindow | null {
  if (!value || typeof value !== 'object') return null;
  const { used_percentage: used, resets_at: resets } = value as Record<string, unknown>;
  if (typeof used !== 'number' || !Number.isFinite(used)) return null;
  const at =
    typeof resets === 'number' && Number.isFinite(resets)
      ? new Date(resets * 1000).toISOString()
      : typeof resets === 'string' && !Number.isNaN(Date.parse(resets))
        ? new Date(resets).toISOString()
        : null;
  return { usedPct: Math.max(0, used), resetsAt: at };
}
