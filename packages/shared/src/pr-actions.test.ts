import { describe, expect, it } from 'vitest';
import {
  againstHint,
  asksForMergeCommit,
  hasConflicts,
  heldAfterMerge,
  isCommitSha,
  isMergeMethod,
  mergeBlock,
  mergeHint,
  prActionPath,
  skipComment,
  skippableChecks,
  skippedLine,
  subtreeDirs,
  type MergeFacts,
} from './pr-actions.ts';
import type { PullCheck } from './pulls.ts';

const ready: MergeFacts = {
  state: 'open',
  isDraft: false,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  outcomes: ['success', 'skipped'],
};

describe('mergeBlock: why Approve & merge is off', () => {
  it('lets a clean PR go, checks or none', () => {
    expect(mergeBlock(ready)).toBeNull();
    expect(mergeBlock({ ...ready, outcomes: [] })).toBeNull();
    // Unstable is a non-required check failing; GitHub merges it, and so does Signal.
    expect(mergeBlock({ ...ready, mergeState: 'unstable', outcomes: ['success'] })).toBeNull();
  });

  it.each([
    [{ isDraft: true }, 'A draft. Mark it ready for review first.', 'ready'],
    // Cancelled isn't a failure: nothing to send the agent.
    [{ outcomes: ['success', 'cancelled'] }, null, null],
    [
      { mergeable: 'conflicting' },
      'Conflicts with main. Ask the agent to resolve them.',
      'resolve',
    ],
    [{ mergeState: 'dirty' }, 'Conflicts with main. Ask the agent to resolve them.', 'resolve'],
    [{ mergeState: 'behind' }, 'Behind main, and the repo wants it up to date.', 'update'],
    [{ mergeState: 'blocked' }, "GitHub blocks it: a rule on main isn't met.", null],
    [{ mergeable: 'unknown' }, 'GitHub is still working out whether it merges cleanly.', null],
    [{ state: 'merged' }, 'Already merged.', null],
    [{ state: 'closed' }, 'Closed without merging.', null],
  ] as [Partial<MergeFacts>, string | null, string | null][])('%o → %s', (over, why, fix) => {
    expect(mergeBlock({ ...ready, ...over })).toEqual(
      why === null ? null : { why, fix, skippable: false },
    );
  });

  it.each([
    [['success', 'failure', 'failure'], '2 checks failing. Ask the agent to fix them.', 'ci'],
    [['error'], '1 check failing. Ask the agent to fix them.', 'ci'],
    [['success', 'pending'], '1 check still running.', null],
    [['expected', 'pending'], '2 checks still running.', null],
  ] as [string[], string, string | null][])(
    'lets Merge anyway past checks alone: %o (#235)',
    (outcomes, why, fix) => {
      expect(mergeBlock({ ...ready, outcomes })).toEqual({ why, fix, skippable: true });
      // A non-required check failing, or one still going, leaves GitHub saying unstable.
      expect(mergeBlock({ ...ready, mergeState: 'unstable', outcomes })?.skippable).toBe(true);
    },
  );

  it.each([
    [{ mergeable: 'conflicting' }, 'Conflicts with main. Ask the agent to resolve them.'],
    [{ mergeState: 'dirty' }, 'Conflicts with main. Ask the agent to resolve them.'],
    [{ mergeState: 'behind' }, 'Behind main, and the repo wants it up to date.'],
    [{ mergeable: 'unknown' }, 'GitHub is still working out whether it merges cleanly.'],
  ] as [Partial<MergeFacts>, string][])(
    "doesn't let checks hide what's beneath them: %o (#235)",
    (over, beneath) => {
      for (const outcomes of [['failure'], ['pending']])
        expect(mergeBlock({ ...ready, ...over, outcomes })).toMatchObject({
          skippable: false,
          beneath,
        });
    },
  );

  it.each([
    [{ isDraft: true }],
    [{ mergeState: 'draft' }],
    [{ state: 'merged' }],
    [{ state: 'closed' }],
  ] as [Partial<MergeFacts>][])('never skips past %o, whatever the checks say', (over) => {
    expect(mergeBlock({ ...ready, ...over, outcomes: ['failure'] })?.skippable).toBe(false);
  });

  it("leaves a required check's `blocked` for GitHub to refuse, and a green one's hard", () => {
    // GitHub says BLOCKED for a required check that's failing, as for any other rule.
    expect(mergeBlock({ ...ready, mergeState: 'blocked', outcomes: ['failure'] })?.skippable).toBe(
      true,
    );
    expect(mergeBlock({ ...ready, mergeState: 'blocked', outcomes: ['success'] })).toEqual({
      why: "GitHub blocks it: a rule on main isn't met.",
      fix: null,
      skippable: false,
    });
  });

  it('names a draft before its checks, and failures before conflicts', () => {
    expect(mergeBlock({ ...ready, isDraft: true, outcomes: ['failure'] })?.fix).toBe('ready');
    expect(mergeBlock({ ...ready, mergeable: 'conflicting', outcomes: ['failure'] })).toEqual({
      why: '1 check failing. Ask the agent to fix them.',
      fix: 'ci',
      skippable: false,
      beneath: 'Conflicts with main. Ask the agent to resolve them.',
    });
    // Failing checks name the block, but the conflicts are still there to resolve.
    const both: MergeFacts = { ...ready, mergeable: 'conflicting', outcomes: ['failure'] };
    expect(hasConflicts(both)).toBe(true);
    expect(hasConflicts(ready)).toBe(false);
  });
});

