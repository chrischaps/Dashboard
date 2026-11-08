import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  closeOutSkill,
  closeOutText,
  emptySnapshot,
  epicGraph,
  type Issue,
  type LaunchOutcome,
  type Run,
  type Skill,
  type SubIssueLink,
} from '@signal/shared';
import { goCommands } from '../../command/goCommands';
import { ISSUE_ACTIONS } from '../../routes/project/focus/actions';
import { EpicGraph } from './EpicGraph';
import {
  NODE_W,
  epicBlocker,
  epicPlanText,
  layoutEpic,
  runnableEpic,
  runningIssues,
  stageOf,
  stepFocus,
} from './model';

// Run this epic (#166): the chain the issue names, A; then B and C after A.
const P = 'chrischaps/dashboard';
/** Signal's own close-epic, a repo skill of P's. */
const closer = {
  id: `repo:${P}:close-epic`,
  name: 'close-epic',
  source: 'repo',
  projectId: P,
} as Skill;
const link = (
  n: number,
  title: string,
  dependsOn: number[] = [],
  over: Partial<SubIssueLink> = {},
) => ({ n, title, state: 'open', blockedBy: [], dependsOn, ...over }) as SubIssueLink;
const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  projectId: P,
  n,
  title: `issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-29T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...over,
});
const A = 601;
const B = 602;
const C = 603;
const EPIC = 600;
const epic = issue(EPIC, {
  title: 'Run an epic',
  labels: ['epic'],
  subIssues: { total: 3, completed: 0 },
  subIssueLinks: [
    link(A, 'A the graph'),
    link(B, 'B the engine', [A], { blockedBy: [{ n: A, state: 'open' }] }),
    link(C, 'C the form', [A]),
  ],
});
const issues = (closed: number[] = []) =>
  Object.fromEntries(
    [epic, issue(A), issue(B), issue(C)].map((i) => [
      `${P}#${i.n}`,
      closed.includes(i.n) ? { ...i, state: 'closed' as const } : i,
    ]),
  );

describe('Run this epic… in Issue focus (#166)', () => {
  it('is offered on an epic with open sub-issues, not on a plain issue', () => {
    expect(runnableEpic(epic)).toBe(true);
    expect(runnableEpic(issue(A))).toBe(false);
    expect(runnableEpic({ ...epic, subIssues: { total: 3, completed: 3 } })).toBe(false);
    expect(runnableEpic({ ...epic, state: 'closed' })).toBe(false);
    const action = ISSUE_ACTIONS.find((a) => a.key === 'run-epic')!;
    expect(action).toMatchObject({ label: 'Run this epic', asks: true, epic: true });
  });

  it('reaches the command bar only for the epic', () => {
    const state = {
      ...emptySnapshot(),
      projects: { [P]: { id: P, name: 'Dashboard', remote: null, aliases: [] } as never },
      issues: issues(),
    };
    const labels = goCommands({ state, projectId: P, navigate: () => {} }).map((c) => c.label);
    expect(labels).toContain(`Run this epic #${EPIC}`);
    expect(labels).not.toContain(`Run this epic #${A}`);
    expect(labels).toContain(`Send an agent to #${A}`);
  });
});

