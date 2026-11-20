import { describe, expect, it } from 'vitest';
import { RESULT_INLINE_BYTES, type Patch, type Run, type RunStatus } from '@signal/shared';
import { leanPatch, leanRun, leanSnapshot } from './wire.js';
import { Store } from './store.js';

const run = (status: RunStatus, result: unknown, id = 'r1'): Run => ({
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

/** A result of about `bytes` bytes as JSON. */
const sized = (bytes: number) => ({ items: 'x'.repeat(bytes - '{"items":""}'.length) });

describe('leanRun (#308)', () => {
  it('keeps a result up to the limit, and leaves one over it behind with its size', () => {
    const at = sized(RESULT_INLINE_BYTES);
    expect(Buffer.byteLength(JSON.stringify(at))).toBe(RESULT_INLINE_BYTES);
    expect(leanRun(run('done', at)).result).toBe(at);

    const over = sized(RESULT_INLINE_BYTES + 1);
    const lean = leanRun(run('done', over));
    expect(lean).toMatchObject({
      result: null,
      resultOmitted: true,
      resultBytes: RESULT_INLINE_BYTES + 1,
    });
    expect(lean.status).toBe('done');
  });

  it("counts bytes, not characters, so a plan in another script isn't let through", () => {
    // 'é' is two bytes: half the limit in characters is the whole of it in bytes.
    const result = { items: 'é'.repeat(RESULT_INLINE_BYTES / 2) };
    expect(leanRun(run('done', result)).resultOmitted).toBe(true);
  });

  it('keeps a live run whole however big, so a running sweep still shows its progress', () => {
    const big = sized(RESULT_INLINE_BYTES * 4);
    for (const status of ['running', 'queued', 'blocked', 'paused'] as const)
      expect(leanRun(run(status, big)).result).toBe(big);
    // A failed run is ended: its big `{ problems, value }` stays behind too.
    expect(leanRun(run('failed', big)).resultOmitted).toBe(true);
  });

  it('hands back the same run when nothing is left behind', () => {
    const small = run('done', { ok: true });
    expect(leanRun(small)).toBe(small);
    const none = run('done', null);
    expect(leanRun(none)).toBe(none);
  });
});

describe('the wire, from a store (#308)', () => {
  const store = () => {
    const s = Store.open({ path: ':memory:' });
    s.publish({ kind: 'run.updated', run: run('done', sized(200_000), 'big') });
    s.publish({ kind: 'run.updated', run: run('done', { ok: 1 }, 'small') });
    return s;
  };

  it('lists the same runs, without the big result, and leaves the store whole', () => {
    const s = store();
    const lean = leanSnapshot(s.snapshot());
    expect(Object.keys(lean.runs).sort()).toEqual(['big', 'small']);
    expect(lean.runs.big).toMatchObject({ result: null, resultOmitted: true });
    expect(lean.runs.small!.result).toEqual({ ok: 1 });
    // signald's own readers still see the plan: cleanup, the launch queue, the Stream.
    expect(s.snapshot().runs.big!.result).toEqual(sized(200_000));
    expect(s.run('big')!.result).toEqual(sized(200_000));
  });

  it('trims the shared snapshot once, however many streams send it', () => {
    const s = store();
    expect(leanSnapshot(s.snapshot()).runs).toBe(leanSnapshot(s.snapshot()).runs);
  });

  it("trims a run.updated patch once, and passes every other patch through as it's", () => {
    const s = store();
    const patches: Patch[] = [];
    s.subscribe((p) => patches.push(p));
    s.publish({ kind: 'run.updated', run: run('done', sized(100_000), 'later') });
    s.publish({
      kind: 'issue.updated',
      issue: {
        projectId: 'p',
        n: 1,
        title: 'One',
        state: 'open',
        labels: [],
        updatedAt: '2026-11-16T00:00:00.000Z',
        claimedBy: null,
        claimedAt: null,
      },
    });
    const [ended, other] = patches;
    const lean = leanPatch(ended!);
    expect(lean.event).toMatchObject({ run: { id: 'later', resultOmitted: true } });
    expect(lean.entry).toBe(ended!.entry);
    expect(leanPatch(ended!)).toBe(lean);
    expect(leanPatch(other!)).toBe(other);
  });
});
