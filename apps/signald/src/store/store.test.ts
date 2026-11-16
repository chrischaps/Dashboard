import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  emptySnapshot,
  reduce,
  type GithubQuota,
  type Issue,
  type Patch,
  type SignalEvent,
} from '@signal/shared';
import { MIGRATIONS, SCHEMA_VERSION } from './migrations.js';
import { Store } from './store.js';

const issue = (n: number, title = `Issue ${n}`): Issue => ({
  projectId: 'p',
  n,
  title,
  state: 'open',
  labels: ['a'],
  updatedAt: '2026-10-28T00:00:00.000Z',
  claimedBy: null,
  claimedAt: null,
});

const tempDb = () => join(mkdtempSync(join(tmpdir(), 'signal-store-')), 'signal.db');

describe('Store', () => {
  it('migrates a fresh database to the latest schema', () => {
    const store = Store.open({ path: ':memory:' });
    expect(store.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBe(MIGRATIONS.length);
    const tables = store.db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
      .pluck()
      .all();
    for (const t of ['project', 'worktree', 'issue', 'session', 'note', 'note_fts', 'note_link']) {
      expect(tables).toContain(t);
    }
    for (const t of ['skill', 'run', 'event']) expect(tables).toContain(t);
  });

  it('refuses a database from a newer signald', () => {
    const path = tempDb();
    Store.open({ path }).close();
    const db = Store.open({ path });
    db.db.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => Store.open({ path })).toThrow(/newer than this signald/);
  });

  it('applies events, logs them and tells subscribers', () => {
    const store = Store.open({ path: ':memory:' });
    const seen: Patch[] = [];
    store.subscribe((p) => seen.push(p));

    store.publish({ kind: 'issue.updated', issue: issue(1) });
    store.publish({ kind: 'claim.taken', projectId: 'p', n: 1, by: 'me', at: '2026-10-28T01:00Z' });

    expect(seen.map((p) => p.entry.id)).toEqual([1, 2]);
    expect(seen[1]!.entry.summary).toBe('#1 claimed by me');
    const snap = store.snapshot();
    expect(snap.cursor).toBe(2);
    expect(snap.issues['p#1']).toMatchObject({ claimedBy: 'me', labels: ['a'] });
    expect(snap.stream.map((s) => s.kind)).toEqual(['claim.taken', 'issue.updated']);
  });

  it('delivers in order when a subscriber publishes in answer (#67)', () => {
    const store = Store.open({ path: ':memory:' });
    // Launch's follower: a session that ends finishes its run, from inside the delivery.
    store.subscribe(({ event }) => {
      if (event.kind === 'issue.updated' && event.issue.n === 1)
        store.publish({ kind: 'issue.updated', issue: issue(2) });
    });
    // A page that connected after it, as one does after a reload.
    const seen: number[] = [];
    let state = store.snapshot();
    store.subscribe((patch) => {
      seen.push(patch.entry.id);
      state = reduce(state, patch);
    });
    store.publish({ kind: 'issue.updated', issue: issue(1) });
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen).toHaveLength(2);
    // Neither patch was dropped as stale, so the page agrees with a fresh snapshot.
    expect(state.issues).toEqual(store.snapshot().issues);
  });

  it('agrees with the shared reducer: snapshot + patches = a fresh snapshot', () => {
    const store = Store.open({ path: ':memory:' });
    const before = store.snapshot();
    const events: SignalEvent[] = [
      { kind: 'issue.updated', issue: issue(1) },
      { kind: 'issue.updated', issue: issue(2) },
      { kind: 'claim.taken', projectId: 'p', n: 2, by: 'x', at: '2026-10-28T01:00Z' },
      { kind: 'claim.released', projectId: 'p', n: 2 },
      { kind: 'claim.taken', projectId: 'p', n: 9, by: 'ghost', at: '2026-10-28T01:00Z' },
      {
        kind: 'project.upserted',
        project: {
          id: 'p',
          name: 'P',
          path: '/p',
          remote: null,
          aliases: ['Pea'],
          hidden: true,
          links: ['x'],
        },
      },
      {
        kind: 'worktree.upserted',
        worktree: {
          path: '/p/wt',
          projectId: 'p',
          branch: 'b',
          issueN: 1,
          dirtyCount: 2,
          unmergedCount: 0,
          onDefault: false,
          sizeBytes: null,
          mtime: null,
        },
      },
      {
        kind: 'session.status',
        session: {
          sessionId: 's',
          pid: 4,
          projectId: 'p',
          cwd: '/p',
          kind: 'local',
          name: 'n',
          status: 'working',
          issueN: 1,
          rssBytes: 10,
          startedAt: 'a',
          seenAt: 'b',
        },
      },
      {
        kind: 'note.added',
        note: {
          path: 'n.md',
          title: 'N',
          date: null,
          projectId: null,
          cloudOnly: true,
          mtime: 'm',
        },
      },
      { kind: 'session.ended', sessionId: 's' },
      { kind: 'worktree.removed', path: '/p/wt' },
    ];
    const patches = store.publishAll(events);
    const replayed = patches.reduce(reduce, before);
    expect(replayed).toEqual(store.snapshot());
    expect(reduce(replayed, patches[0]!)).toBe(replayed); // replays are ignored
    expect(before).toEqual(emptySnapshot());
  });

  it('keeps usage as the reducer does: latest, hourly peaks, a week back (#88)', () => {
    const store = Store.open({ path: ':memory:' });
    const before = store.snapshot();
    const reading = (at: string, session: number): SignalEvent => ({
      kind: 'usage.reading',
      reading: {
        source: 'statusline',
        host: 'h',
        observedAt: at,
        session: { usedPct: session, resetsAt: '2026-10-29T15:00:00.000Z' },
        week: { usedPct: 40, resetsAt: null },
        tiers: {},
      },
    });
    const patches = store.publishAll([
      reading('2026-10-20T09:10:00.000Z', 5), // more than a week before the last: dropped
      reading('2026-10-29T10:05:00.000Z', 30),
      reading('2026-10-29T10:40:00.000Z', 20), // a lower number in the same hour keeps the peak
      reading('2026-10-29T11:02:00.000Z', 45),
      reading('2026-10-29T10:50:00.000Z', 60), // arrives late: the latest stays at 11:02
    ]);
    const snap = store.snapshot();
    expect(snap.usage.latest?.observedAt).toBe('2026-10-29T11:02:00.000Z');
    expect(snap.usage.hours).toEqual({
      '2026-10-29T10:00:00.000Z': 60,
      '2026-10-29T11:00:00.000Z': 45,
    });
    expect(patches.reduce(reduce, before)).toEqual(snap);
    expect(snap.stream[0]!.summary).toBe('usage: session 60% · week 40% · h');
  });

  it('logs the GitHub quota when it moves a window, a pause or a tone, and holds the rest (#181)', () => {
    const store = Store.open({ path: ':memory:' });
    const quota = (used: number, pausedUntil: string | null = null): GithubQuota => ({
      observedAt: '2026-10-30T17:00:00.000Z',
      graphql: { limit: 5000, used, resetAt: '2026-10-30T17:31:37.000Z' },
      core: null,
      signalUsed: 900,
      reserve: 200,
      pausedUntil,
    });
    const logged = () => store.since(0)!.filter((p) => p.event.kind === 'github.quota');
    store.reportQuota(quota(1200)); // the first reading
    store.reportQuota(quota(1300)); // numbers only: held for the heartbeat
    expect(logged()).toHaveLength(1);
    expect(store.githubQuota()!.graphql!.used).toBe(1300);
    expect(store.snapshot().github!.graphql!.used).toBe(1300);
    store.reportQuota(quota(3800)); // amber
    store.reportQuota(quota(4810, '2026-10-30T17:31:37.000Z')); // red, and Signal waits
    expect(logged().map((p) => p.entry.summary)).toEqual([
      "github: 1,200 of 5,000 GraphQL points · Signal's 900",
      "github: 3,800 of 5,000 GraphQL points · Signal's 900",
      "github: 4,810 of 5,000 GraphQL points · Signal's 900 · Signal paused until 17:31 UTC",
    ]);
    // A client that applies the logged patches lands where the store is.
    const replayed = store.since(0)!.reduce(reduce, emptySnapshot());
    expect(replayed.github).toEqual(store.snapshot().github);
  });

  it('bridges a Last-Event-ID gap, or says it cannot', () => {
    const store = Store.open({ path: ':memory:', retain: 3 });
    for (let n = 1; n <= 300; n++) store.publish({ kind: 'issue.updated', issue: issue(n) });
    // Pruning runs every 256 events and keeps the last `retain`.
    expect(store.since(299)!.map((p) => p.entry.id)).toEqual([300]);
    expect(store.since(300)).toEqual([]);
    expect(store.since(1)).toBeNull();
    expect(store.since(301)).toBeNull();
  });

  it('keeps when an issue was opened across a restart (migration 4)', () => {
    const path = tempDb();
    const first = Store.open({ path });
    first.publishAll([
      { kind: 'issue.updated', issue: { ...issue(1), createdAt: '2026-10-01T00:00:00.000Z' } },
      { kind: 'issue.updated', issue: issue(2) },
    ]);
    first.close();
    const second = Store.open({ path });
    const issues = second.snapshot().issues;
    expect(issues['p#1']!.createdAt).toBe('2026-10-01T00:00:00.000Z');
    expect('createdAt' in issues['p#2']!).toBe(false);
    second.close();
  });

  it("keeps an epic's sub-issue counts across a restart (migration 11)", () => {
    const path = tempDb();
    const first = Store.open({ path });
    first.publishAll([
      { kind: 'issue.updated', issue: { ...issue(1), subIssues: { total: 7, completed: 7 } } },
      { kind: 'issue.updated', issue: issue(2) },
    ]);
    const before = first.snapshot();
    first.close();
    const second = Store.open({ path });
    const issues = second.snapshot().issues;
    expect(issues['p#1']!.subIssues).toEqual({ total: 7, completed: 7 });
    // An ordinary issue reads back without the field, as the collector sends it.
    expect('subIssues' in issues['p#2']!).toBe(false);
    expect(issues).toEqual(before.issues);
    second.close();
  });

  it("keeps an epic's sub-issue links across a restart (migration 12)", () => {
    const path = tempDb();
    const first = Store.open({ path });
    const subIssueLinks = [
      { n: 2, title: 'A', state: 'open' as const, blockedBy: null, dependsOn: [] },
      {
        n: 3,
        title: 'B',
        state: 'open' as const,
        blockedBy: [{ n: 9, state: 'closed' as const, repo: 'x/y' }],
        dependsOn: [2],
      },
    ];
    first.publishAll([
      { kind: 'issue.updated', issue: { ...issue(1), subIssueLinks } },
      { kind: 'issue.updated', issue: issue(2) },
    ]);
    const before = first.snapshot();
    first.close();
    const second = Store.open({ path });
    const issues = second.snapshot().issues;
    expect(issues['p#1']!.subIssueLinks).toEqual(subIssueLinks);
    expect('subIssueLinks' in issues['p#2']!).toBe(false);
    expect(issues).toEqual(before.issues);
    second.close();
  });

  it('keeps how many of an epic’s sub-issues went unread across a restart (migration 17, #298)', () => {
    const path = tempDb();
    const first = Store.open({ path });
    const subIssueLinks = [
      { n: 2, title: 'A', state: 'open' as const, blockedBy: null, dependsOn: [] },
    ];
    first.publishAll([
      { kind: 'issue.updated', issue: { ...issue(1), subIssueLinks, subIssuesUnread: 50 } },
      { kind: 'issue.updated', issue: { ...issue(3), subIssueLinks } },
    ]);
    const before = first.snapshot();
    first.close();
    const second = Store.open({ path });
    const issues = second.snapshot().issues;
    expect(issues['p#1']!.subIssuesUnread).toBe(50);
    // Read whole, an epic carries no count, as the collector sends it.
    expect('subIssuesUnread' in issues['p#3']!).toBe(false);
    expect(issues).toEqual(before.issues);
    second.close();
  });

  it('keeps everything across a restart, and repaints well under 500 ms', () => {
    const path = tempDb();
    const first = Store.open({ path });
    first.publishAll(
      Array.from({ length: 500 }, (_, i): SignalEvent => ({
        kind: 'issue.updated',
        issue: issue(i + 1),
      })),
    );
    const before = first.snapshot();
    first.close();

    const t0 = performance.now();
    const second = Store.open({ path });
    const after = second.snapshot();
    const ms = performance.now() - t0;
    expect(after).toEqual(before);
    expect(ms).toBeLessThan(500);
    second.publish({ kind: 'issue.updated', issue: issue(1, 'renamed') });
    expect(second.cursor()).toBe(501);
    second.close();
  });

  it('reads the tables once per cursor, and a publish reads them afresh (#307)', () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'issue.updated', issue: issue(1) });
    const all = vi.spyOn(Object.getPrototypeOf(store.db.prepare('SELECT 1')), 'all');
    const first = store.snapshot();
    const reads = all.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    const again = store.snapshot();
    expect(all.mock.calls.length).toBe(reads);
    expect(again.issues).toBe(first.issues);

    store.publish({ kind: 'issue.updated', issue: issue(1, 'renamed') });
    const fresh = store.snapshot();
    expect(all.mock.calls.length).toBe(2 * reads);
    expect(fresh.issues['p#1']!.title).toBe('renamed');
    expect(first.issues['p#1']!.title).toBe('Issue 1');
    all.mockRestore();
  });

  it('adds what it holds in memory fresh, without a publish (#307)', () => {
    const store = Store.open({ path: ':memory:' });
    const cursor = store.snapshot().cursor;
    store.reportSource('git', 60_000, null); // a first good read: held, not logged
    expect(store.cursor()).toBe(cursor);
    expect(store.snapshot().sources.git!.state).toBe('ok');
  });

  it('shares a snapshot callers cannot change (#307)', () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'issue.updated', issue: issue(1) });
    const snap = store.snapshot();
    expect(() => {
      (snap.issues['p#1'] as { title: string }).title = 'scribbled';
    }).toThrow(TypeError);
    expect(store.snapshot().issues['p#1']!.title).toBe('Issue 1');
  });
});
