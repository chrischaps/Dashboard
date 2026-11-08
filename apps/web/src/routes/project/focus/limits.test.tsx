import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Snapshot } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { IssueFocus } from './IssueFocus';

// #298, as flint#260 stood on 2026-11-07: 100 sub-issues, 48 closed. GitHub links no more, and a
// read that held only some of them can't be trusted with a launch or a close-out.
const P = 'chrischaps/flint';
const EPIC = 260;

const epic = (over: Partial<Issue> = {}): Issue => ({
  projectId: P,
  n: EPIC,
  title: 'Stylized rendering',
  state: 'open',
  labels: ['epic'],
  updatedAt: '2026-11-07T17:00:00Z',
  claimedBy: null,
  claimedAt: null,
  subIssues: { total: 100, completed: 48 },
  subIssueLinks: Array.from({ length: 50 }, (_, i) => ({
    n: 288 + i,
    title: `sub-issue ${288 + i}`,
    state: i < 48 ? ('closed' as const) : ('open' as const),
    blockedBy: null,
    dependsOn: [],
  })),
  ...over,
});

const stateWith = (i: Issue): Snapshot => {
  const s = emptySnapshot();
  s.issues[`${P}#${EPIC}`] = i;
  return s;
};

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = () => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[`/project/flint/issues?issue=${EPIC}`]}>
      <IssueFocus projectId={P} issue={EPIC} onClose={() => {}} />
    </MemoryRouter>,
  );
};

beforeEach(() => useSignal.setState({ state: stateWith(epic()) }));

describe("an epic's pane at GitHub's limits (#298)", () => {
  it('says an epic of 100 is full, beside its count', () => {
    const html = render();
    expect(html).toContain(
      '48/100 sub-issues closed · full: new follow-ups can&#x27;t be linked here',
    );
    // Read whole, it says nothing of a partial read.
    expect(html).not.toContain('read in part');
  });

  it('says nothing of the cap below it', () => {
    useSignal.setState({ state: stateWith(epic({ subIssues: { total: 75, completed: 50 } })) });
    expect(render()).not.toContain('full:');
  });

  it('warns that an epic read in part is held, naming how many went unread', () => {
    useSignal.setState({ state: stateWith(epic({ subIssuesUnread: 50 })) });
    const html = render();
    expect(html).toContain('◐ read in part');
    expect(html).toContain('Signal couldn&#x27;t read 50 of #260&#x27;s sub-issues');
    expect(html).toContain('It holds 50 of them');
  });

  it('says nothing of either once the epic has closed', () => {
    useSignal.setState({ state: stateWith(epic({ state: 'closed', subIssuesUnread: 50 })) });
    const html = render();
    expect(html).not.toContain('full:');
    expect(html).not.toContain('read in part');
  });
});
