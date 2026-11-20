import { describe, expect, it } from 'vitest';
import type { Issue, Patch, Run, Snapshot, SweepProgress } from '@signal/shared';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { Store } from './store/store.js';

const issue = (n: number): Issue => ({
  projectId: 'p',
  n,
  title: `Issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-28T00:00:00.000Z',
  claimedBy: null,
  claimedAt: null,
});

// The daemon's own Host (#2), and the install token as EventSource sends it.
const events = (token?: string) =>
  `http://127.0.0.1:4317/events${token === undefined ? '' : `?token=${encodeURIComponent(token)}`}`;

interface Frame {
  event?: string;
  id?: string;
  retry?: string;
  data?: string;
}

/**
 * Opens /events and parses SSE frames until `until` holds, then disconnects. `afterFirst`
 * runs once the first frame has arrived, to publish something mid-stream.
 */
async function collect(
  app: ReturnType<typeof createApp>,
  token: string,
  headers: Record<string, string>,
  until: (frames: Frame[]) => boolean,
  afterFirst?: () => void,
): Promise<Frame[]> {
  const res = await app.request(events(token), { headers });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const frames: Frame[] = [];
  let buffer = '';
  while (!until(frames)) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame: Frame = {};
      for (const line of buffer.slice(0, cut).split('\n')) {
        const i = line.indexOf(':');
        if (i > 0) frame[line.slice(0, i) as keyof Frame] = line.slice(i + 1).trim();
      }
      buffer = buffer.slice(cut + 2);
      frames.push(frame);
      if (frames.length === 1) afterFirst?.();
    }
  }
  await reader.cancel();
  return frames;
}

describe('GET /events', () => {
  it('refuses a connect without the install token', async () => {
    const config = loadConfig(['--dev']);
    const app = createApp(config);
    expect((await app.request(events())).status).toBe(403);
    expect((await app.request(events('wrong'))).status).toBe(403);

    const res = await app.request(events(config.token));
    expect(res.status).toBe(200);
    await res.body!.cancel();
  });

  it('sends a snapshot, then live patches, then heartbeats', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'issue.updated', issue: issue(1) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store, events: { heartbeatMs: 20 } });

    const frames = await collect(
      app,
      config.token,
      {},
      (f) => f.some((x) => x.event === 'heartbeat'),
      () => store.publish({ kind: 'issue.updated', issue: issue(2) }),
    );

    const [snapshot, patch] = frames;
    expect(snapshot).toMatchObject({ event: 'snapshot', id: '1', retry: '1000' });
    expect(Object.keys((JSON.parse(snapshot!.data!) as Snapshot).issues)).toEqual(['p#1']);
    expect(patch).toMatchObject({ event: 'patch', id: '2' });
    expect((JSON.parse(patch!.data!) as Patch).event.kind).toBe('issue.updated');
    const beat = frames.find((f) => f.event === 'heartbeat')!;
    expect(JSON.parse(beat.data!)).toMatchObject({ cursor: 2, github: null }); // #181: the quota rides along
    expect(beat.id).toBeUndefined();
  });

  // #303: a sweep's progress moves every second or two; it goes out live but is never logged.
  it("sends a sweep's progress as it moves, with no id, and in the heartbeat", async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'issue.updated', issue: issue(1) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store, events: { heartbeatMs: 20 } });
    const progress: SweepProgress = {
      schema: 'signal.sweep.progress/1',
      at: '2026-11-09T19:47:00.000Z',
      phase: 'worktrees',
      done: 41,
      total: 99,
      step: { done: 31, total: 88 },
      freedBytes: 52 * 1024 ** 3,
      current: 'Dashboard-251',
    };
    const cursor = store.cursor();

    const frames = await collect(
      app,
      config.token,
      {},
      (f) => f.some((x) => x.event === 'heartbeat'),
      () => store.reportProgress('run-1', progress),
    );

    const sent = frames.find((f) => f.event === 'progress')!;
    expect(sent.id).toBeUndefined();
    expect(JSON.parse(sent.data!)).toEqual({ runId: 'run-1', progress });
    const beat = frames.find((f) => f.event === 'heartbeat')!;
    expect(JSON.parse(beat.data!).progress).toEqual({ 'run-1': progress });
    expect(store.snapshot().progress).toEqual({ 'run-1': progress });
    // Nothing logged: the cursor, and so the Stream, never moved.
    expect(store.cursor()).toBe(cursor);
  });

  it('resumes from Last-Event-ID with only the missed patches', async () => {
    const store = Store.open({ path: ':memory:' });
    for (let n = 1; n <= 5; n++) store.publish({ kind: 'issue.updated', issue: issue(n) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store });

    const frames = await collect(app, config.token, { 'Last-Event-ID': '3' }, (f) => f.length >= 3);
    expect(frames.map((f) => [f.event, f.id])).toEqual([
      ['heartbeat', undefined],
      ['patch', '4'],
      ['patch', '5'],
    ]);
  });

  it('falls back to a snapshot when the id is unknown', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'issue.updated', issue: issue(1) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store });

    const frames = await collect(
      app,
      config.token,
      { 'Last-Event-ID': '99' },
      (f) => f.length >= 1,
    );
    expect(frames[0]).toMatchObject({ event: 'snapshot', id: '1' });
  });

  it('lets go of its subscription when the client leaves', async () => {
    const store = Store.open({ path: ':memory:' });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store });
    // The routes' own subscriptions (the launch queue's, #132) stay; the client's must go.
    const bus = (store as unknown as { bus: { size: number } }).bus;
    const before = bus.size;
    await collect(app, config.token, {}, (f) => f.length >= 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(bus.size).toBe(before);
  });
});

