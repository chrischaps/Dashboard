import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptySnapshot, type EpicHold, type Issue, type Run, type Snapshot } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { EpicRun } from './IssueFocus';

// #288, as flint#260 stood on 2026-11-06: #265 merged and its runs went on, while #313 and #317,
// filed mid-run, named each other. The close-out is held by them, and the pane says so.
const P = 'chrischaps/flint';
const EPIC = 260;
const [DONE, NEXT, E, F] = [265, 266, 313, 317];

const issue = (n: number, state: Issue['state'] = 'open'): Issue => ({
  projectId: P,
  n,
  title: n === EPIC ? 'Stylized rendering' : `sub-issue ${n}`,
  state,
  labels: n === EPIC ? ['epic'] : [],
  updatedAt: '2026-11-06T10:00:00Z',
  claimedBy: null,
  claimedAt: null,
});
const run = (id: string, n: number, status: Run['status'], result: unknown): Run => ({
  id,
  kind: 'agent',
  args: ['/close-epic 260'],
  status,
  startedAt: '2026-11-06T09:00:00Z',
  endedAt: null,
  sessionId: null,
  result,
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: n,
  skillId: null,
});
const closeOut: EpicHold = {
  epic: EPIC,
  blockedBy: [NEXT, E, F],
  closeOut: true,
  stalled: [E, F],
  name: '#260 close out',
  cwd: null,
  worktree: null,
};

function flint260(): Snapshot {
  const s = emptySnapshot();
  for (const n of [EPIC, NEXT, E, F]) s.issues[`${P}#${n}`] = issue(n);
  s.issues[`${P}#${DONE}`] = issue(DONE, 'closed');
  s.issues[`${P}#${EPIC}`]!.subIssueLinks = [
    { n: DONE, title: `sub-issue ${DONE}`, state: 'closed', blockedBy: null, dependsOn: [] },
    { n: NEXT, title: `sub-issue ${NEXT}`, state: 'open', blockedBy: null, dependsOn: [DONE] },
    { n: E, title: `sub-issue ${E}`, state: 'open', blockedBy: null, dependsOn: [F] },
    { n: F, title: `sub-issue ${F}`, state: 'open', blockedBy: null, dependsOn: [E] },
  ];
  s.runs = {
    done: { ...run('done', DONE, 'done', { epic: EPIC }), endedAt: '2026-11-06T10:00:00Z' },
    next: run('next', NEXT, 'running', { epic: EPIC }),
    z: run('z', EPIC, 'blocked', closeOut),
  };
  return s;
}

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = () => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[`/project/flint/issues?issue=${EPIC}`]}>
      <EpicRun projectId={P} epic={EPIC} />
    </MemoryRouter>,
  );
};

beforeEach(() => useSignal.setState({ state: flint260() }));

describe("a cycle in the epic's pane (#288)", () => {
  it('names the issues that depend on each other, each a link to its Issue focus', () => {
    const html = render();
    expect(html).toContain('<strong>stalled:</strong>');
    expect(html).toMatch(/href="[^"]*\?issue=313"[^>]*>#313<\/a> ↔ <a[^>]*href="[^"]*\?issue=317"/);
    expect(html).toContain('depend on each other');
    expect(html).toContain('Neither can start until one stops waiting on the other');
    // The close-out's row says where it stands against the cycle, not the cycle again.
    expect(html).toContain('stalled · held by the cycle');
    // What went on past the cycle is said as it is.
    expect(html).toContain('1 done · 1 running · 1 stalled');
  });

  it('says nothing of a cycle once it is broken', () => {
    const s = flint260();
    s.runs.z = run('z', EPIC, 'blocked', { ...closeOut, stalled: undefined });
    useSignal.setState({ state: s });
    const html = render();
    expect(html).not.toContain('stalled');
    expect(html).toContain('waiting on #266, #313, #317');
  });
});
