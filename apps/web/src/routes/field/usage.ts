import {
  usageFreshness,
  windowView,
  type Usage,
  type UsageTone,
  type UsageWindow,
} from '@signal/shared';

/** One bar of the usage meter (#88). */
export interface MeterBar {
  key: string;
  label: string;
  /** Null when there's no honest number: the window reset since the reading, or never came. */
  pct: number | null;
  tone: UsageTone;
  /** "resets 2h 10m", "reset since", "no reading". */
  note: string;
}

export interface Meter {
  state: 'none' | 'stale' | 'live';
  bars: MeterBar[];
  /** Where the numbers came from and how old they are: "status line · MSI · 3m ago". */
  source: string | null;
}

/** What the meter shows at `now`: Session, Week, then a weekly bar per model tier. */
export function meter(usage: Usage, now: number): Meter {
  const state = usageFreshness(usage, now);
  const r = usage.latest;
  if (!r) return { state, bars: [], source: null };
  const bars = [
    bar('session', 'Session', r.session, now),
    bar('week', 'Week', r.week, now),
    ...Object.entries(r.tiers)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([tier, w]) => bar(`week-${tier}`, `Week · ${titleCase(tier)}`, w, now)),
  ];
  const age = ago(now - Date.parse(r.observedAt));
  return { state, bars, source: `status line · ${r.host} · ${age}` };
}

function bar(key: string, label: string, w: UsageWindow | null, now: number): MeterBar {
  const v = windowView(w, now);
  if (v.state === 'none') return { key, label, pct: null, tone: 'quiet', note: 'no reading' };
  if (v.state === 'reset') return { key, label, pct: null, tone: 'quiet', note: 'reset since' };
  return {
    key,
    label,
    pct: v.usedPct,
    tone: v.tone,
    note: v.resetsInMs === null ? '' : `resets ${span(v.resetsInMs)}`,
  };
}

/** "45m", "2h 10m", "3d 4h". */
export function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** "just now", "4m ago", "2h ago", "3d ago". */
export function ago(ms: number): string {
  if (ms < 60_000) return 'just now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
