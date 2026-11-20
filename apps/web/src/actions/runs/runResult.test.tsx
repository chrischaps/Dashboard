// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runResultPath, type Run } from '@signal/shared';
import { FullRunOf } from './ResultPending';
import { forgetRunResults } from './runResult';

// A big result is read when its panel opens (#308): the Sweep run of 2026-11-16 05:53 carried a
// 749 KB plan, a third of msi's snapshot. The wire now brings it as `resultOmitted` with its size.
const PLAN = { planHash: 'abc', items: [{ id: 'worktree:/dev/Flint-979' }] };
const sweep = (over: Partial<Run> = {}): Run => ({
  id: '0449270b',
  kind: 'skill',
  args: [],
  status: 'done',
  startedAt: '2026-11-16T05:53:35.699Z',
  endedAt: '2026-11-16T05:55:00.000Z',
  sessionId: null,
  result: null,
  resultOmitted: true,
  resultBytes: 748_796,
  target: null,
  url: null,
  projectId: null,
  issueN: null,
  skillId: 'global:sweep',
  ...over,
});

/** What the panel was handed: its items, or nothing yet. */
const Panel = ({ run }: { run: Run }) => (
  <p data-panel={run.status}>
    {(run.result as typeof PLAN | null)?.items.map((i) => i.id).join(',') ?? 'no plan'}
    {run.resultOmitted ? ' (still marked omitted)' : ''}
  </p>
);

describe('FullRunOf (#308)', () => {
  let host: HTMLDivElement;
  let root: Root;
  let asked: string[];
  let answer: () => Promise<Response>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    forgetRunResults();
    asked = [];
    answer = async () => new Response(JSON.stringify({ id: '0449270b', result: PLAN }));
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return answer();
    });
    host = document.createElement('div');
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const show = (run: Run) =>
    act(() => root.render(<FullRunOf run={run}>{(r) => <Panel run={r} />}</FullRunOf>));
  const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));

  it('shows the size while it reads, then the panel with the whole plan', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const first = answer;
    answer = async () => (await held, first());
    show(sweep());
    expect(host.textContent).toBe('reading its result · 731 KB');
    expect(asked).toEqual([runResultPath('0449270b')]);
    release();
    await settle();
    expect(host.textContent).toBe('worktree:/dev/Flint-979');
  });

  it('hands a run that carries its result straight through, and asks for nothing', () => {
    show(sweep({ resultOmitted: undefined, resultBytes: undefined, result: PLAN }));
    expect(host.textContent).toBe('worktree:/dev/Flint-979');
    expect(asked).toEqual([]);
  });

  it('reads a sweep that ends while its panel is open, without a reload', async () => {
    show(
      sweep({ status: 'running', endedAt: null, resultOmitted: undefined, resultBytes: undefined }),
    );
    expect(host.textContent).toBe('no plan');
    show(sweep()); // the run.updated patch: done, the plan left behind
    await settle();
    expect(host.textContent).toBe('worktree:/dev/Flint-979');
    expect(asked).toHaveLength(1);
  });

  it('keeps what it read: reopening the panel asks again for nothing', async () => {
    show(sweep());
    await settle();
    act(() => root.unmount());
    root = createRoot(host);
    show(sweep());
    expect(host.textContent).toBe('worktree:/dev/Flint-979');
    expect(asked).toHaveLength(1);
  });

  it('says why when the read fails, and reads again when asked', async () => {
    answer = async () => new Response('{}', { status: 502 });
    show(sweep());
    await settle();
    expect(host.textContent).toContain('Couldn’t read its result (731 KB) · signald answered 502');
    answer = async () => new Response(JSON.stringify({ id: '0449270b', result: PLAN }));
    act(() => host.querySelector('button')!.click());
    await settle();
    expect(host.textContent).toBe('worktree:/dev/Flint-979');
    expect(asked).toHaveLength(2);
  });
});
