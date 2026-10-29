import { describe, expect, it } from 'vitest';
import type { Run } from './actions.ts';
import type { PullRequest, Session, Worktree } from './model.ts';
import {
  checkDrafts,
  ciSummary,
  conflictsSummary,
  failedLogCommand,
  handoffBrief,
  handoffRoute,
  isChangesRequest,
  isCiRequest,
  isConflictsRequest,
  reviewBody,
  reviewPayload,
  reviewSessionName,
  reviewStanding,
  spotLabel,
  type ReviewDraft,
} from './review.ts';

const ID = 'chrischaps/Dashboard';
const SHA = '1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91';
const UUID = '84ee74f4-4d22-4f0c-803d-9cd8678a3af0';

const pr: PullRequest = {
  projectId: ID,
  n: 95,
  title: 'docs: a throwaway line',
  url: `https://github.com/${ID}/pull/95`,
  state: 'open',
  isDraft: false,
  headRef: 'claude/issue-81-a77370',
  headSha: SHA,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  checks: null,
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  comments: 0,
  closes: [81],
  issueN: 81,
  presentation: null,
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T11:00:00Z',
  mergedAt: null,
};

const draft = (over: Partial<ReviewDraft> = {}): ReviewDraft => ({
  id: 'a',
  path: 'docs/x.md',
  side: 'new',
  line: 4,
  start: null,
  body: 'Say why, not what.',
  at: '2026-10-29T12:00:00Z',
  ...over,
});

const session = (over: Partial<Session> = {}): Session => ({
  sessionId: UUID,
  pid: 1,
  projectId: ID,
  cwd: 'C:/dev/Dashboard/.claude/worktrees/issue-81-a77370',
  kind: 'background',
  name: '#81 Request changes',
  status: 'idle',
  issueN: 81,
  rssBytes: 0,
  startedAt: '2026-10-29T10:00:00Z',
  seenAt: '2026-10-29T10:00:00Z',
  ...over,
});

const tree = (over: Partial<Worktree> = {}): Worktree => ({
  path: 'C:/dev/Dashboard/.claude/worktrees/issue-81-a77370',
  projectId: ID,
  branch: pr.headRef,
  issueN: 81,
  dirtyCount: 0,
  unmergedCount: 1,
  onDefault: false,
  sizeBytes: null,
  mtime: null,
  ...over,
});

const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  kind: 'agent',
  args: [],
  status: 'running',
  startedAt: '2026-10-29T10:00:00Z',
  endedAt: null,
  sessionId: UUID,
  result: null,
  target: 'worktree',
  url: null,
  projectId: ID,
  issueN: 81,
  skillId: null,
  ...over,
});

const state = (sessions: Session[] = [], worktrees: Worktree[] = [], runs: Run[] = []) => ({
  sessions: Object.fromEntries(sessions.map((s) => [s.sessionId, s])),
  worktrees: Object.fromEntries(worktrees.map((w) => [w.path, w])),
  runs: Object.fromEntries(runs.map((r) => [r.id, r])),
});

