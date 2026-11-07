// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXTEND_EPIC_PATH,
  emptySnapshot,
  type EpicHold,
  type Issue,
  type Run,
  type Snapshot,
} from '@signal/shared';
import { EpicRun } from '../../routes/project/focus/IssueFocus';
import { useSignal } from '../../store/signal';
import { extendEpicRun } from './budget';

// Sub-issues linked mid-run (#291), as flint#260 had them in small: the run launched with A and
// B, and its sessions then filed three follow-ups, C, D and E, as sub-issues of the epic.
const P = 'chrischaps/flint';
const EPIC = 260;
const [A, B, C, D, E] = [261, 262, 288, 289, 290] as const;

const issue = (n: number): Issue => ({
  projectId: P,
  n,
  title: n === EPIC ? 'The living grove' : `sub-issue ${n}`,
  state: 'open',
  labels: n === EPIC ? ['epic'] : [],
  updatedAt: '2026-11-07T10:00:00Z',
  claimedBy: null,
  claimedAt: null,
});
const run = (id: string, n: number, status: Run['status'], result: unknown): Run => ({
  id,
  kind: 'agent',
  args: [],
  status,
  startedAt: '2026-11-06T11:00:00Z',
  endedAt: null,
  sessionId: null,
  result,
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: n,
  skillId: null,
});
const hold = (blockedBy: number[], extra: Partial<EpicHold> = {}): EpicHold => ({
  epic: EPIC,
  blockedBy,
  name: `#${blockedBy.join(',')} waits`,
  cwd: null,
  worktree: null,
  ...extra,
});

function grown(): Snapshot {
  const s = emptySnapshot();
  s.projects = {
    [P]: {
      id: P,
      name: 'flint',
      path: `/dev/${P}`,
      remote: null,
      aliases: [],
      hidden: false,
      links: [],
    },
  };
  for (const n of [EPIC, A, B, C, D, E]) s.issues[`${P}#${n}`] = issue(n);
  s.issues[`${P}#${EPIC}`]!.subIssueLinks = [A, B, C, D, E].map((n) => ({
    n,
    title: `sub-issue ${n}`,
    state: 'open',
    blockedBy: [],
    dependsOn: n === B ? [A] : [],
  })) as unknown as Issue['subIssueLinks'];
  s.runs = {
    a: run('a', A, 'running', { epic: EPIC }),
    b: run('b', B, 'blocked', hold([A])),
    z: run('z', EPIC, 'blocked', hold([A, B], { closeOut: true, members: [A, B] })),
  };
  return s;
}

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = () => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  return renderToStaticMarkup(<EpicRun projectId={P} epic={EPIC} />);
};

beforeEach(() => useSignal.setState({ state: grown() }));
afterEach(() => vi.unstubAllGlobals());

describe('sub-issues linked after an epic run launched (#291)', () => {
  it('lists them as not in this run, with a count, and offers to add them', () => {
    const html = render();
    expect(html).toContain('1 running · 2 blocked · 3 not in this run');
    expect(html.match(/data-step="outside"/g)).toHaveLength(4); // three rows and the bar
    expect(html).toContain('＋ Add 3 new sub-issues to this run</button>');
    expect(html).toContain(
      `#${C}, #${D}, #${E} · linked after the run began, so the close-out doesn&#x27;t wait on them`,
    );
  });

  it('posts the epic to the extend route', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      posts.push([url, init.method, JSON.parse(init.body as string)]);
      return Promise.resolve(new Response(JSON.stringify({ outcomes: [] }), { status: 200 }));
    });
    expect(await extendEpicRun(P, EPIC)).toBeNull();
    expect(posts).toEqual([[EXTEND_EPIC_PATH, 'POST', { projectId: P, epic: EPIC }]]);
  });

  it('once the close-out has started, says they wait for the next run, with no button', () => {
    const s = grown();
    s.issues[`${P}#${A}`]!.state = 'closed';
    s.issues[`${P}#${B}`]!.state = 'closed';
    s.runs.z = { ...s.runs.z!, status: 'running', result: { epic: EPIC } };
    useSignal.setState({ state: s });
    const html = render();
    expect(html).not.toContain('Add 3 new');
    expect(html).toContain('The close-out has started, so they wait for the next run.');
  });

  it('draws nothing extra when every open sub-issue is in the run', () => {
    const s = grown();
    s.runs.z = run(
      'z',
      EPIC,
      'blocked',
      hold([A, B], { closeOut: true, members: [A, B, C, D, E] }),
    );
    s.runs.c = run('c', C, 'running', { epic: EPIC });
    s.runs.d = run('d', D, 'running', { epic: EPIC });
    s.runs.e = run('e', E, 'running', { epic: EPIC });
    useSignal.setState({ state: s });
    const html = render();
    expect(html).not.toContain('add-epic');
    expect(html).not.toContain('not in this run');
  });
});
