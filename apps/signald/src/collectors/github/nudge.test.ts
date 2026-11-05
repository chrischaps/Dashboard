import { describe, expect, it } from 'vitest';
import type { Session } from '@signal/shared';
import { Store } from '../../store/store.js';
import { githubNudger, watchSettling, type NudgeTarget } from './nudge.js';

/** A clock and timers the test moves by hand, and a target that records each read it's asked for. */
function rig(target: Partial<NudgeTarget> = {}) {
  let t = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 0;
  const reads: { id: string; at: number }[] = [];
  const logs: string[] = [];
  const nudger = githubNudger(
    {
      read: (id) => {
        const ok = target.read?.(id) ?? true;
        if (ok) reads.push({ id, at: t });
        return ok;
      },
      pace: () => target.pace?.() ?? 1,
    },
    {
      now: () => t,
      setTimer: (fn, ms) => {
        const timer = { at: t + ms, fn, id: nextId++ };
        timers.push(timer);
        return timer.id;
      },
      clearTimer: (id) => (timers = timers.filter((x) => x.id !== id)),
      log: (m) => logs.push(m),
    },
  );
  /** Moves the clock to `to`, firing every timer due on the way, in order. */
  const advanceTo = (to: number) => {
    for (;;) {
      const due = timers.filter((x) => x.at <= to).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((x) => x !== due);
      t = due.at;
      due.fn();
    }
    t = to;
  };
  return { nudger, reads, logs, advanceTo, at: () => t, pending: () => timers.length };
}

describe('the GitHub nudger (#269)', () => {
  it('reads at once, then once more 20 s on for what follows (the PR after the push)', () => {
    const { nudger, reads, advanceTo, pending, logs } = rig();
    nudger.nudge('a/b', 'push');
    expect(reads).toEqual([{ id: 'a/b', at: 0 }]);
    advanceTo(19_999);
    expect(reads).toHaveLength(1);
    advanceTo(20_000);
    expect(reads.map((r) => r.at)).toEqual([0, 20_000]);
    // And that's all: nothing more is owed.
    advanceTo(120_000);
    expect(reads).toHaveLength(2);
    expect(pending()).toBe(0);
    expect(logs[0]).toBe('reading a/b now (push)');
  });

  it('folds ten pushes inside a minute into a read every 20 s, not ten', () => {
    const { nudger, reads, advanceTo } = rig();
    const pushes = Array.from({ length: 10 }, (_, i) => i * 6_000); // 0, 6, … 54 s
    for (const at of pushes) {
      advanceTo(at);
      nudger.nudge('a/b', 'push');
    }
    advanceTo(10 * 60_000);
    const at = reads.map((r) => r.at);
    expect(at).toEqual([0, 20_000, 40_000, 60_000, 80_000]);
    // Every push is seen by a read no more than 20 s after it, and again 15 s or more after it.
    for (const p of pushes) {
      expect(at.some((r) => r >= p && r - p <= 20_000)).toBe(true);
      expect(at.some((r) => r >= p + 15_000)).toBe(true);
    }
    // The minute itself held three reads; the last two are the linger after the last push.
    expect(at.filter((r) => r < 60_000)).toHaveLength(3);
  });

  it('spends two reads, not three, on a push and a session settling just after it (live, 2026-11-05)', () => {
    // As chrischaps/Dashboard#273 landed: the push read at 20.7 s, #265's session settled at 22.1.
    const { nudger, reads, advanceTo } = rig();
    advanceTo(20_700);
    nudger.nudge('a/b', 'push');
    advanceTo(22_100);
    nudger.nudge('a/b', 'a session settled');
    advanceTo(10 * 60_000);
    expect(reads.map((r) => r.at)).toEqual([20_700, 40_700]);
  });

  it('keeps repos apart: one repo busy does not hold another back', () => {
    const { nudger, reads, advanceTo } = rig();
    nudger.nudge('a/b', 'push');
    advanceTo(1_000);
    nudger.nudge('c/d', 'a session settled');
    expect(reads).toEqual([
      { id: 'a/b', at: 0 },
      { id: 'c/d', at: 1_000 },
    ]);
  });

  it('spends nothing out of turn while a pause or the reserve holds, and drops what was owed', () => {
    let paused = false;
    const { nudger, reads, advanceTo, pending } = rig({ read: () => !paused });
    nudger.nudge('a/b', 'push');
    expect(reads).toHaveLength(1);
    // The reserve pause starts before the follow-up is due: it's refused, and not retried.
    paused = true;
    advanceTo(20_000);
    nudger.nudge('a/b', 'push');
    advanceTo(30 * 60_000);
    expect(reads).toHaveLength(1);
    expect(pending()).toBe(0);
    // Once the hour is back, the next change is read at once.
    paused = false;
    nudger.nudge('a/b', 'push');
    expect(reads).toHaveLength(2);
  });

  it('spaces reads further apart while pacing stretches the budget, and makes none below the reserve', () => {
    let pace = 3;
    const { nudger, reads, advanceTo } = rig({ pace: () => pace });
    nudger.nudge('a/b', 'push');
    advanceTo(30_000);
    nudger.nudge('a/b', 'push');
    advanceTo(5 * 60_000);
    expect(reads.map((r) => r.at)).toEqual([0, 60_000]);

    pace = Infinity;
    nudger.nudge('a/b', 'push');
    advanceTo(30 * 60_000);
    expect(reads).toHaveLength(2);
  });

  it('stops: no timers left, and later nudges do nothing', () => {
    const { nudger, reads, advanceTo, pending } = rig();
    nudger.nudge('a/b', 'push');
    nudger.stop();
    expect(pending()).toBe(0);
    nudger.nudge('a/b', 'push');
    advanceTo(60_000);
    expect(reads).toHaveLength(1);
  });
});

