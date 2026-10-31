import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RELAUNCH_EPIC_PATH,
  emptySnapshot,
  type EpicHold,
  type Issue,
  type Run,
  type Snapshot,
} from '@signal/shared';
import { failureOf, failureText, stalls } from '../../routes/field/epicRuns';
import { NeedsYou } from '../../routes/field/NeedsYou';
import { Board } from '../../routes/project/board/Board';
import { useSignal } from '../../store/signal';
import { relaunchEpicSub } from './budget';

// Relaunch from the stall (#203), on FlintKart's night: epic #2's sub-issue #9 was refused by
// claude's background service for a moment, and #10 and the close-out paused behind it.
const P = 'chrischaps/flintkart';
const EPIC = 2;
const A = 9;
const B = 10;
const NOW = Date.parse('2026-10-31T00:00:00Z');
const REFUSED = "Couldn't reach the background service (couldn't write dispatch file)";

const issue = (n: number): Issue => ({
  projectId: P,
  n,
  title: n === EPIC ? 'Glow-up' : n === A ? 'Smarter AI racers' : 'Rival karts draft',
  state: 'open',
  labels: n === EPIC ? ['epic'] : [],
  updatedAt: '2026-10-30T20:00:00Z',
  claimedBy: null,
  claimedAt: null,
});
const run = (
  id: string,
  n: number,
  status: Run['status'],
  result: unknown,
  startedAt = '2026-10-30T23:51:00Z',
): Run => ({
  id,
  kind: 'agent',
  args: [],
  status,
  startedAt,
  endedAt: status === 'failed' || status === 'stopped' ? startedAt : null,
  sessionId: null,
  result,
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: n,
  skillId: null,
});
const hold = (blockedBy: number[], closeOut: boolean, at?: string): EpicHold => ({
  epic: EPIC,
  blockedBy,
  name: `#${blockedBy.join(',')} waits`,
  cwd: null,
  worktree: null,
  ...(closeOut ? { closeOut } : {}),
  ...(at ? { paused: [{ by: A, status: 'failed' as const, at }] } : {}),
});

/** The stall as FlintKart's run left it. */
function stalled(): Snapshot {
  const s = emptySnapshot();
  s.projects = {
    [P]: {
      id: P,
      name: 'FlintKart',
      path: `/dev/${P}`,
      remote: null,
      aliases: [],
      hidden: false,
      links: [],
    },
  };
  for (const n of [EPIC, A, B]) s.issues[`${P}#${n}`] = issue(n);
  s.issues[`${P}#${EPIC}`]!.subIssueLinks = [
    { n: A, title: issue(A).title, state: 'open', blockedBy: [], dependsOn: [] },
    { n: B, title: issue(B).title, state: 'open', blockedBy: [], dependsOn: [A] },
  ] as unknown as Issue['subIssueLinks'];
  s.runs = {
    a: run('a', A, 'failed', { error: REFUSED, epic: EPIC }),
    b: run('b', B, 'blocked', hold([A], false, '2026-10-30T23:51:01Z')),
    z: run('z', EPIC, 'blocked', hold([A, B], true, '2026-10-30T23:51:01Z')),
  };
  return s;
}

/** What signald writes on a relaunch: the pause lifted, and a new run of #9 in the epic. */
function relaunched(s: Snapshot, status: Run['status'] = 'running', result: unknown = null) {
  const runs = { ...s.runs };
  runs.b = run('b', B, 'blocked', hold([A], false));
  runs.z = run('z', EPIC, 'blocked', hold([A, B], true));
  runs.a2 = run('a2', A, status, result ?? { epic: EPIC }, '2026-10-31T00:10:00Z');
  return { ...s, runs };
}

/** …and when claude refuses that one too: failed in its own words, and the pause back. */
function refusedAgain(s: Snapshot): Snapshot {
  const next = relaunched(s, 'failed', { error: 'Workspace not trusted', epic: EPIC });
  next.runs.b = run('b', B, 'blocked', hold([A], false, '2026-10-31T00:10:01Z'));
  next.runs.z = run('z', EPIC, 'blocked', hold([A, B], true, '2026-10-31T00:10:01Z'));
  return next;
}

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = (node: React.ReactElement) => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
};
const set = (state: Snapshot) => useSignal.setState({ state });
const SENTENCE = `The launch of #9 failed: ${REFUSED}.`;
const relaunchButton =
  /<button[^>]*aria-label="Relaunch #9 in epic #2[^"]*"[^>]*>↻ Relaunch #9<\/button>/;

beforeEach(() => set(stalled()));
afterEach(() => vi.unstubAllGlobals());

describe('what a stall says (#203)', () => {
  it("reads the failure in a sentence, claude's words kept", () => {
    const f = failureOf(stalled(), P, EPIC, A)!;
    expect(f).toEqual({ n: A, status: 'failed', error: REFUSED, started: false });
    expect(failureText(f)).toBe(SENTENCE);
  });

  it('says a started session apart from a refused launch, and a stop apart from a failure', () => {
    const base = { n: A, error: null, started: true } as const;
    expect(failureText({ ...base, status: 'failed', error: 'exit 1\n  out of memory' })).toBe(
      "#9's session failed: exit 1 out of memory.",
    );
    expect(failureText({ ...base, status: 'failed' })).toBe(
      "#9's session failed, and said nothing about why.",
    );
    expect(failureText({ ...base, status: 'stopped' })).toBe(
      "#9's session was stopped before its work merged.",
    );
    expect(failureText({ ...base, status: 'stopped', started: false })).toBe(
      '#9 was taken off the run before it started.',
    );
  });

  it('reads the newest run: nothing once the relaunch is live, its words once it fails', () => {
    expect(failureOf(relaunched(stalled()), P, EPIC, A)).toBeNull();
    expect(failureOf(refusedAgain(stalled()), P, EPIC, A)).toMatchObject({
      error: 'Workspace not trusted',
    });
  });
});

