import { describe, expect, it } from 'vitest';
import { buildIsStale, buildNotice, type ServedBuild } from './build.ts';

const build = (over: Partial<ServedBuild> = {}): ServedBuild => ({
  root: 'C:/Users/chris/dev/Dashboard',
  branch: 'main',
  commit: '21dffd1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  subject: 'Board (#119)',
  base: 'main',
  baseCommit: '6b0d7f4bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  behind: 0,
  ahead: 0,
  missing: [],
  ...over,
});

describe('buildNotice', () => {
  it('says nothing for current main, or before the first read', () => {
    expect(buildIsStale(build())).toBe(false);
    expect(buildNotice(build())).toBeNull();
    expect(buildNotice(null)).toBeNull();
  });

  it('says nothing for main with unpushed commits of its own', () => {
    expect(buildNotice(build({ ahead: 2 }))).toBeNull();
  });

  it('names the branch, how far behind, and what main has that this lacks (2026-10-29)', () => {
    const notice = buildNotice(
      build({ branch: 'request-resolution', behind: 5, ahead: 1, missing: [106, 107, 108] }),
    );
    expect(notice).toEqual([
      'serving request-resolution',
      '5 behind main',
      'restart from main for #106 #107 #108',
    ]);
  });

  it('warns on main when it is behind', () => {
    expect(buildNotice(build({ behind: 2, missing: [125, 126] }))).toEqual([
      'serving main',
      '2 behind main',
      'restart from main for #125 #126',
    ]);
  });

  it('names the newest four and counts the rest', () => {
    const notice = buildNotice(build({ behind: 6, missing: [101, 102, 103, 104, 105, 106] }));
    expect(notice?.at(-1)).toBe('restart from main for 2 more and #103 #104 #105 #106');
  });

  it('says ahead for a branch that is only ahead, and detached by its commit', () => {
    expect(buildNotice(build({ branch: 'issue-126', ahead: 3 }))).toEqual([
      'serving issue-126',
      '3 ahead of main',
      'restart from main',
    ]);
    expect(buildNotice(build({ branch: null }))?.[0]).toBe('serving detached 21dffd1');
  });

  it('still warns off main when there is no origin/main to count against', () => {
    expect(
      buildNotice(build({ branch: 'x', behind: null, ahead: null, baseCommit: null })),
    ).toEqual(['serving x', 'restart from main']);
  });
});