const session = (status: Session['status'], extra: Partial<Session> = {}): Session => ({
  sessionId: 's1',
  pid: 1,
  projectId: 'a/b',
  cwd: 'C:/dev/a/b',
  kind: 'bg',
  name: '#80 something',
  status,
  issueN: 80,
  rssBytes: 0,
  startedAt: '2026-11-05T12:00:00.000Z',
  seenAt: '2026-11-05T12:00:00.000Z',
  ...extra,
});

describe('a session settling, through the store (#269)', () => {
  it('fires when a working session goes idle, waiting or away, and not otherwise', () => {
    const store = Store.open({ path: ':memory:' });
    const settled: string[] = [];
    const stop = watchSettling(
      store.snapshot().sessions,
      (l) => store.subscribe(l),
      (id, s) => settled.push(`${id} ${s.status}`),
    );
    // New, then working: neither is a settling.
    store.publish({ kind: 'session.status', session: session('idle') });
    store.publish({ kind: 'session.status', session: session('working') });
    expect(settled).toEqual([]);
    store.publish({ kind: 'session.status', session: session('idle') });
    expect(settled).toEqual(['a/b idle']);
    // Idle to waiting is not news.
    store.publish({ kind: 'session.status', session: session('waiting') });
    store.publish({ kind: 'session.status', session: session('working') });
    store.publish({ kind: 'session.status', session: session('waiting') });
    expect(settled).toEqual(['a/b idle', 'a/b waiting']);
    // Gone while it worked: the agent finished.
    store.publish({ kind: 'session.status', session: session('working') });
    store.publish({ kind: 'session.ended', sessionId: 's1' });
    expect(settled).toEqual(['a/b idle', 'a/b waiting', 'a/b working']);
    // A session in no project has no repo to read.
    store.publish({
      kind: 'session.status',
      session: session('working', { sessionId: 's2', projectId: null }),
    });
    store.publish({
      kind: 'session.status',
      session: session('idle', { sessionId: 's2', projectId: null }),
    });
    expect(settled).toHaveLength(3);
    stop();
    store.publish({ kind: 'session.status', session: session('working') });
    store.publish({ kind: 'session.status', session: session('idle') });
    expect(settled).toHaveLength(3);
  });

  it('knows the sessions the store already had working when it started', () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'session.status', session: session('working') });
    const settled: string[] = [];
    const stop = watchSettling(
      store.snapshot().sessions,
      (l) => store.subscribe(l),
      (id) => settled.push(id),
    );
    store.publish({ kind: 'session.status', session: session('idle') });
    expect(settled).toEqual(['a/b']);
    stop();
  });
});
