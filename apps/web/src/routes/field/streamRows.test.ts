import { describe, expect, it } from 'vitest';
import type { StreamEntry } from '@signal/shared';
import { rowsFor, streamRows } from './streamRows';

let id = 0;
const entry = (
  kind: string,
  ref: string,
  summary: string,
  projectId: string | null = 'a/b',
): StreamEntry => ({
  id: ++id,
  at: `2026-10-28T12:00:${String(id).padStart(2, '0')}Z`,
  kind,
  projectId,
  ref,
  summary,
});

/** Entries as the log keeps them: newest first. */
const log = (...oldestFirst: StreamEntry[]) => [...oldestFirst].reverse();

describe('streamRows', () => {
  it('keeps claims, sessions, notes and CI, newest first, and drops everything else', () => {
    const rows = streamRows(
      log(
        entry('project.upserted', 'a/b', 'b is tracked'),
        entry('claim.taken', 'a/b#3', '#3 claimed by MSI-1'),
        entry('git.updated', 'a/b', 'main · tidy'),
        entry('session.status', 's1', 'lantern is working'),
        entry('issue.updated', 'a/b#3', '#3 Lantern · open'),
        entry('note.added', 'Vault/On quiet.md', 'note: On quiet'),
        entry('ci.runs', 'https://ci/1', 'CI test #12 · success'),
        entry('worktree.upserted', '/w', 'worktree x · 0 dirty'),
      ),
    );
    expect(rows.map((r) => [r.kind, r.tone, r.glyph, r.text])).toEqual([
      ['ci', 'live', '✓', 'test #12 · success'],
      ['note', 'signal', '¶', 'On quiet'],
      ['session', 'live', '●', 'lantern · working'],
      ['claim', 'signal', '◇', '#3 claimed by MSI-1'],
    ]);
    expect(rows[0]!.id).toBeGreaterThan(rows[1]!.id);
  });

  it('shows a stale installed skill, for you to act on (#316)', () => {
    const said = 'the installed sweep skill differs from this checkout’s: scripts/lib.ps1';
    const rows = streamRows(log(entry('skill.behind', 'skill:sweep', said, null)));
    expect(rows.map((r) => [r.kind, r.tone, r.text])).toEqual([['skill', 'attention', said]]);
    expect(rows[0]!.whole).toBe(true);
  });

  it('shows a session only when its state changes, not when it is re-sent for memory', () => {
    const rows = streamRows(
      log(
        entry('session.status', 's1', 'lantern is working'),
        entry('session.status', 's1', 'lantern is working'),
        entry('session.status', 's2', 'map room is working'),
        entry('session.status', 's1', 'lantern is waiting'),
        entry('session.status', 's1', 'lantern is waiting'),
        entry('session.status', 's1', 'lantern is idle'),
      ),
    );
    expect(rows.map((r) => [r.ref, r.text, r.tone])).toEqual([
      ['s1', 'lantern · idle', 'muted'],
      ['s1', 'lantern · waiting', 'attention'],
      ['s2', 'map room · working', 'live'],
      ['s1', 'lantern · working', 'live'],
    ]);
  });

  it('names an ended session, and places it, from its last status', () => {
    const rows = streamRows(
      log(
        entry('session.status', 'abcdef123456', 'bell tower is working'),
        entry('session.ended', 'abcdef123456', 'session abcdef123456 ended', null),
        entry('session.ended', 'ffffeeee0000', 'session ffffeeee0000 ended', null),
      ),
    );
    expect(rows.map((r) => r.projectId)).toEqual([null, 'a/b', 'a/b']);
    expect(rows.map((r) => r.text)).toEqual([
      'ffffeeee ended',
      'bell tower ended',
      'bell tower · working',
    ]);
  });

  it('collapses claim renewals but shows a release and a claim taken again', () => {
    const rows = streamRows(
      log(
        entry('claim.taken', 'a/b#4', '#4 claimed by MSI-1'),
        entry('claim.taken', 'a/b#4', '#4 claimed by MSI-1'),
        entry('claim.released', 'a/b#4', '#4 released'),
        entry('claim.taken', 'a/b#4', '#4 claimed by MSI-2'),
      ),
    );
    expect(rows.map((r) => [r.kind, r.tone])).toEqual([
      ['claim', 'signal'],
      ['release', 'muted'],
      ['claim', 'signal'],
    ]);
  });

  it('shows a CI result once per project, by what it concluded', () => {
    const rows = streamRows(
      log(
        entry('ci.runs', 'https://ci/7', 'CI test #7 · in_progress'),
        entry('ci.runs', 'https://ci/7', 'CI test #7 · in_progress'),
        entry('ci.runs', 'https://ci/7', 'CI test #7 · failure'),
        entry('ci.runs', 'https://ci/9', 'CI deploy #2 · success', 'c/d'),
      ),
    );
    expect(rows.map((r) => [r.text, r.tone, r.glyph])).toEqual([
      ['deploy #2 · success', 'live', '✓'],
      ['test #7 · failure', 'attention', '✗'],
      ['test #7 · in_progress', 'muted', '…'],
    ]);
  });

  it('keeps a merge past its checks in view, naming them (#235)', () => {
    const rows = streamRows(
      log(
        entry('run.updated', 'r3', 'action #80 · running'),
        entry('run.updated', 'r3', 'action #80 · checks skipped: lint, e2e · done'),
      ),
    );
    expect(rows.map((r) => [r.text, r.tone, r.glyph])[0]).toEqual([
      'action #80 · checks skipped: lint, e2e · done',
      'attention',
      '◆',
    ]);
  });

  it('shows a launch as it starts, fails or ends, skipping the moment it is queued', () => {
    const rows = streamRows(
      log(
        entry('run.updated', 'r1', 'agent #22 · queued'),
        entry('run.updated', 'r1', 'agent #22 · running'),
        entry('run.updated', 'r1', 'agent #22 · running'),
        entry('run.updated', 'r2', 'agent #23 · queued'),
        entry('run.updated', 'r2', 'agent #23 · failed'),
        entry('run.updated', 'r1', 'agent #22 · done'),
      ),
    );
    expect(rows.map((r) => [r.kind, r.text, r.tone, r.glyph])).toEqual([
      ['run', 'launch #22 · done', 'muted', '✓'],
      ['run', 'launch #23 · failed', 'attention', '✗'],
      ['run', 'launch #22 · running', 'live', '●'],
    ]);
  });

  it('keeps at most the limit', () => {
    const many = Array.from({ length: 10 }, (_, i) => entry('note.added', `n${i}`, `note: ${i}`));
    expect(streamRows(log(...many), 4).map((r) => r.text)).toEqual(['9', '8', '7', '6']);
  });

  it('derives once per log, so every pane shares the same rows', () => {
    const entries = log(entry('note.added', 'n', 'note: x'));
    expect(rowsFor(entries)).toBe(rowsFor(entries));
    expect(rowsFor([...entries])).not.toBe(rowsFor(entries));
  });
});

