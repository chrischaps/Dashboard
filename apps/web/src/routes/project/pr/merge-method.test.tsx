import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MERGE_POLICY,
  mergeHint,
  subtreeDirs,
  type MergePolicy,
  type PullDetail,
} from '@signal/shared';
import { PrActions } from './PrActions';

// #204: FlintKart #18 as PR focus read it. A squash project, and a PR whose commits are a
// `git subtree pull --squash --prefix engine`.
const SQUASHED = `Squashed 'engine/' changes from 3f1a2b4..9c8d7e6

git-subtree-dir: engine
git-subtree-split: 9c8d7e6a1b2c3d4e5f60718293a4b5c6d7e8f901`;

const detail = (over: Partial<PullDetail> = {}, policy: MergePolicy = DEFAULT_MERGE_POLICY) =>
  ({
    projectId: 'chrischaps/FlintKart',
    n: 18,
    title: 'Pull the engine: spline textures and shadow cascades',
    state: 'open',
    isDraft: false,
    body: '',
    author: 'chrischaps',
    url: 'https://github.com/chrischaps/FlintKart/pull/18',
    headRef: 'engine-sync',
    headSha: '1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91',
    baseRef: 'main',
    mergeable: 'mergeable',
    mergeState: 'clean',
    policy,
    mergeHint: null,
    closes: [],
    additions: 456,
    deletions: 12,
    files: [],
    filesTruncated: false,
    diffError: null,
    checks: [],
    conversation: [],
    createdAt: '2026-10-30T10:00:00Z',
    updatedAt: '2026-10-30T10:00:00Z',
    mergedAt: null,
    fetchedAt: '2026-10-30T10:00:00Z',
    ...over,
  }) satisfies PullDetail;

const render = (d: PullDetail) =>
  renderToStaticMarkup(
    <PrActions
      projectId={d.projectId}
      pr={d.n}
      detail={d}
      known={null}
      closes={[]}
      onActed={() => undefined}
    />,
  );

describe('PR focus: how this one merges (#204)', () => {
  it("offers the project's method for an ordinary PR, and no hint", () => {
    const html = render(detail());
    expect(html).toContain('squash &amp; merge · pinned to 1d51c4e');
    expect(html).not.toContain('prmerge-hint');
  });

  it('picks a merge commit for a subtree sync and says why, over a squash project', () => {
    const hint = mergeHint({ body: '', subtreeDirs: subtreeDirs([SQUASHED]) });
    const html = render(detail({ mergeHint: hint }));
    expect(html).toContain('merge commit · pinned to 1d51c4e');
    expect(html).toContain(
      'Carries a git subtree sync (engine/): squashing breaks the next subtree pull.',
    );
    expect(html).toContain('Merge commit for this one; the project squashes the rest.');
  });

  it("doesn't say the project differs when it merges with merge commits already", () => {
    const hint = mergeHint({ body: '', subtreeDirs: ['engine'] });
    const html = render(detail({ mergeHint: hint }, { method: 'merge', deleteBranch: false }));
    expect(html).toContain('Carries a git subtree sync (engine/)');
    expect(html).not.toContain('the rest.');
  });
});
