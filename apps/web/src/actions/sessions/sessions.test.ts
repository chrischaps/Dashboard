import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptySnapshot, type Session, type Worktree } from '@signal/shared';
import { commandsFor, type CommandContext } from '../seams';
import { sessionCommands } from './commands';
import { BUSY_LABEL, isManaged, removePlan, useSessionConfirm, verbButtonLabel } from './model';

const session = (over: Partial<Session> & Pick<Session, 'sessionId' | 'kind'>): Session => ({
  pid: 1,
  projectId: 'chrischaps/dashboard',
  cwd: 'C:\\dev\\Dashboard',
  name: '#23 probe',
  status: 'idle',
  issueN: 23,
  rssBytes: 0,
  startedAt: '2026-10-28T12:00:00.000Z',
  seenAt: '2026-10-28T12:00:00.000Z',
  ...over,
});

const worktree = (over: Partial<Worktree> & Pick<Worktree, 'path'>): Worktree => ({
  projectId: 'chrischaps/dashboard',
  branch: null,
  issueN: null,
  dirtyCount: 0,
  unmergedCount: 0,
  onDefault: false,
  sizeBytes: null,
  mtime: null,
  ...over,
});

const BG = session({ sessionId: '84ee74f4-4d22-4f0c-803d-9cd8678a3af0', kind: 'background' });
const OTHER = session({
  sessionId: '11112222-4d22-4f0c-803d-9cd8678a3af0',
  kind: 'background',
  projectId: null,
  name: 'loose',
});
const DESK = session({ sessionId: '924f6ad7-1111-4222-8333-944455556666', kind: 'interactive' });

afterEach(() => useSessionConfirm.getState().clear());

describe('removePlan (what claude rm does to the folder, spike §4)', () => {
  it('deletes a worktree claude made, branch and all, and warns about dirty work', () => {
    const path = 'C:\\dev\\Dashboard\\.claude\\worktrees\\probe';
    const plan = removePlan(
      { cwd: 'c:/dev/Dashboard/.claude/worktrees/probe/' },
      { worktrees: { [path]: worktree({ path, branch: 'worktree-probe', dirtyCount: 2 }) } },
    );
    expect(plan.tone).toBe('deletes');
    expect(plan.lines[0]).toMatch(/Deletes the worktree probe and its branch worktree-probe/);
    expect(plan.lines[1]).toMatch(/2 uncommitted changes now, so claude will keep it/);
  });

  it('leaves a checkout, or a worktree made some other way, as it is', () => {
    const path = 'C:\\dev\\Dashboard\\.claude\\worktrees\\m4-23';
    const plan = removePlan(
      { cwd: path },
      { worktrees: { [path]: worktree({ path, branch: 'claude/m4-23-session-ctl' }) } },
    );
    expect(plan.tone).toBe('keeps');
    expect(plan.lines[0]).toMatch(/m4-23 is left as it is/);
    expect(removePlan({ cwd: 'C:\\dev\\Dashboard' }, { worktrees: {} }).tone).toBe('keeps');
  });
});

describe('sessionCommands (#25 lists them)', () => {
  const ctx = (projectId: string | null, navigate = vi.fn()): CommandContext => ({
    state: {
      ...emptySnapshot(),
      sessions: { [BG.sessionId]: BG, [OTHER.sessionId]: OTHER, [DESK.sessionId]: DESK },
    },
    projectId,
    navigate,
  });

  it('offers the four verbs for background sessions only, scoped to the project', () => {
    expect(isManaged(DESK)).toBe(false);
    const here = sessionCommands(ctx('chrischaps/dashboard')).map((c) => c.id);
    expect(here).toEqual([
      `session:attach:${BG.sessionId}`,
      `session:desktop:${BG.sessionId}`,
      `session:stop:${BG.sessionId}`,
      `session:remove:${BG.sessionId}`,
    ]);
    // On the Field, a session with no project has no row to confirm on: attach and desktop only.
    const field = sessionCommands(ctx(null)).map((c) => c.id);
    expect(field).toContain(`session:desktop:${OTHER.sessionId}`);
    expect(field).not.toContain(`session:remove:${OTHER.sessionId}`);
    expect(commandsFor(ctx(null)).some((c) => c.group === 'session')).toBe(true);
  });

  it('sends Stop and Remove to the row, to confirm there', () => {
    const navigate = vi.fn();
    const remove = sessionCommands(ctx('chrischaps/dashboard', navigate)).find((c) =>
      c.id.startsWith('session:remove:'),
    )!;
    remove.run(ctx('chrischaps/dashboard', navigate));
    expect(navigate).toHaveBeenCalledWith('/p/chrischaps/dashboard/sessions');
    expect(useSessionConfirm.getState().pending).toEqual({
      sessionId: BG.sessionId,
      verb: 'remove',
    });
  });
});

describe('verb buttons (#73)', () => {
  it('end in … only for the verbs that open a confirmation', () => {
    expect(verbButtonLabel('attach')).toBe('Attach');
    expect(verbButtonLabel('desktop')).toBe('Open in desktop');
    expect(verbButtonLabel('stop')).toBe('Stop…');
    expect(verbButtonLabel('remove')).toBe('Remove…');
  });

  it('say what is happening while busy, never a bare …', () => {
    for (const label of Object.values(BUSY_LABEL)) expect(label).toMatch(/^\w+ing…$/);
  });
});
