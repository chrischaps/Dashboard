// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANCEL_EPIC_PATH,
  emptySnapshot,
  sessionActionPath,
  type EpicHold,
  type Issue,
  type Run,
  type Session,
  type Snapshot,
} from '@signal/shared';
import { board } from '../../routes/project/board/lanes';
import { EpicRun } from '../../routes/project/focus/IssueFocus';
import { blockedRows } from '../../routes/field/working';
import { useSignal } from '../../store/signal';
import { cancelEpicRun } from './budget';
import { CancelEpicRun } from './CancelEpicRun';
import { LaunchForm } from './LaunchForm';

// Cancel epic run (#182): the run as the issue found it on a real epic, its first sub-issue
// failed, and the second and the close-out paused behind it.
const P = 'chrischaps/signal-epic-sandbox';
const EPIC = 1;
const A = 2;
const B = 3;
const NOW = Date.parse('2026-10-30T12:00:00Z');

const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  projectId: P,
  n,
  title: n === EPIC ? 'Sandbox epic' : `sub-issue ${n}`,
  state: 'open',
  labels: n === EPIC ? ['epic'] : [],
  updatedAt: '2026-10-30T10:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...over,
});
const run = (id: string, n: number, status: Run['status'], result: unknown): Run => ({
  id,
  kind: 'agent',
  args: [],
  status,
  startedAt: '2026-10-30T11:00:00Z',
  endedAt: null,
  sessionId: null,
  result,
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: n,
  skillId: null,
});
const paused = (blockedBy: number[], closeOut = false): EpicHold => ({
  epic: EPIC,
  blockedBy,
  name: `#${blockedBy.join(',')} waits`,
  cwd: null,
  worktree: null,
  closeOut,
  paused: [{ by: A, status: 'failed', at: '2026-10-30T11:05:00Z' }],
});

function stalled(): Snapshot {
  const s = emptySnapshot();
  s.projects = {
    [P]: {
      id: P,
      name: 'signal-epic-sandbox',
      path: `/dev/${P}`,
      remote: null,
      aliases: [],
      hidden: false,
      links: [],
    },
  };
  for (const n of [EPIC, A, B]) s.issues[`${P}#${n}`] = issue(n);
  s.issues[`${P}#${EPIC}`]!.subIssueLinks = [
    { n: A, title: `sub-issue ${A}`, state: 'open', blockedBy: [], dependsOn: [] },
    { n: B, title: `sub-issue ${B}`, state: 'open', blockedBy: [], dependsOn: [A] },
  ] as unknown as Issue['subIssueLinks'];
  s.runs = {
    a: { ...run('a', A, 'failed', { epic: EPIC }), endedAt: '2026-10-30T11:05:00Z' },
    b: run('b', B, 'blocked', paused([A])),
    z: run('z', EPIC, 'blocked', paused([A, B], true)),
  };
  return s;
}

/** What signald's `cancelEpic` writes: each waiting run stopped, its epic kept. */
function cancelled(s: Snapshot): Snapshot {
  const runs = { ...s.runs };
  for (const id of ['b', 'z'])
    runs[id] = {
      ...runs[id]!,
      status: 'stopped',
      endedAt: '2026-10-30T12:00:00Z',
      result: { cancelled: { name: 'x' }, epic: EPIC, epicCancelled: true },
    };
  return { ...s, runs };
}

const button = /<button[^>]*aria-label="Cancel epic run #1: takes back all 2 runs still waiting"/;

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = (node: React.ReactElement) => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  return renderToStaticMarkup(node);
};
const form = () =>
  render(
    <LaunchForm
      request={{ projectId: P, issues: [], skillId: null, epic: EPIC, from: 'focus' }}
      onClose={() => {}}
    />,
  );

beforeEach(() => useSignal.setState({ state: stalled() }));
afterEach(() => vi.unstubAllGlobals());

