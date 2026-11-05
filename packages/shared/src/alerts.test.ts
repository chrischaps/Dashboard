import { describe, expect, it } from 'vitest';
import { alertItems, alertLine } from './alerts.ts';
import type { Run } from './actions.ts';
import type { Snapshot } from './events.ts';
import type { CiRun, Project, Session } from './model.ts';
import { emptySnapshot } from './reduce.ts';

const NOW = Date.parse('2026-11-05T12:00:00Z');
const ID = 'chrischaps/dashboard';
const project = (over: Partial<Project> = {}): Project => ({
  id: ID,
  name: 'Dashboard',
  path: 'C:/dev/Dashboard',
  remote: null,
  aliases: [],
  hidden: false,
  links: [],
  ...over,
});
const state = (over: Partial<Snapshot>): Snapshot => ({
  ...emptySnapshot(),
  projects: { [ID]: project() },
  ...over,
});
const session = (id: string, status: Session['status']): Session => ({
  sessionId: id,
  pid: 1,
  projectId: ID,
  cwd: '',
  kind: 'background',
  name: id,
  status,
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-11-05T11:00:00Z',
  seenAt: '2026-11-05T11:00:00Z',
});
const ci = (id: number, conclusion: string, createdAt: string, workflow = 'CI'): CiRun => ({
  projectId: ID,
  id,
  workflow,
  runNumber: id,
  status: 'completed',
  conclusion,
  sha: 'x',
  url: `https://github.com/x/${id}`,
  createdAt,
  updatedAt: createdAt,
});
const run = (id: string, over: Partial<Run>): Run => ({
  id,
  kind: 'agent',
  args: [],
  status: 'failed',
  startedAt: '2026-11-05T10:00:00Z',
  endedAt: '2026-11-05T10:30:00Z',
  sessionId: null,
  result: null,
  target: null,
  url: null,
  projectId: ID,
  issueN: 9,
  skillId: null,
  ...over,
});

describe('alertItems', () => {
  it('counts a waiting session, and not an idle or working one', () => {
    const items = alertItems(
      state({
        sessions: {
          a: session('a', 'waiting'),
          b: session('b', 'idle'),
          c: session('c', 'working'),
        },
      }),
      NOW,
    );
    expect(items.map((i) => i.key)).toEqual(['waiting:a']);
  });

  it("leaves out a hidden project's items", () => {
    const items = alertItems(
      state({
        projects: { [ID]: project({ hidden: true }) },
        sessions: { a: session('a', 'waiting') },
      }),
      NOW,
    );
    expect(items).toEqual([]);
  });

  it("takes a workflow's newest finished run as its last word", () => {
    const red = ci(1, 'failure', '2026-11-05T09:00:00Z');
    const green = ci(2, 'success', '2026-11-05T10:00:00Z');
    expect(alertItems(state({ ci: { [ID]: [green, red] } }), NOW)).toEqual([]);
    const items = alertItems(state({ ci: { [ID]: [red] } }), NOW);
    expect(items.map((i) => i.key)).toEqual([`failed:ci:${ID}:1`]);
  });

  it('keeps workflows apart, and ignores a cancel or an old failure', () => {
    const items = alertItems(
      state({
        ci: {
          [ID]: [
            ci(1, 'failure', '2026-11-05T09:00:00Z', 'Lint'),
            ci(2, 'success', '2026-11-05T10:00:00Z', 'Test'),
            ci(3, 'cancelled', '2026-11-05T10:00:00Z', 'Deploy'),
            ci(4, 'failure', '2026-10-20T10:00:00Z', 'Old'),
          ],
        },
      }),
      NOW,
    );
    expect(items.map((i) => i.title)).toEqual(['Lint #1']);
  });

  it('counts a failed agent until a later run on its issue answers it', () => {
    const failed = run('r1', {});
    expect(alertItems(state({ runs: { r1: failed } }), NOW).map((i) => i.key)).toEqual([
      'failed:run:r1',
    ]);
    const answered = run('r2', { status: 'running', startedAt: '2026-11-05T11:00:00Z' });
    expect(alertItems(state({ runs: { r1: failed, r2: answered } }), NOW)).toEqual([]);
    const action = run('r3', { kind: 'action', issueN: null });
    expect(alertItems(state({ runs: { r3: action } }), NOW)).toEqual([]);
  });
});

describe('alertLine', () => {
  it('says how many, in a steady order, and leaves out the rest', () => {
    expect(alertLine({ review: 1, waiting: 2 })).toBe('2 sessions waiting · 1 PR ready');
    expect(alertLine({ failed: 1, stalled: 2, waiting: 0 })).toBe('1 run failed · 2 epics stalled');
    expect(alertLine({})).toBe('');
  });
});
