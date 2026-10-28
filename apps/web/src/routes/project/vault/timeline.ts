import type { Note } from '@signal/shared';

/**
 * The Vault tab's river (#20): a project's notes bucketed by day, to scale with real dates. A
 * note's day is its filename's date; an undated note falls back to the day it was last saved,
 * as the daemon orders them (`notesByProject`). Days are calendar dates, `YYYY-MM-DD`, and all
 * the arithmetic is in UTC so a daylight-saving change can't make a day 23 hours long.
 */
export interface Day {
  day: string;
  /** Newest first (by save time). */
  notes: Note[];
  local: number;
  /** Cloud-only notes, listed by title and never read: drawn ░. */
  cloud: number;
}

export interface River {
  /** The first day with a note. */
  start: string;
  /** The later of the last note's day and today, so the river runs up to now. */
  end: string;
  /** Days from `start` to `end`, both counted. */
  span: number;
  /** Only the days with notes, oldest first. */
  days: Day[];
  /** The most notes on any one day. */
  max: number;
  total: number;
  cloud: number;
  /** Notes before `start`, left out by a shorter range (`within`). */
  earlier: number;
}

const DAY_MS = 86_400_000;

export const noteDay = (n: Note): string => n.date ?? n.mtime.slice(0, 10);

const utc = (day: string): number =>
  Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((utc(to) - utc(from)) / DAY_MS);

export const addDays = (day: string, n: number): string =>
  new Date(utc(day) + n * DAY_MS).toISOString().slice(0, 10);

/** Today as a calendar date where the user is (not in UTC: "today" is theirs). */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Null when there are no notes: there's no river to draw. */
export function river(notes: readonly Note[], today: string): River | null {
  if (notes.length === 0) return null;
  const byDay = new Map<string, Note[]>();
  for (const n of notes) {
    const d = noteDay(n);
    const list = byDay.get(d);
    if (list) list.push(n);
    else byDay.set(d, [n]);
  }
  const days: Day[] = [...byDay]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, list]) => {
      const sorted = [...list].sort((a, b) =>
        a.mtime === b.mtime ? (a.path < b.path ? -1 : 1) : a.mtime < b.mtime ? 1 : -1,
      );
      const cloud = sorted.filter((n) => n.cloudOnly).length;
      return { day, notes: sorted, local: sorted.length - cloud, cloud };
    });
  const start = days[0]!.day;
  const last = days[days.length - 1]!.day;
  const end = last > today ? last : today;
  return {
    start,
    end,
    span: daysBetween(start, end) + 1,
    days,
    max: Math.max(...days.map((d) => d.notes.length)),
    total: notes.length,
    cloud: days.reduce((sum, d) => sum + d.cloud, 0),
    earlier: 0,
  };
}

/** How far back the river looks: everything, or the last so many days. */
export const RANGES = [
  { key: 'all', label: 'all time', days: null },
  { key: '12w', label: '12 weeks', days: 84 },
  { key: '4w', label: '4 weeks', days: 28 },
] as const;
export type RangeKey = (typeof RANGES)[number]['key'];

/**
 * The river cut to its last `days` days, still to scale: it starts exactly `days` before the
 * end even if the first note in it comes later, so 12 weeks always looks like 12 weeks. A
 * river already shorter than that is returned as it is.
 */
export function within(r: River, days: number | null): River {
  if (days === null || r.span <= days) return r;
  const start = addDays(r.end, 1 - days);
  const kept = r.days.filter((d) => d.day >= start);
  const total = kept.reduce((sum, d) => sum + d.notes.length, 0);
  return {
    start,
    end: r.end,
    span: days,
    days: kept,
    max: Math.max(1, ...kept.map((d) => d.notes.length)),
    total,
    cloud: kept.reduce((sum, d) => sum + d.cloud, 0),
    earlier: r.earlier + r.total - total,
  };
}

/**
 * The range a project opens on: all time, unless a few old notes would squeeze the rest into
 * a sliver. Then the shortest range that still holds nine in ten of the notes.
 */
export function defaultRange(r: River): RangeKey {
  for (const range of [...RANGES].reverse()) {
    if (range.days === null || r.span <= range.days * 1.5) continue;
    if (within(r, range.days).total >= r.total * 0.9) return range.key;
  }
  return 'all';
}

export interface Tick {
  day: string;
  /** `Oct`, or `Jan 2027` where a year begins (and on the first tick). */
  label: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The first of each month inside the river, for the axis. A river shorter than about two
 * months gets weekly ticks (Mondays) instead, so it never has a bare axis.
 */
export function ticks(start: string, end: string): Tick[] {
  const span = daysBetween(start, end);
  const out: Tick[] = [];
  if (span < 56) {
    const first = addDays(start, (8 - new Date(utc(start)).getUTCDay()) % 7);
    for (let d = first; d <= end; d = addDays(d, 7))
      out.push({ day: d, label: `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}` });
    return out;
  }
  let y = +start.slice(0, 4);
  let m = +start.slice(5, 7);
  if (start.slice(8) !== '01') m++;
  for (;;) {
    if (m > 12) [y, m] = [y + 1, 1];
    const d = `${y}-${String(m).padStart(2, '0')}-01`;
    if (d > end) break;
    const label = m === 1 || out.length === 0 ? `${MONTHS[m - 1]} ${y}` : MONTHS[m - 1]!;
    out.push({ day: d, label });
    m++;
  }
  return out;
}

/** `Wed 28 Oct 2026`, for a day heading. */
export function dayLabel(day: string): string {
  const d = new Date(utc(day));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  return `${weekday} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
