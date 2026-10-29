import { describe, expect, it } from 'vitest';
import {
  hasConflicts,
  heldAfterMerge,
  isCommitSha,
  mergeBlock,
  prActionPath,
  type MergeFacts,
} from './pr-actions.ts';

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
    [
      { outcomes: ['success', 'failure', 'failure'] },
      '2 checks failing. Ask the agent to fix them.',
      'ci',
    ],
    [{ outcomes: ['error'] }, '1 check failing. Ask the agent to fix them.', 'ci'],
    // Cancelled isn't a failure: nothing to send the agent.
    [{ outcomes: ['success', 'cancelled'] }, null, null],
    [{ outcomes: ['success', 'pending'] }, '1 check still running.', null],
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
    expect(mergeBlock({ ...ready, ...over })).toEqual(why === null ? null : { why, fix });
  });

  it('names a draft before its checks, and failures before conflicts', () => {
    expect(mergeBlock({ ...ready, isDraft: true, outcomes: ['failure'] })?.fix).toBe('ready');
    expect(mergeBlock({ ...ready, mergeable: 'conflicting', outcomes: ['failure'] })).toEqual({
      why: '1 check failing. Ask the agent to fix them.',
      fix: 'ci',
    });
    // Failing checks name the block, but the conflicts are still there to resolve.
    const both: MergeFacts = { ...ready, mergeable: 'conflicting', outcomes: ['failure'] };
    expect(hasConflicts(both)).toBe(true);
    expect(hasConflicts(ready)).toBe(false);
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