describe('the review GitHub gets', () => {
  it('is one COMMENT review pinned to the commit on screen, saying it asks for changes', () => {
    const body = reviewPayload(SHA, '  Two things before this merges. ', [
      draft(),
      draft({ id: 'b', path: 'src/a.ts', side: 'old', line: 12, body: ' gone? \n' }),
    ]);
    expect(body).toEqual({
      commit_id: SHA,
      event: 'COMMENT',
      body: 'Changes requested: Two things before this merges.',
      comments: [
        { path: 'docs/x.md', body: 'Say why, not what.', line: 4, side: 'RIGHT' },
        { path: 'src/a.ts', body: 'gone?', line: 12, side: 'LEFT' },
      ],
    });
    expect(isChangesRequest(body.body)).toBe(true);
    expect(isChangesRequest('Approved in Signal.')).toBe(false);
  });

  it('sends a range as start_line..line, and a one-line "range" as one line', () => {
    const [range, one] = reviewPayload(SHA, '', [
      draft({ line: 9, start: { side: 'new', line: 6 } }),
      draft({ line: 9, start: { side: 'new', line: 9 } }),
    ]).comments;
    expect(range).toMatchObject({ line: 9, side: 'RIGHT', start_line: 6, start_side: 'RIGHT' });
    expect(one).not.toHaveProperty('start_line');
    expect(spotLabel(draft({ line: 9, start: { side: 'new', line: 6 } }))).toBe('docs/x.md:6–9');
  });

  it('says where to look when there is no summary', () => {
    expect(reviewBody('', 1)).toBe('Changes requested: see the line comment.');
    expect(reviewBody(' ', 2)).toBe('Changes requested: see the 2 line comments.');
  });

  it('refuses drafts that would make a broken review, saying which', () => {
    expect(checkDrafts([])).toMatchObject({ ok: false });
    expect(checkDrafts('x')).toMatchObject({ ok: false });
    expect(checkDrafts([draft(), draft({ body: '  ' })])).toEqual({
      ok: false,
      error: 'line comment 2: it says nothing',
    });
    expect(checkDrafts([draft({ line: 0 })])).toMatchObject({ ok: false });
    expect(checkDrafts([draft({ side: 'both' as never })])).toMatchObject({ ok: false });
    expect(checkDrafts([draft({ start: { side: 'new', line: -1 } })])).toMatchObject({
      ok: false,
    });
    expect(checkDrafts([draft()])).toMatchObject({ ok: true, drafts: [draft()] });
    // A summary alone is a general request for changes.
    expect(checkDrafts([], 'Split this PR in two.')).toEqual({ ok: true, drafts: [] });
    expect(checkDrafts(undefined, ' ')).toMatchObject({ ok: false });
    expect(reviewPayload(SHA, 'Split this PR in two.', [])).toMatchObject({
      body: 'Changes requested: Split this PR in two.',
      comments: [],
    });
  });
});

describe('reviewStanding', () => {
  const review = { sha: SHA, at: '2026-10-29T12:00:00Z', url: 'u' };
  it('is the agent working while the review is on the head, then since once it moves', () => {
    expect(reviewStanding(pr)).toBe(null);
    expect(reviewStanding({ ...pr, review })).toBe('working');
    expect(reviewStanding({ ...pr, review, headSha: 'f'.repeat(40) })).toBe('since');
  });
});

describe('handoffRoute: who gets the review', () => {
  it("leaves a session the Claude app owns alone: the brief is Chris's to paste", () => {
    const route = handoffRoute(pr, state([session({ kind: 'interactive', status: 'idle' })]));
    expect(route).toMatchObject({ how: 'copy', sessionId: UUID, kind: 'interactive' });
  });

  it('stops and resumes a background session that is between turns', () => {
    for (const status of ['idle', 'waiting', 'done'] as const)
      expect(handoffRoute(pr, state([session({ status })]))).toMatchObject({
        how: 'resume',
        sessionId: UUID,
        stopFirst: true,
        cwd: session().cwd,
      });
  });

  it("doesn't interrupt one that's mid-turn, unless asked to", () => {
    const busy = state([session({ status: 'working' })]);
    expect(handoffRoute(pr, busy)).toMatchObject({ how: 'copy', status: 'working' });
    expect(handoffRoute(pr, busy, { interrupt: true })).toMatchObject({
      how: 'resume',
      stopFirst: true,
    });
  });

  it('resumes the session Signal launched for the issue once it has ended', () => {
    const route = handoffRoute(
      pr,
      state(
        [],
        [],
        [run({ result: { worktree: 'C:/dev/Dashboard/.claude/worktrees/signal-81' } })],
      ),
    );
    expect(route).toMatchObject({
      how: 'resume',
      sessionId: UUID,
      stopFirst: false,
      cwd: 'C:/dev/Dashboard/.claude/worktrees/signal-81',
    });
  });

  it('resumes the fixer an earlier review launched in the worktree of a PR with no issue', () => {
    const route = handoffRoute(
      { ...pr, issueN: null },
      state(
        [],
        [tree()],
        // Windows spells the same folder with backslashes.
        [run({ issueN: null, result: { worktree: tree().path.replaceAll('/', '\\') } })],
      ),
    );
    expect(route).toMatchObject({ how: 'resume', sessionId: UUID, stopFirst: false });
  });

  it('follows up a cloud session in the cloud', () => {
    const route = handoffRoute(
      pr,
      state(
        [],
        [],
        [run({ sessionId: 'session_01abc', url: 'https://claude.ai/code/session_01abc' })],
      ),
    );
    expect(route).toEqual(
      expect.objectContaining({
        how: 'cloud',
        sessionId: 'session_01abc',
        url: expect.any(String),
      }),
    );
  });

  it("launches a new session in the PR's worktree, or a new one when none has its branch", () => {
    expect(handoffRoute(pr, state([], [tree()]))).toMatchObject({
      how: 'launch',
      cwd: tree().path,
      name: '#81 review fixes · PR 95 · docs: a throwaway line',
    });
    expect(handoffRoute(pr, state([], [tree({ branch: 'main' })]))).toMatchObject({
      how: 'launch',
      cwd: null,
    });
  });

  it('names a fixer for a PR with no issue without a #, which would read as one', () => {
    expect(reviewSessionName({ ...pr, issueN: null })).toBe(
      'review fixes · PR 95 · docs: a throwaway line',
    );
  });
});