describe('Merge anyway: what it names (#235)', () => {
  const check = (name: string, outcome: PullCheck['outcome']): PullCheck => ({
    name,
    workflow: null,
    outcome,
    startedAt: null,
    completedAt: null,
    url: null,
  });

  it('lists failing checks, then running ones, each name once, and nothing else', () => {
    const checks = [
      check('e2e', 'pending'),
      check('build', 'success'),
      check('lint', 'failure'),
      check('flaky', 'cancelled'),
      check('docs', 'skipped'),
      check('lint', 'failure'),
    ];
    expect(skippableChecks(checks).map((c) => c.name)).toEqual(['lint', 'e2e']);
  });

  it('writes the record, under an approval note if there is one', () => {
    expect(skipComment(['lint', 'e2e'])).toBe('Merged with checks skipped: lint, e2e.');
    expect(skipComment(['lint'], 'Known flake.')).toBe(
      'Known flake.\n\nMerged with checks skipped: lint.',
    );
  });

  it("gives the Stream the names from a run's result, and nothing for any other run", () => {
    expect(skippedLine({ skippedChecks: ['lint', 'e2e'] })).toBe('checks skipped: lint, e2e');
    expect(skippedLine({ skippedChecks: ['a', 'b', 'c', 'd', 'e'] })).toBe(
      'checks skipped: a, b, c and 2 more',
    );
    for (const result of [null, undefined, 'text', {}, { skippedChecks: [] }])
      expect(skippedLine(result)).toBeNull();
  });
});

describe('heldAfterMerge', () => {
  const issues = { 'o/r#80': { claimedBy: 'MSI-1' }, 'o/r#81': { claimedBy: null } };
  const pr = { projectId: 'o/r', state: 'merged' as const, issueN: 80, closes: [80] };

  it('flags a merged PR whose issue is still claimed', () => {
    expect(heldAfterMerge(pr, issues)).toEqual({ n: 80, by: 'MSI-1' });
  });
  it('says nothing while open, or once the claim is released', () => {
    expect(heldAfterMerge({ ...pr, state: 'open' }, issues)).toBeNull();
    expect(heldAfterMerge({ ...pr, issueN: 81, closes: [81] }, issues)).toBeNull();
  });
});

describe('the request', () => {
  it('posts to the PR, its owner and name escaped', () => {
    expect(prActionPath('chrischaps/Dashboard', 90, 'merge')).toBe(
      '/api/pull/chrischaps/Dashboard/90/merge',
    );
  });
  it('pins only to a full commit', () => {
    expect(isCommitSha('1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91')).toBe(true);
    expect(isCommitSha('1d51c4e')).toBe(false);
    expect(isCommitSha('HEAD')).toBe(false);
  });
});

// What `git subtree pull --squash --prefix engine` wrote on FlintKart #18: the squashed engine
// commit, then the merge that brings it in. Both carry the markers the next pull looks for.
const SQUASHED = `Squashed 'engine/' changes from 3f1a2b4..9c8d7e6

9c8d7e6 Spline textures follow the track
4d5e6f7 Shadow cascades blend

git-subtree-dir: engine
git-subtree-split: 9c8d7e6a1b2c3d4e5f60718293a4b5c6d7e8f901`;
const MERGED = `Merge commit '0a1b2c3d4e5f60718293a4b5c6d7e8f9011a2b3c' into engine-sync`;

describe('mergeHint: a PR that must land as a merge commit (#204)', () => {
  it('finds the subtree a sync names, once, without its trailing slash', () => {
    expect(subtreeDirs([SQUASHED, MERGED])).toEqual(['engine']);
    expect(
      subtreeDirs(['git-subtree-dir: vendor/lib/\r\ngit-subtree-split: abc', SQUASHED]),
    ).toEqual(['vendor/lib', 'engine']);
    expect(subtreeDirs(['Fix the kart', 'Mention git-subtree-dir: in the docs'])).toEqual([]);
  });

  it('chooses a merge commit for a subtree sync, and says why', () => {
    const hint = mergeHint({ body: '', subtreeDirs: subtreeDirs([SQUASHED]) });
    expect(hint).toEqual({
      method: 'merge',
      source: 'subtree',
      dirs: ['engine'],
      why: 'Carries a git subtree sync (engine/): squashing breaks the next subtree pull.',
    });
    expect(mergeHint({ body: 'Closes #12.', subtreeDirs: [] })).toBeNull();
  });

  it('reads a description that asks for a merge commit', () => {
    for (const body of [
      'Use a merge commit, not a squash.',
      'This needs a merge commit: the subtree history has to survive.',
      "**Don't squash this one.**",
      'Please merge with a merge-commit.',
    ])
      expect(asksForMergeCommit(body), body).toBe(true);
    for (const body of [
      "Don't use a merge commit here.",
      'Squash it; no merge commit needed.',
      'Fixes the merge commit message parser.',
      '<!-- use a merge commit -->',
      'The bug came in by a merge commit on main.',
    ])
      expect(asksForMergeCommit(body), body).toBe(false);
    expect(mergeHint({ body: 'Use a merge commit, not a squash.', subtreeDirs: [] })).toMatchObject(
      {
        source: 'body',
        dirs: [],
      },
    );
  });

  it('asks once more only when the choice goes against the hint', () => {
    const hint = mergeHint({ body: '', subtreeDirs: ['engine'] });
    expect(againstHint(hint, 'merge')).toBe(false);
    expect(againstHint(hint, 'squash')).toBe(true);
    expect(againstHint(hint, 'rebase')).toBe(true);
    expect(againstHint(null, 'squash')).toBe(false);
  });

  it('knows the three methods and nothing else', () => {
    expect(['squash', 'merge', 'rebase'].every(isMergeMethod)).toBe(true);
    expect([' merge', 'MERGE', '--merge', null, 1].some(isMergeMethod)).toBe(false);
  });
});
