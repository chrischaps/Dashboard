import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot, type Session } from '@signal/shared';
import { useSessionConfirm } from '../../../actions/sessions/model';
import { useSignal } from '../../../store/signal';
import { escClosesConfirm, finishedLine, issueSessions, IssueSessions } from './IssueSessions';

// Issue focus's session section (#217): the issue's live session, with the Sessions tab's verbs.
const P = 'chrischaps/dashboard';
const ISSUE = 217;

const session = (over: Partial<Session> & Pick<Session, 'sessionId'>): Session => ({
  pid: 1,
  projectId: P,
  cwd: 'C:\\dev\\Dashboard\\.claude\\worktrees\\signal-217-dff0',
  kind: 'background',
  name: '#217 session controls in focus',
  status: 'working',
  issueN: ISSUE,
  rssBytes: 0,
  startedAt: '2026-10-31T10:00:00.000Z',
  seenAt: '2026-10-31T10:00:00.000Z',
  ...over,
});

const LIVE = session({ sessionId: '217aaaaa-0000-4000-8000-000000000001' });
const DESK = session({
  sessionId: '217bbbbb-0000-4000-8000-000000000002',
  kind: 'interactive',
  status: 'waiting',
  name: 'a desktop chat on #217',
});
const DONE = session({ sessionId: '217ccccc-0000-4000-8000-000000000003', status: 'done' });
const ELSEWHERE = session({ sessionId: 'dddddddd-0000-4000-8000-000000000004', issueN: 216 });
const OTHER_REPO = session({
  sessionId: 'eeeeeeee-0000-4000-8000-000000000005',
  projectId: 'chrischaps/flint',
});

const withSessions = (...list: Session[]) => {
  const s = emptySnapshot();
  s.sessions = Object.fromEntries(list.map((x) => [x.sessionId, x]));
  useSignal.setState({ state: s });
};

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = () => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  Object.assign(useSessionConfirm.getInitialState(), useSessionConfirm.getState());
  return renderToStaticMarkup(
    <MemoryRouter>
      <IssueSessions projectId={P} issue={ISSUE} />
    </MemoryRouter>,
  );
};

beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-10-31T12:00:00.000Z') }));
afterEach(() => {
  useSessionConfirm.getState().clear();
  vi.useRealTimers();
});

describe('issueSessions (#217): which sessions are on this issue', () => {
  it('takes this project and issue only, live apart from finished', () => {
    const all = Object.fromEntries(
      [LIVE, DESK, DONE, ELSEWHERE, OTHER_REPO].map((s) => [s.sessionId, s]),
    );
    const { live, finished } = issueSessions(all, P, ISSUE);
    // Waiting on you comes first, then working.
    expect(live.map((s) => s.sessionId)).toEqual([DESK.sessionId, LIVE.sessionId]);
    expect(finished.map((s) => s.sessionId)).toEqual([DONE.sessionId]);
  });

  it('counts working, waiting and idle as live, as pausable() does', () => {
    const all = Object.fromEntries(
      (['working', 'waiting', 'idle', 'done', 'failed'] as const).map((status, i) => [
        `s${i}`,
        session({ sessionId: `s${i}`, status }),
      ]),
    );
    const { live, finished } = issueSessions(all, P, ISSUE);
    expect(live.map((s) => s.status).sort()).toEqual(['idle', 'waiting', 'working']);
    expect(finished.map((s) => s.status).sort()).toEqual(['done', 'failed']);
  });

  it('says what finished in one line', () => {
    expect(finishedLine([DONE])).toBe('1 finished session');
    expect(finishedLine([{ ...DONE, status: 'failed' }])).toBe('1 failed session');
    expect(finishedLine([DONE, DONE, { ...DONE, status: 'failed' }])).toBe(
      '3 finished sessions, 1 failed',
    );
  });
});

describe('IssueSessions (#217): the section in Issue focus', () => {
  it('shows a live background session with Attach, Open in desktop, Pause, Stop and Remove', () => {
    withSessions(LIVE, ELSEWHERE);
    const html = render();
    expect(html).toContain('class="ifocus-sessions"');
    expect(html).toContain('session at work');
    expect(html).toContain(LIVE.name);
    expect(html).toContain('working');
    expect(html).toContain('2h');
    for (const verb of ['attach', 'desktop', 'pause', 'stop', 'remove'])
      expect(html).toContain(`data-verb="${verb}"`);
    // Stop and Remove ask first, the same verbs as the Sessions tab.
    expect(html).toMatch(/data-verb="stop"[^>]*>Stop…</);
    expect(html).toMatch(/data-verb="remove"[^>]*>Remove…</);
  });

  it('draws nothing for an issue with no session', () => {
    withSessions(ELSEWHERE, OTHER_REPO);
    expect(render()).toBe('');
  });

  it('gives a finished session no controls, only a quiet line to the Sessions tab', () => {
    withSessions(DONE);
    const html = render();
    expect(html).not.toContain('data-verb=');
    expect(html).not.toContain('data-live');
    expect(html).toContain('1 finished session');
    expect(html).toContain('href="/p/chrischaps/dashboard/sessions"');
  });

  it('gives an interactive session the same note as the Sessions tab', () => {
    withSessions(DESK);
    const html = render();
    expect(html).toContain('close in the Claude app');
    expect(html).not.toContain('data-verb="stop"');
  });

  it('opens a Stop confirmation in the section', () => {
    withSessions(LIVE);
    useSessionConfirm.getState().ask(LIVE.sessionId, 'stop');
    const html = render();
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('cancel<span class="key-hint"> · esc</span>');
  });

  it('is gone once the collector stops listing the session', () => {
    withSessions(LIVE);
    expect(render()).toContain('ifocus-sessions');
    withSessions();
    expect(render()).toBe('');
  });
});

describe('escClosesConfirm (#217): Esc closes the confirmation, then the focus', () => {
  const esc = (key = 'Escape') => {
    const e = {
      key,
      defaultPrevented: false,
      preventDefault: () => void (e.defaultPrevented = true),
    };
    return e;
  };
  const mine = new Set([LIVE.sessionId]);

  it("takes Esc while one of this issue's sessions is asking, and leaves it prevented", () => {
    useSessionConfirm.getState().ask(LIVE.sessionId, 'stop');
    const e = esc();
    expect(escClosesConfirm(e, mine)).toBe(true);
    // The project shell skips a prevented Esc, so the focus stays open.
    expect(e.defaultPrevented).toBe(true);
    expect(useSessionConfirm.getState().pending).toBeNull();
    // The next Esc is the focus's own.
    const again = esc();
    expect(escClosesConfirm(again, mine)).toBe(false);
    expect(again.defaultPrevented).toBe(false);
  });

  it("leaves Esc alone with nothing asking, or another session's confirmation", () => {
    expect(escClosesConfirm(esc(), mine)).toBe(false);
    useSessionConfirm.getState().ask(ELSEWHERE.sessionId, 'remove');
    expect(escClosesConfirm(esc(), mine)).toBe(false);
    expect(useSessionConfirm.getState().pending?.sessionId).toBe(ELSEWHERE.sessionId);
  });

  it('ignores other keys, and an Esc something nearer already took', () => {
    useSessionConfirm.getState().ask(LIVE.sessionId, 'stop');
    expect(escClosesConfirm(esc('Enter'), mine)).toBe(false);
    const taken = esc();
    taken.defaultPrevented = true;
    expect(escClosesConfirm(taken, mine)).toBe(false);
    expect(useSessionConfirm.getState().pending).not.toBeNull();
  });
});