describe('handoffBrief', () => {
  const review = {
    url: `${pr.url}#pullrequestreview-1`,
    body: 'Changes requested: two things.',
    commitId: SHA,
    comments: [
      { path: 'docs/x.md', line: 4, body: 'Say why.\nAnd when.', url: `${pr.url}#discussion_r1` },
      { path: 'docs/y.md', line: null, body: 'Typo.', url: `${pr.url}#discussion_r2` },
    ],
  };

  it('quotes the review, links every comment, and says to push to the same branch', () => {
    const brief = handoffBrief(pr, review, 'resume');
    expect(brief).toContain('Changes requested: two things.');
    expect(brief).toContain(`1. docs/x.md:4 (${pr.url}#discussion_r1)`);
    expect(brief).toContain('   And when.');
    expect(brief).toContain(`2. docs/y.md (${pr.url}#discussion_r2)`);
    expect(brief).toContain(`push to the same branch, ${pr.headRef}`);
    expect(brief).toContain("Don't open a new pull request.");
  });

  it('tells a new session where the branch is', () => {
    expect(handoffBrief(pr, review, 'launch')).toContain(`git fetch origin ${pr.headRef}`);
    expect(handoffBrief(pr, review, 'resume')).not.toContain('git fetch');
  });
});

describe('Request resolution', () => {
  const body = reviewBody(conflictsSummary('main'), 0);
  const review = { url: `${pr.url}#pullrequestreview-2`, body, commitId: SHA, comments: [] };

  it('is a request for changes, so the PR reads "agent working" until a push', () => {
    expect(body).toBe('Changes requested: Resolve the merge conflicts with main.');
    expect(isChangesRequest(body)).toBe(true);
    expect(isConflictsRequest(body)).toBe(true);
    expect(isConflictsRequest('Changes requested: two things.')).toBe(false);
  });

  it("carries Chris's note after the request", () => {
    expect(conflictsSummary('main', "  Keep main's schema.  ")).toBe(
      "Resolve the merge conflicts with main. Keep main's schema.",
    );
  });

  it('tells the agent to merge the base in, not rebase, and push to the same branch', () => {
    const brief = handoffBrief(pr, review, 'resume');
    expect(brief).toContain('git merge origin/main');
    expect(brief).toContain("Merge, don't rebase");
    expect(brief).toContain(`Push to the same branch, ${pr.headRef}`);
    expect(brief).not.toContain('Make the changes it asks for.');
    expect(handoffBrief(pr, review, 'launch')).toContain(`git fetch origin ${pr.headRef}`);
  });
});

