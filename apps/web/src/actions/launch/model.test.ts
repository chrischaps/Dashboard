import { describe, expect, it } from 'vitest';
import type { Issue, LaunchOutcome, Run, Session } from '@signal/shared';
import { useSelectionStore } from '../../routes/project/issues/selection';
import { commandsFor, type CommandContext } from '../seams';
import { launchCommands } from './commands';
import {
  launchBlocker,
  parseIssueList,
  previewSessions,
  slotsLine,
  stageOf,
  trustHint,
} from './model';
import { emptySnapshot } from '@signal/shared';

const P = 'chrischaps/dashboard';
const issue = (n: number, title: string): Issue => ({
  projectId: P,
  n,
  title,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-28T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
});
const issues = {
  [`${P}#22`]: issue(22, 'Launch form and runner'),
  [`${P}#23`]: issue(23, 'Attach'),
};

const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  kind: 'agent',
  args: [],
  status: 'running',
  startedAt: '2026-10-28T00:00:00Z',
  endedAt: null,
  sessionId: null,
  result: null,
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: 22,
  skillId: null,
  ...over,
});
const outcome = (over: Partial<LaunchOutcome> = {}): LaunchOutcome => ({
  run: run(),
  name: '#22 Launch form and runner',
  ok: true,
  error: null,
  ...over,
});

describe('the launch form model', () => {
  it('previews the sessions as signald will name them', () => {
    expect(previewSessions({ issues }, P, [22, 23], true, null).map((s) => s.name)).toEqual([
      '#22 Launch form and runner',
      '#23 Attach',
    ]);
    expect(previewSessions({ issues }, P, [22, 23], false, null).map((s) => s.name)).toEqual([
      '#22 #23 Launch form and runner',
    ]);
    expect(previewSessions({ issues }, P, [], true, 'sweep').map((s) => s.name)).toEqual([
      '/sweep',
    ]);
  });

  it('reads issue numbers however they are typed', () => {
    expect(parseIssueList('#22, 23 #22 x0')).toEqual([22, 23]);
  });

  it('says what is missing', () => {
    const b = { projectId: P, issues: [], skillId: null, brief: '' };
    expect(launchBlocker({ ...b, projectId: '' })).toBe('pick a project');
    expect(launchBlocker(b)).toMatch(/issue or a skill/);
    expect(launchBlocker({ ...b, brief: 'do it' })).toBeNull();
  });

  it('follows a session from launch to the Board', () => {
    const sessions: Record<string, Session> = {};
    const seen = new Map<string, number>();
    expect(stageOf(outcome(), undefined, { sessions }, seen, 0)).toEqual({ stage: 'starting' });
    const linked = run({ sessionId: 'abc' });
    expect(stageOf(outcome(), linked, { sessions }, seen, 0)).toEqual({
      stage: 'linked',
      sessionId: 'abc',
    });
    sessions.abc = { sessionId: 'abc' } as Session;
    seen.set('abc', 1400);
    expect(stageOf(outcome(), linked, { sessions }, seen, 200)).toEqual({
      stage: 'board',
      sessionId: 'abc',
      ms: 1200,
    });
    expect(
      stageOf(
        outcome({ ok: false, error: 'Workspace not trusted.' }),
        undefined,
        { sessions },
        seen,
        0,
      ),
    ).toEqual({ stage: 'refused', error: 'Workspace not trusted.' });
    expect(trustHint('Workspace not trusted. Run `claude` in …')).toBe(true);
    const cloud = run({ target: 'cloud', url: 'https://claude.ai/code/session_1' });
    expect(stageOf(outcome(), cloud, { sessions }, seen, 0)).toEqual({
      stage: 'cloud',
      url: 'https://claude.ai/code/session_1',
    });
  });

  it('offers the Issues tab picks in the command bar', () => {
    const ctx = (projectId: string | null): CommandContext => ({
      state: emptySnapshot(),
      projectId,
      navigate: () => {},
    });
    expect(launchCommands(ctx(null)).map((c) => c.id)).toEqual(['launch:agent']);
    useSelectionStore.getState().set(P, [22, 23]);
    const [picked] = launchCommands(ctx(P));
    expect(picked).toMatchObject({ id: 'launch:selection', label: 'Launch 2 picked' });
    expect(commandsFor(ctx(P)).map((c) => c.id)).toContain('launch:selection');
    useSelectionStore.getState().clear(P);
  });
});

describe('the budget in the launch form (#133)', () => {
  const slots = (used: number, budget: number | null, waiting = 0) => ({
    budget,
    used,
    queue: Array.from({ length: waiting }, () => ({}) as never),
  });

  it('says nothing about slots when there is no budget', () => {
    expect(slotsLine(slots(4, null), 'worktree', 1)).toBeNull();
  });

  it('says how many slots are used, and which launches will wait', () => {
    expect(slotsLine(slots(2, 5), 'worktree', 1)).toBe('2 of 5 slots used');
    expect(slotsLine(slots(5, 5), 'worktree', 1)).toBe('5 of 5 slots used · this one will queue');
    expect(slotsLine(slots(4, 5), 'worktree', 3)).toBe('4 of 5 slots used · 2 of 3 will queue');
    // Nothing jumps the queue: with one waiting, a launch waits even with a slot free.
    expect(slotsLine(slots(4, 5, 1), 'checkout', 2)).toBe(
      '4 of 5 slots used · 1 waiting · all 2 will queue',
    );
    expect(slotsLine(slots(5, 5), 'cloud', 1)).toBe('5 of 5 slots used · cloud takes none');
  });

  it('shows a queued launch with its place, then follows it once it starts', () => {
    const queued = run({ status: 'queued' });
    const at = (r: Run, place: { position: number; of: number } | null = null) =>
      stageOf(outcome({ run: queued }), r, { sessions: {} }, new Map(), 0, place);
    expect(at(queued, { position: 2, of: 3 })).toEqual({ stage: 'queued', position: 2, of: 3 });
    // Off the queue (a drain took it): starting, like any launch.
    expect(at(run())).toEqual({ stage: 'starting' });
    // Cancelled before it started.
    expect(at(run({ status: 'stopped' }))).toEqual({ stage: 'ended', status: 'stopped' });
  });
});
