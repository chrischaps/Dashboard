// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectEvents, RETRY_MS, SILENCE_MS } from './connect';
import { useSignal } from './signal';

/** An EventSource the test drives. */
class FakeSource extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = FakeSource.OPEN;
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeSource.all.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = FakeSource.CLOSED;
  }
  fail(state: number) {
    this.readyState = state;
    this.dispatchEvent(new Event('error'));
  }
  beat() {
    this.dispatchEvent(new MessageEvent('heartbeat', { data: '{"cursor":0,"at":0}' }));
  }
}

const latest = () => FakeSource.all[FakeSource.all.length - 1]!;
const open = () => FakeSource.all.filter((s) => !s.closed);

describe('the line to signald (#249)', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSource.all = [];
    vi.stubGlobal('EventSource', FakeSource);
    useSignal.getState().setLink('connecting');
    stop = connectEvents('/events');
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('leaves an ordinary drop to EventSource, which retries by itself', () => {
    latest().fail(FakeSource.CONNECTING);
    expect(useSignal.getState().link).toBe('connecting');
    vi.advanceTimersByTime(RETRY_MS * 2);
    expect(FakeSource.all).toHaveLength(1);
  });

  it('reopens a stream a proxy error closed for good, as with a 502 from Tailscale', async () => {
    latest().fail(FakeSource.CLOSED);
    expect(useSignal.getState().link).toBe('offline');
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(FakeSource.all).toHaveLength(2);
    expect(open()).toHaveLength(1);
  });

  it('counts a silent stream as gone: a sleeping machine sends no error', () => {
    useSignal.getState().setLink('live');
    vi.advanceTimersByTime(SILENCE_MS + SILENCE_MS / 3);
    expect(useSignal.getState().link).toBe('connecting');
    expect(FakeSource.all.length).toBeGreaterThan(1);
    expect(open()).toHaveLength(1);
  });

  it('keeps a stream that is still beating', () => {
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(15_000);
      latest().beat();
    }
    expect(FakeSource.all).toHaveLength(1);
  });

  it('looks straight away when the phone comes back online', async () => {
    latest().close();
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSource.all).toHaveLength(2);
  });

  // #303: a sweep's progress arrives as its own event, unlogged, and replaces only its run's.
  it("keeps each running sweep's progress, and lets it go when its run has none", () => {
    const p = {
      schema: 'signal.sweep.progress/1',
      at: '2026-11-09T19:47:00.000Z',
      phase: 'worktrees',
      done: 41,
      total: 99,
      step: { done: 31, total: 88 },
      freedBytes: 1,
      current: 'Dashboard-251',
    };
    const send = (data: unknown) =>
      latest().dispatchEvent(new MessageEvent('progress', { data: JSON.stringify(data) }));
    send({ runId: 'a', progress: p });
    send({ runId: 'b', progress: { ...p, current: 'target-45' } });
    expect(useSignal.getState().state.progress?.a?.current).toBe('Dashboard-251');
    send({ runId: 'a', progress: null });
    expect(Object.keys(useSignal.getState().state.progress ?? {})).toEqual(['b']);
    // A resumed stream's heartbeat carries the whole of it.
    latest().dispatchEvent(
      new MessageEvent('heartbeat', { data: JSON.stringify({ cursor: 0, at: 0, progress: {} }) }),
    );
    expect(useSignal.getState().state.progress).toEqual({});
  });

  it('closes everything when the shell goes', () => {
    stop();
    expect(open()).toHaveLength(0);
    vi.advanceTimersByTime(SILENCE_MS * 3);
    expect(FakeSource.all).toHaveLength(1);
    stop = () => {};
  });
});
