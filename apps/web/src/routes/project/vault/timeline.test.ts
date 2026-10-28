import { describe, expect, it } from 'vitest';
import type { Note } from '@signal/shared';
import {
  addDays,
  dayLabel,
  daysBetween,
  defaultRange,
  localToday,
  noteDay,
  river,
  ticks,
  within,
} from './timeline';

const note = (path: string, date: string | null, mtime: string, cloudOnly = false): Note => ({
  path,
  title: path,
  date,
  projectId: 'chrischaps/thecapitol',
  cloudOnly,
  mtime,
});

describe('river: notes bucketed by day', () => {
  const notes = [
    note('a', '2026-10-21', '2026-10-21T09:00:00.000Z'),
    note('b', '2026-10-21', '2026-10-21T17:30:00.000Z'),
    note('c', '2026-10-21', '2026-10-21T12:00:00.000Z', true),
    note('d', '2026-10-15', '2026-10-28T08:00:00.000Z'), // edited later: still the 15th's
    note('e', null, '2026-10-17T23:10:00.000Z'), // undated: the day it was saved
  ];

  it('counts each day, local and cloud-only apart, newest first within a day', () => {
    const r = river(notes, '2026-10-28')!;
    expect(r.days.map((d) => [d.day, d.local, d.cloud])).toEqual([
      ['2026-10-15', 1, 0],
      ['2026-10-17', 1, 0],
      ['2026-10-21', 2, 1],
    ]);
    expect(r.days[2]!.notes.map((n) => n.path)).toEqual(['b', 'c', 'a']);
    expect(r).toMatchObject({ max: 3, total: 5, cloud: 1 });
  });

  it('runs from the first note to today, to scale, both ends counted', () => {
    const r = river(notes, '2026-10-28')!;
    expect(r).toMatchObject({ start: '2026-10-15', end: '2026-10-28', span: 14 });
    // A note dated after today (a plan for tomorrow) stretches the river instead.
    expect(
      river([note('f', '2026-11-02', '2026-10-28T08:00:00.000Z')], '2026-10-28'),
    ).toMatchObject({ start: '2026-11-02', end: '2026-11-02', span: 1 });
  });

  it('has nothing to draw without notes', () => {
    expect(river([], '2026-10-28')).toBeNull();
  });

  it('dates a note by its filename, else by when it was saved', () => {
    expect(noteDay(note('x', '2026-02-05', '2026-10-28T00:00:00.000Z'))).toBe('2026-02-05');
    expect(noteDay(note('x', null, '2026-10-28T00:00:00.000Z'))).toBe('2026-10-28');
  });
});

describe('within: a shorter range', () => {
  // One stray note in January, then a busy autumn: The Capitol's real shape on 2026-10-28.
  const stray = note('old', '2026-01-31', '2026-01-31T10:00:00.000Z');
  const autumn = Array.from({ length: 39 }, (_, i) =>
    note(
      `n${i}`,
      addDays('2026-09-20', i),
      `${addDays('2026-09-20', i)}T10:00:00.000Z`,
      i % 10 === 0,
    ),
  );
  const whole = river([stray, ...autumn], '2026-10-28')!;

  it('keeps the last N days, to scale, and counts what it left out', () => {
    const r = within(whole, 28);
    expect(r).toMatchObject({ start: '2026-10-01', end: '2026-10-28', span: 28, earlier: 12 });
    expect(r.days[0]!.day).toBe('2026-10-01');
    expect(r.total).toBe(28);
    expect(r.cloud).toBe(r.days.reduce((s, d) => s + d.cloud, 0));
    expect(daysBetween(r.start, r.end) + 1).toBe(r.span);
  });

  it('leaves a river that already fits alone', () => {
    expect(within(whole, null)).toBe(whole);
    const short = river(autumn, '2026-10-28')!;
    expect(within(short, 84)).toBe(short);
  });

  it('opens on the shortest range holding nine in ten notes, when old notes would squeeze it', () => {
    expect(whole.span).toBe(271);
    expect(defaultRange(whole)).toBe('12w'); // 4 weeks holds only 28 of 40
    expect(defaultRange(river(autumn, '2026-10-28')!)).toBe('all'); // 39 days: no need
    const even = Array.from({ length: 30 }, (_, i) =>
      note(`e${i}`, addDays('2026-01-01', i * 10), '2026-10-28T00:00:00.000Z'),
    );
    expect(defaultRange(river(even, '2026-10-28')!)).toBe('all'); // spread out: show it all
  });
});

describe('day arithmetic', () => {
  it('counts whole days across month, year and daylight-saving changes', () => {
    expect(daysBetween('2026-10-15', '2026-10-28')).toBe(13);
    expect(daysBetween('2026-10-31', '2026-11-02')).toBe(2); // DST ends Nov 1 in the US
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2); // and begins Mar 8
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2); // leap day
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('takes today in the local calendar', () => {
    expect(localToday(new Date(2026, 9, 28, 23, 59))).toBe('2026-10-28');
  });

  it('labels a day', () => {
    expect(dayLabel('2026-10-28')).toBe('Wed 28 Oct 2026');
  });
});

describe('ticks', () => {
  it('marks the first of each month, with the year where one begins', () => {
    expect(ticks('2026-10-15', '2027-02-10')).toEqual([
      { day: '2026-11-01', label: 'Nov 2026' },
      { day: '2026-12-01', label: 'Dec' },
      { day: '2027-01-01', label: 'Jan 2027' },
      { day: '2027-02-01', label: 'Feb' },
    ]);
    expect(ticks('2026-08-01', '2026-10-28').map((t) => t.day)).toEqual([
      '2026-08-01',
      '2026-09-01',
      '2026-10-01',
    ]);
  });

  it('marks Mondays on a river shorter than eight weeks', () => {
    expect(ticks('2026-10-15', '2026-10-28')).toEqual([
      { day: '2026-10-19', label: 'Oct 19' },
      { day: '2026-10-26', label: 'Oct 26' },
    ]);
  });
});