describe('Relaunch from the stall (#203)', () => {
  it('posts the epic and the sub-issue to the relaunch route, once', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      posts.push([url, init.method, JSON.parse(init.body as string)]);
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    expect(await relaunchEpicSub(P, EPIC, A)).toBeNull();
    expect(posts).toEqual([[RELAUNCH_EPIC_PATH, 'POST', { projectId: P, epic: EPIC, n: A }]]);
  });

  it("says signald's refusal", async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: '#9 already has a run, queued' }), { status: 409 }),
      ),
    );
    expect(await relaunchEpicSub(P, EPIC, A)).toBe('#9 already has a run, queued');
  });

  it('Needs you: the row reads the failure and has Relaunch and Cancel, outside its link', () => {
    const html = render(<NeedsYou />);
    expect(html).toContain('1 epic run stalled');
    expect(html).toContain(`<p class="stall-why" data-status="failed">${escape(SENTENCE)}</p>`);
    expect(html).toMatch(relaunchButton);
    expect(html).toContain('Cancel epic run</button>');
    // Nothing on the row hides the choices in a tooltip any more.
    expect(html).not.toContain('relaunch #9, merge a fix by hand, or cancel');
    // The buttons sit beside the row's own button, never inside it.
    const row = /<button type="button" class="needs-row"[\s\S]*?<\/button>/.exec(html)![0];
    expect(row).not.toContain('Relaunch');
  });

  it("the Board's Decide card says and offers the same", () => {
    const html = render(<Board projectId={P} />);
    expect(html).toMatch(/<span class="board-card-actions"><div class="stall-act">/);
    expect(html).toContain(escape(SENTENCE));
    expect(html).toMatch(relaunchButton);
  });

  it('the row goes as soon as the relaunch is live, and comes back with the new words', () => {
    expect(stalls(stalled(), NOW)).toHaveLength(1);

    set(relaunched(stalled()));
    expect(stalls(relaunched(stalled()), NOW)).toEqual([]);
    expect(render(<NeedsYou />)).not.toContain('epic run stalled');
    expect(render(<Board projectId={P} />)).not.toContain('stall-act');

    set(refusedAgain(stalled()));
    const html = render(<NeedsYou />);
    expect(html).toContain('1 epic run stalled');
    expect(html).toContain('The launch of #9 failed: Workspace not trusted.');
    expect(html).not.toContain('dispatch file');
  });

  it('two failures behind one close-out (#202): each said, each with its own Relaunch', () => {
    // FlintKart's night in full: #12 was refused the same second as #9.
    const C = 12;
    const s = stalled();
    s.issues[`${P}#${C}`] = { ...issue(C), title: 'HUD that draws' };
    s.issues[`${P}#${EPIC}`]!.subIssueLinks!.push({
      n: C,
      title: 'HUD that draws',
      state: 'open',
      blockedBy: [],
      dependsOn: [],
    } as unknown as NonNullable<Issue['subIssueLinks']>[number]);
    s.runs.c = run('c', C, 'failed', { error: REFUSED, epic: EPIC });
    s.runs.z = run('z', EPIC, 'blocked', {
      ...hold([A, B, C], true),
      paused: [
        { by: A, status: 'failed', at: '2026-10-30T23:51:01Z' },
        { by: C, status: 'failed', at: '2026-10-30T23:51:02Z' },
      ],
    });
    set(s);
    const html = render(<NeedsYou />);
    expect(html).toContain(escape(SENTENCE));
    expect(html).toContain(escape(`The launch of #12 failed: ${REFUSED}.`));
    expect(html).toMatch(relaunchButton);
    expect(html).toContain('↻ Relaunch #12</button>');
    // One Cancel for the one epic run, however many failures it has.
    expect(html.match(/Cancel epic run<\/button>/g)).toHaveLength(1);
  });

  it('beside a merge off the default branch (#199): Relaunch for the failure, Close for the merge', () => {
    // #12's PR merged into feature/glow-up, not master, so GitHub left #12 open; #9 was refused.
    const C = 12;
    const s = stalled();
    s.issues[`${P}#${C}`] = { ...issue(C), title: 'HUD that draws' };
    s.issues[`${P}#${EPIC}`]!.subIssueLinks!.push({
      n: C,
      title: 'HUD that draws',
      state: 'open',
      blockedBy: [],
      dependsOn: [],
    } as unknown as NonNullable<Issue['subIssueLinks']>[number]);
    s.runs.c = run('c', C, 'done', { epic: EPIC });
    s.runs.z = run('z', EPIC, 'blocked', {
      ...hold([A, B, C], true),
      paused: [
        { by: A, status: 'failed', at: '2026-10-30T23:51:01Z' },
        {
          by: C,
          status: 'merged',
          at: '2026-10-30T23:52:00Z',
          pr: 15,
          base: 'feature/glow-up',
          defaultRef: 'master',
        },
      ],
    });
    set(s);
    for (const html of [render(<NeedsYou />), render(<Board projectId={P} />)]) {
      expect(html).toContain(escape(SENTENCE));
      expect(html).toMatch(relaunchButton);
      expect(html).not.toContain('Relaunch #12');
      expect(html).not.toContain('The launch of #12');
      expect(html).toContain('Close #12</button>');
    }
  });
});

/** As React escapes text: the apostrophe in "Couldn't". */
function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;');
}