describe('Cancel epic run (#182)', () => {
  it('posts the epic to the cancel route, once', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      posts.push([url, init.method, JSON.parse(init.body as string)]);
      return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
    });
    expect(await cancelEpicRun(P, EPIC)).toBeNull();
    expect(posts).toEqual([[CANCEL_EPIC_PATH, 'POST', { projectId: P, epic: EPIC }]]);
  });

  it("says signald's refusal", async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'projectId and epic' }), { status: 400 }),
      ),
    );
    expect(await cancelEpicRun(P, EPIC)).toBe('projectId and epic');
  });

  it("is on the epic's Issue focus beside the run's progress", () => {
    const html = render(<EpicRun projectId={P} epic={EPIC} />);
    expect(html).toContain('2 paused · 1 failed');
    expect(html).toMatch(button);
    expect(html).toContain('Cancel epic run</button>');
  });

  it('takes every card with it once signald has stopped the runs', () => {
    const before = stalled();
    expect(board(before, P, NOW).blocked).toHaveLength(2);
    expect(blockedRows(before, NOW)).toHaveLength(2);

    useSignal.setState({ state: cancelled(before) });
    expect(render(<EpicRun projectId={P} epic={EPIC} />)).toBe('');
    expect(board(cancelled(before), P, NOW).blocked).toEqual([]);
    expect(blockedRows(cancelled(before), NOW)).toEqual([]);
  });

  it('is offered by Run this epic… on an epic already running, in place of the bare error', () => {
    const html = form();
    expect(html).toContain('class="lf-epic-live"');
    expect(html).toContain('#1 is already running as an epic, and 2 runs of it still wait.');
    expect(html).toMatch(button);
    // Start stays off until the run is cancelled.
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);

    useSignal.setState({ state: cancelled(stalled()) });
    const after = form();
    expect(after).not.toContain('lf-epic-live');
    expect(after).not.toContain('is already running');
  });

  it('names the branch the run lands on, above the graph, once GitHub has named it (#200)', () => {
    const s = cancelled(stalled());
    useSignal.setState({ state: s });
    const unknown = form();
    expect(unknown).toContain('Signal hasn&#x27;t read this repo&#x27;s default branch');
    expect(unknown).not.toContain('lf-epic-branch');

    s.projects[P] = { ...s.projects[P]!, defaultBranch: 'master' };
    useSignal.setState({ state: { ...s } });
    const html = form();
    expect(html).toContain('<code class="lf-epic-branch">master</code>');
    expect(html).toContain('open its PR against master');
    expect(html.indexOf('lf-epic-base')).toBeLessThan(html.indexOf('lf-graph'));
  });

  it('draws nothing when nothing waits and nothing holds the epic', () => {
    const html = renderToStaticMarkup(
      <CancelEpicRun projectId={P} epic={EPIC} live={{ waiting: 0, carryOn: [], holding: [] }} />,
    );
    expect(html).toBe('');
    const one = renderToStaticMarkup(
      <CancelEpicRun projectId={P} epic={EPIC} live={{ waiting: 1, carryOn: [A], holding: [] }} />,
    );
    expect(one).toContain('takes back the 1 run still waiting · #2 carries on');
  });
});

// #271: every waiting run of the epic has started, so there's nothing to cancel, and a session
// still holds the epic. Run this epic… names it, with how long it has been so, and stops it.
describe('the sessions holding an epic run (#271)', () => {
  const sid = 'aaaa1111-0000-0000-0000-000000000000';
  const session = (status: Session['status'], since: string): Session => ({
    sessionId: sid,
    pid: 5100,
    projectId: P,
    cwd: `/dev/${P}/.claude/worktrees/signal-2-ab12`,
    kind: 'background',
    name: '#2 sub-issue 2',
    status,
    issueN: A,
    rssBytes: 1,
    startedAt: '2026-10-30T11:00:00Z',
    seenAt: since,
    statusSince: since,
  });
  /** A's session working on open #2; B and the close-out already taken back. */
  const held = (status: Session['status'] = 'working', since = '2026-10-30T11:48:00Z') => {
    const s = cancelled(stalled());
    s.runs.a = { ...run('a', A, 'running', { epic: EPIC }), sessionId: sid };
    s.sessions = { [sid]: session(status, since) };
    return s;
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('Run this epic… names the working session that holds it, and offers to stop it', () => {
    useSignal.setState({ state: held() });
    const html = form();
    expect(html).toContain(
      '#1 is still running as an epic: #2 carries on. It can run again once that session ends, or its issue closes while it sits idle; or stop it below.',
    );
    // Nothing waits, so there's no cancel: the way out is the session itself.
    expect(html).not.toMatch(/Cancel epic run/);
    expect(html).toContain('the session holding #1');
    expect(html).toMatch(/data-status="working"[^]*#2[^]*working for 12 min/);
    expect(html).toMatch(/<button[^>]*aria-label="Stop session: #2&#x27;s, which holds epic #1"/);
  });

  it("is on the epic's Issue focus too, beside the cancel while runs still wait", () => {
    const s = held('idle', '2026-10-29T22:00:00Z');
    s.runs.b = run('b', B, 'blocked', paused([A]));
    useSignal.setState({ state: s });
    const html = render(<EpicRun projectId={P} epic={EPIC} />);
    expect(html).toContain('Cancel epic run</button>');
    expect(html).toContain('idle for 14 h');
    expect(html).toContain('Stop session</button>');
  });

  it('asks once in the row, then posts claude stop for that one session', async () => {
    const posts: [string, string | undefined][] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      posts.push([url, init.method]);
      return Promise.resolve(
        new Response(JSON.stringify({ verb: 'stop', ok: true, run: {} }), { status: 200 }),
      );
    });
    useSignal.setState({ state: held() });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(<EpicRun projectId={P} epic={EPIC} />));
    const press = async (b: Element | null | undefined) => {
      if (!b) throw new Error('no such button');
      await act(async () => {
        b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await Promise.resolve();
      });
    };
    await press(host.querySelector('.epic-holding-stop'));
    // Nothing is posted until the row's own confirm: stopping a working session is Chris's call.
    expect(posts).toEqual([]);
    const ask = host.querySelector('[role="alertdialog"][aria-label="Stop #2\'s session?"]');
    expect(ask?.textContent).toContain('It is working now, and stops mid-change.');
    await press(ask?.querySelector('[data-go]'));
    expect(posts).toEqual([[sessionActionPath(sid, 'stop'), 'POST']]);
    act(() => root.unmount());
    host.remove();
  });
});