describe('GET /events, lean (#308)', () => {
  const big = { items: 'x'.repeat(200_000) };
  const sweep = (id: string, status: Run['status'], result: unknown): Run => ({
    id,
    kind: 'skill',
    args: [],
    status,
    startedAt: '2026-11-16T05:53:35.699Z',
    endedAt: status === 'running' ? null : '2026-11-16T05:55:00.000Z',
    sessionId: null,
    result,
    target: null,
    url: null,
    projectId: null,
    issueN: null,
    skillId: 'global:sweep',
  });

  it('sends an ended run without its big result, and a live one whole', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'run.updated', run: sweep('done', 'done', big) });
    store.publish({ kind: 'run.updated', run: sweep('live', 'running', big) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store });

    const [frame] = await collect(app, config.token, {}, (f) => f.length >= 1);
    const snapshot = JSON.parse(frame!.data!) as Snapshot;
    expect(snapshot.runs.done).toMatchObject({ result: null, resultOmitted: true });
    expect(snapshot.runs.done!.resultBytes).toBe(Buffer.byteLength(JSON.stringify(big)));
    expect(snapshot.runs.live!.result).toEqual(big);
    expect(frame!.data!.length).toBeLessThan(250_000);
  });

  it('sends a sweep that ends mid-stream without its plan, live patch and resume alike', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'run.updated', run: sweep('s', 'running', null) });
    const config = loadConfig(['--dev']);
    const app = createApp(config, { store });

    const live = await collect(
      app,
      config.token,
      {},
      (f) => f.length >= 2,
      () => store.publish({ kind: 'run.updated', run: sweep('s', 'done', big) }),
    );
    const ended = JSON.parse(live[1]!.data!) as Patch;
    expect(ended.event).toMatchObject({
      kind: 'run.updated',
      run: { id: 's', resultOmitted: true },
    });

    const resumed = await collect(
      app,
      config.token,
      { 'Last-Event-ID': '1' },
      (f) => f.length >= 2,
    );
    expect(resumed[1]!.data!.length).toBeLessThan(2_000);
    expect((JSON.parse(resumed[1]!.data!) as Patch).event).toMatchObject({
      run: { resultOmitted: true },
    });
  });
});