describe('Request CI fix', () => {
  const failing = [
    {
      name: 'test',
      workflow: 'CI',
      url: `https://github.com/${ID}/actions/runs/1234/job/5678`,
    },
    { name: 'deploy/preview', workflow: null, url: null },
  ];
  const body = reviewBody(ciSummary(failing), 0);
  const review = { url: `${pr.url}#pullrequestreview-3`, body, commitId: SHA, comments: [] };

  it('is a request for changes that names the checks, and only its own detector takes it', () => {
    expect(body).toBe('Changes requested: Fix the failing checks: test, deploy/preview.');
    expect(isChangesRequest(body)).toBe(true);
    expect(isCiRequest(body)).toBe(true);
    expect(isConflictsRequest(body)).toBe(false);
    expect(isCiRequest(reviewBody(conflictsSummary('main'), 0))).toBe(false);
    expect(isCiRequest('Changes requested: two things.')).toBe(false);
  });

  it("says one check in the singular, names each once, caps the list, and carries Chris's note", () => {
    expect(ciSummary([{ name: 'lint' }], '  The snapshot is stale.  ')).toBe(
      'Fix the failing check: lint. The snapshot is stale.',
    );
    expect(ciSummary([{ name: 'a' }, { name: 'a' }])).toBe('Fix the failing check: a.');
    const many = 'abcdefgh'.split('').map((name) => ({ name }));
    expect(ciSummary(many)).toBe('Fix the failing checks: a, b, c, d, e, f and 2 more.');
    expect(isCiRequest(reviewBody(ciSummary([]), 0))).toBe(true);
  });

  it('finds the job log command in an Actions URL, and none for a status', () => {
    expect(failedLogCommand(ID, failing[0]!.url)).toBe(
      `gh run view 1234 --job 5678 --log-failed -R ${ID}`,
    );
    expect(failedLogCommand(ID, 'https://ci.example.com/build/9')).toBeNull();
    expect(failedLogCommand(ID, null)).toBeNull();
  });

  it('lists each failing check with its log, and says to fix it on the same branch', () => {
    const brief = handoffBrief(pr, review, 'resume', failing);
    expect(brief).toContain('Changes requested: Fix the failing checks: test, deploy/preview.');
    expect(brief).toContain(`1. CI / test: ${failing[0]!.url}`);
    expect(brief).toContain(`   \`gh run view 1234 --job 5678 --log-failed -R ${ID}\``);
    expect(brief).toContain('2. deploy/preview: GitHub gives no log link for it');
    expect(brief).toContain('reproduce the failure locally');
    expect(brief).toContain('leave alone any that were still pending');
    expect(brief).toContain('stop and say so instead of editing code');
    expect(brief).toContain(`Push to the same branch, ${pr.headRef}`);
    expect(brief).toContain("Don't open a new pull request, and don't force-push.");
    expect(brief).toContain("don't steal the claim");
    expect(brief).not.toContain('Make the changes it asks for.');
    expect(brief).not.toContain("Merge, don't rebase");
    expect(handoffBrief(pr, review, 'launch', failing)).toContain(`fetch origin ${pr.headRef}`);
  });

  it("points at gh pr checks when Signal couldn't read the checks", () => {
    expect(handoffBrief(pr, review, 'resume')).toContain(`\`gh pr checks 95 -R ${ID}\` lists them`);
  });

  it('leaves Request changes and Request resolution briefs as they were', () => {
    const plain = { ...review, body: 'Changes requested: two things.' };
    const conflicts = { ...review, body: reviewBody(conflictsSummary('main'), 0) };
    // The failing checks only ever change a CI request's brief.
    expect(handoffBrief(pr, plain, 'resume', failing)).toBe(handoffBrief(pr, plain, 'resume'));
    expect(handoffBrief(pr, plain, 'resume')).not.toContain('failing');
    expect(handoffBrief(pr, conflicts, 'resume', failing)).toBe(
      handoffBrief(pr, conflicts, 'resume'),
    );
    expect(handoffBrief(pr, conflicts, 'resume')).toContain('merge origin/main');
  });
});