describe('the epic graph in the launch form (#166)', () => {
  const layout = layoutEpic(epicGraph(epic, issues()));
  const node = (n: number) => layout.nodes.find((x) => x.n === n)!;

  it('draws A solid on the left, B and C dashed after it, waiting on A', () => {
    expect(node(A)).toMatchObject({
      look: 'ready',
      col: 0,
      caption: 'no dependencies found',
    });
    expect(node(B)).toMatchObject({ look: 'waiting', col: 1, row: 0, caption: `waits on #${A}` });
    expect(node(C)).toMatchObject({ look: 'waiting', col: 1, row: 1, caption: `waits on #${A}` });
    // A sits centred against its column of two.
    expect(node(A).y).toBe((node(B).y + node(C).y) / 2);
    expect(node(B).x).toBeGreaterThan(node(A).x + NODE_W);
    expect(layout.edges.map((e) => [e.from, e.to, e.source])).toEqual([
      [A, B, 'both'],
      [A, C, 'body'],
    ]);
    expect(layout.edges[0]!.d).toMatch(new RegExp(`^M${NODE_W} `));
    expect(epicPlanText(layout, closeOutText(EPIC, closer))).toBe(
      `#${A} starts now, through the queue · 2 as their blockers merge · /close-epic ${EPIC} last`,
    );
  });

  it('names the close-out by the skill it will run, or in words where there is none (#163)', () => {
    const skills = { [closer.id]: closer };
    expect(closeOutText(EPIC, closeOutSkill(skills, P))).toBe(`/close-epic ${EPIC}`);
    // Signal's own repo skill isn't any other project's: there it's asked for in words.
    expect(closeOutSkill(skills, 'chrischaps/terrarium')).toBeNull();
    expect(epicPlanText(layoutEpic(epicGraph(epic, issues())), closeOutText(EPIC, null))).toMatch(
      new RegExp(`· a close-out of #${EPIC} last$`),
    );
    // One installed for every project serves them all.
    const global = {
      ...closer,
      id: 'global:close-epic',
      source: 'global',
      projectId: null,
    } as Skill;
    expect(closeOutSkill({ [global.id]: global }, 'chrischaps/terrarium')).toBe(global);
  });

  it('says when nothing at all says a sub-issue may start first', () => {
    expect(node(A).noDeps).toBe(true);
    expect(node(B).noDeps).toBe(false);
    // A body that says `Nothing.` has answered (#183): ready, and no second look asked for.
    const said = {
      ...epic,
      subIssueLinks: epic.subIssueLinks!.map((l) => (l.n === A ? { ...l, saysDeps: true } : l)),
    };
    const first = layoutEpic(epicGraph(said, issues()));
    expect(first.nodes.find((n) => n.n === A)).toMatchObject({
      look: 'ready',
      caption: 'ready · depends on nothing',
      noDeps: false,
    });
    const html = renderToStaticMarkup(<EpicGraph layout={first} label="Sub-issues" />);
    expect(html).not.toContain('data-nodeps');
    expect(html).toContain(`aria-label="#${A} A the graph: ready · depends on nothing"`);
    // Once A closes, B and C are ready because their blocker is closed, not for want of a line.
    const after = layoutEpic(epicGraph(epic, issues([A])));
    expect(after.nodes.find((n) => n.n === B)).toMatchObject({
      look: 'ready',
      caption: 'ready · blockers closed',
    });
    expect(after.edges.every((e) => !e.holds)).toBe(true);
  });

  it('leaves a sub-issue a live run already has alone', () => {
    const r = { kind: 'agent', projectId: P, issueN: A, status: 'running' } as Run;
    const running = runningIssues({ r }, P);
    expect([...running]).toEqual([A]);
    const busy = layoutEpic(epicGraph(epic, issues()), running);
    expect(busy.nodes.find((n) => n.n === A)!.caption).toBe('already running · left to it');
    expect(epicPlanText(busy, closeOutText(EPIC, closer))).toMatch(
      /^nothing starts now · 2 as .* · 1 already running/,
    );
  });

  it('refuses to start a graph it can’t trust', () => {
    const none = new Set<number>();
    expect(epicBlocker(undefined, null, none)).toMatch(/hasn’t read this issue/);
    expect(epicBlocker({ n: EPIC, subIssueLinks: [] }, null, none)).toMatch(/sub-issues yet/);
    const loop = {
      ...epic,
      subIssueLinks: [link(A, 'A', [B]), link(B, 'B', [A])],
    };
    expect(epicBlocker(loop, epicGraph(loop, issues()), none)).toMatch(/^Dependency cycle: #601/);
    expect(epicBlocker(epic, epicGraph(epic, issues()), none)).toBeNull();
    // #298: a graph read in part would launch only what it holds.
    const short = { ...epic, subIssuesUnread: 25 };
    expect(epicBlocker(short, epicGraph(short, issues()), none)).toMatch(
      /^Signal couldn't read 25 of #600's sub-issues/,
    );
    expect(epicBlocker(epic, epicGraph(epic, issues()), new Set([A, B, C]))).toMatch(
      /already has a run/,
    );
  });

  it('walks the graph by arrow keys, along the edges', () => {
    expect(stepFocus(layout, A, 'ArrowRight')).toBe(B);
    expect(stepFocus(layout, B, 'ArrowDown')).toBe(C);
    expect(stepFocus(layout, C, 'ArrowDown')).toBeNull();
    expect(stepFocus(layout, C, 'ArrowLeft')).toBe(A);
    expect(stepFocus(layout, A, 'ArrowLeft')).toBeNull();
    expect(stepFocus(layout, A, 'End')).toBe(C);
    expect(stepFocus(layout, C, 'Home')).toBe(A);
    expect(stepFocus(layout, A, 'Tab')).toBeNull(); // Tab leaves the graph for the next field
  });

  it('is one Tab stop, each node reading out what it waits on', () => {
    const html = renderToStaticMarkup(<EpicGraph layout={layout} label="Sub-issues" />);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(2);
    expect(html).toContain(`data-n="${A}" data-look="ready" data-nodeps="true" tabindex="0"`);
    expect(html).toContain(`aria-label="#${B} B the engine: waits on #${A}"`);
    expect(html.match(/data-look="waiting"/g)).toHaveLength(2);
    expect(html).toContain('data-source="body"');
  });
});

describe('after Start (#166)', () => {
  const run = (over: Partial<Run>): Run => ({
    id: 'r',
    kind: 'agent',
    args: [],
    status: 'blocked',
    startedAt: '2026-10-29T00:00:00Z',
    endedAt: null,
    sessionId: null,
    result: null,
    target: 'worktree',
    url: null,
    projectId: P,
    issueN: B,
    skillId: null,
    ...over,
  });
  const at = (r: Run) =>
    stageOf(
      { run: r, name: `#${r.issueN}`, ok: true, error: null } as LaunchOutcome,
      r,
      { sessions: {} },
      new Map(),
      0,
    );
  const hold = { epic: EPIC, name: 'x', cwd: null, worktree: null };

  it('shows B and C as blocked on A, and the close-out behind them all', () => {
    expect(at(run({ result: { ...hold, blockedBy: [A] } }))).toEqual({
      stage: 'blocked',
      waitingOn: [`#${A}`],
      closeOut: false,
      paused: [],
      merged: [],
      stalled: null,
    });
    // #288: one in a cycle, or behind one, carries the cycle.
    expect(at(run({ result: { ...hold, blockedBy: [B], stalled: [B, C] } }))).toMatchObject({
      stage: 'blocked',
      stalled: [B, C],
    });
    expect(
      at(run({ issueN: EPIC, result: { ...hold, blockedBy: [A, B, C], closeOut: true } })),
    ).toMatchObject({ stage: 'blocked', closeOut: true, waitingOn: ['#601', '#602', '#603'] });
    expect(
      at(
        run({
          result: {
            ...hold,
            blockedBy: [A],
            // As stored before #202: one object, read as a list of one.
            paused: { by: A, status: 'failed', at: '2026-10-29T01:00:00Z' },
          },
        }),
      ),
    ).toMatchObject({ stage: 'blocked', paused: [A] });
    expect(
      at(
        run({
          result: {
            ...hold,
            blockedBy: [A, B],
            paused: [
              { by: B, status: 'failed', at: '2026-10-29T01:01:00Z' },
              { by: A, status: 'stopped', at: '2026-10-29T01:00:00Z' },
            ],
          },
        }),
      ),
    ).toMatchObject({ stage: 'blocked', paused: [A, B] });
  });

  it('follows a released one like any launch', () => {
    expect(at(run({ status: 'running', result: { epic: EPIC } }))).toEqual({ stage: 'starting' });
  });
});