describe('rowsFor', () => {
  it('keeps rows that fell out of the log window while the page is open', () => {
    const claim = entry('claim.taken', 'a/b#9', '#9 claimed by MSI-1');
    const noise = Array.from({ length: 3 }, (_, i) => entry('issue.updated', `a/b#${i}`, 'x'));
    expect(rowsFor(log(claim, ...noise)).map((r) => r.text)).toEqual(['#9 claimed by MSI-1']);
    // The window moves on: the claim's entry is gone, a note arrives.
    const note = entry('note.added', 'n', 'note: later');
    expect(rowsFor(log(...noise, note)).map((r) => r.text)).toEqual([
      'later',
      '#9 claimed by MSI-1',
    ]);
  });
});

describe('streamRows: pull requests (#77)', () => {
  it('shows a PR opened, its checks finishing and its merge, and leaves other PR changes out', () => {
    const rows = streamRows(
      log(
        entry('pr.opened', 'a/b#76', 'PR #76 opened · Sweep panel'),
        entry('pr.updated', 'a/b#76', 'PR #76 Sweep panel · open'),
        entry('pr.checks', 'a/b#76', 'PR #76 checks · failure'),
        entry('pr.checks', 'a/b#76', 'PR #76 checks · success'),
        entry('pr.merged', 'a/b#76', 'PR #76 merged · Sweep panel'),
        entry('pr.removed', 'a/b#76', 'PR #76 is off the list'),
      ),
    );
    expect(rows.map((r) => [r.kind, r.tone, r.glyph, r.text])).toEqual([
      ['pr', 'live', '⤵', '#76 merged · Sweep panel'],
      ['pr', 'live', '✓', '#76 checks · success'],
      ['pr', 'attention', '✗', '#76 checks · failure'],
      ['pr', 'signal', '↗', '#76 opened · Sweep panel'],
    ]);
  });
});
