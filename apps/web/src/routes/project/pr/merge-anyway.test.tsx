// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MERGE_POLICY,
  type PrActionRequest,
  type PrActionResponse,
  type PullCheck,
  type PullDetail,
} from '@signal/shared';
import { PrActions } from './PrActions';
import { postPrAction } from './post';

vi.mock('./post', () => ({ postPrAction: vi.fn() }));
const post = vi.mocked(postPrAction);

const SHA = '1d51c4e8ce2f0518b6d84587ed3aa57ff8017e91';
const check = (name: string, outcome: PullCheck['outcome']): PullCheck => ({
  name,
  workflow: 'CI',
  outcome,
  startedAt: null,
  completedAt: null,
  url: `https://github.com/chrischaps/Dashboard/actions/runs/${name}`,
});

// #235: a known-flaky check and one still running, on a PR that otherwise merges.
const detail = (over: Partial<PullDetail> = {}): PullDetail => ({
  projectId: 'chrischaps/Dashboard',
  n: 240,
  title: 'A change with a flaky check',
  state: 'open',
  isDraft: false,
  body: '',
  author: 'chrischaps',
  url: 'https://github.com/chrischaps/Dashboard/pull/240',
  headRef: 'issue-240',
  headSha: SHA,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'unstable',
  policy: DEFAULT_MERGE_POLICY,
  mergeHint: null,
  closes: [],
  additions: 1,
  deletions: 0,
  files: [],
  filesTruncated: false,
  diffError: null,
  checks: [check('build', 'success'), check('lint', 'failure'), check('e2e', 'pending')],
  conversation: [],
  createdAt: '2026-11-01T10:00:00Z',
  updatedAt: '2026-11-01T10:00:00Z',
  mergedAt: null,
  fetchedAt: '2026-11-01T10:00:00Z',
  ...over,
});

let host: HTMLDivElement;
let root: Root;

const show = (d: PullDetail) =>
  act(() =>
    root.render(
      <PrActions
        projectId={d.projectId}
        pr={d.n}
        detail={d}
        known={null}
        closes={[]}
        onActed={() => undefined}
      />,
    ),
  );
const button = (name: RegExp) =>
  [...host.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''));
const press = async (name: RegExp, clicks = 1) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => {
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: clicks }));
    await Promise.resolve();
  });
};
const dialog = () => host.querySelector('[role="alertdialog"]');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  post.mockReset();
  post.mockResolvedValue({
    verb: 'merge',
    ok: true,
    headMoved: false,
    message: 'Merged (squash). Checks skipped: lint, e2e.',
    output: '',
    exitCode: 0,
    argv: [],
    noted: true,
    claim: null,
    skippedChecks: ['lint', 'e2e'],
    ms: 1,
  } as unknown as PrActionResponse);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('PR focus: Merge anyway (#235)', () => {
  it('offers it under the reason, and leaves Approve & merge off', () => {
    show(detail());
    expect(host.querySelector('.prmerge-why')?.textContent).toContain('1 check failing');
    expect(button(/Merge anyway…/)).toBeDefined();
    expect(button(/Approve & merge/)?.getAttribute('aria-disabled')).toBe('true');
  });

  it("doesn't let a press of the disabled Approve & merge open anything", async () => {
    show(detail());
    await press(/Approve & merge/);
    expect(dialog()).toBeNull();
  });

  it('offers it for checks that are only running', () => {
    show(detail({ checks: [check('e2e', 'pending')] }));
    expect(host.querySelector('.prmerge-why')?.textContent).toContain('1 check still running');
    expect(button(/Merge anyway…/)).toBeDefined();
  });

  it.each([
    ['conflicts', { mergeable: 'conflicting' }],
    ['a branch behind its base', { mergeState: 'behind' }],
  ] as [string, Partial<PullDetail>][])(
    'says why not, with no button, for failing checks over %s',
    (_what, over) => {
      show(detail(over));
      expect(button(/Merge anyway/)).toBeUndefined();
      expect(host.querySelector('.prmerge-beneath')?.textContent).toContain('no merge anyway');
    },
  );

  it.each([
    ['a draft', { isDraft: true }],
    ['a rule, with green checks', { mergeState: 'blocked', checks: [check('b', 'success')] }],
    ['a PR with nothing in its way', { mergeState: 'clean', checks: [check('b', 'success')] }],
  ] as [string, Partial<PullDetail>][])("isn't offered for %s", (_what, over) => {
    show(detail(over));
    expect(button(/Merge anyway/)).toBeUndefined();
  });

  it('names each check and repeats the pinned head before anything can merge', async () => {
    show(detail());
    await press(/Merge anyway…/);
    const box = dialog();
    expect(box?.getAttribute('aria-label')).toBe('Merge #240 anyway?');
    const names = [...(box?.querySelectorAll('.prskips li') ?? [])].map((li) => li.textContent);
    expect(names).toEqual(['✗lintfailing', '…e2erunning']);
    expect(box?.textContent).toContain(SHA.slice(0, 12));
    expect(box?.textContent).toContain('Merged with checks skipped: lint, e2e.');
    // The passing check isn't something it skips.
    expect(box?.querySelector('.prskips')?.textContent).not.toContain('build');
    expect(post).not.toHaveBeenCalled();
  });

  it('merges only on the second press, pinned, with the note and the method chosen', async () => {
    show(detail());
    await press(/Merge anyway…/);
    const rebase = host.querySelector<HTMLInputElement>('input[value="rebase"]')!;
    act(() => rebase.click());
    const note = host.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        note,
        'Known flake.',
      );
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await press(/^Merge anyway$/);
    expect(post).not.toHaveBeenCalled();
    expect(host.querySelector('.prconfirm-warn')?.textContent).toContain(
      `Press again to land ${SHA.slice(0, 7)} on main without those 2 checks.`,
    );

    await press(/^Rebase & merge past 2 checks$/);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]!.slice(0, 3)).toEqual(['chrischaps/Dashboard', 240, 'merge']);
    expect(post.mock.calls[0]![3]).toEqual({
      headSha: SHA,
      body: 'Known flake.',
      method: 'rebase',
      skipChecks: true,
    } satisfies PrActionRequest);
    expect(host.querySelector('.proutcome')?.textContent).toContain('Checks skipped: lint, e2e.');
  });

  it("doesn't count a double click as two presses", async () => {
    show(detail());
    await press(/Merge anyway…/);
    await press(/^Merge anyway$/, 1);
    await press(/past 2 checks$/, 2);
    expect(post).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it('asks again when choosing another method after the first press', async () => {
    show(detail());
    await press(/Merge anyway…/);
    await press(/^Merge anyway$/);
    const rebase = host.querySelector<HTMLInputElement>('input[value="rebase"]')!;
    act(() => rebase.click());
    expect(button(/^Merge anyway$/)).toBeDefined();
    expect(post).not.toHaveBeenCalled();
  });

  it('asks again when another check fails after the first press', async () => {
    show(detail());
    await press(/Merge anyway…/);
    await press(/^Merge anyway$/);
    expect(button(/past 2 checks$/)).toBeDefined();
    show(
      detail({
        checks: [check('lint', 'failure'), check('e2e', 'pending'), check('test', 'failure')],
      }),
    );
    expect(button(/past \d checks$/)).toBeUndefined();
    await press(/^Merge anyway$/);
    expect(post).not.toHaveBeenCalled();
    expect(button(/past 3 checks$/)).toBeDefined();
  });

  it('closes when a commit lands while it is open', async () => {
    show(detail());
    await press(/Merge anyway…/);
    show(detail({ headSha: 'b'.repeat(40) }));
    expect(dialog()).toBeNull();
    expect(host.querySelector('.proutcome')?.textContent).toContain('A commit was pushed');
  });

  it('closes when a conflict arrives while it is open', async () => {
    show(detail());
    await press(/Merge anyway…/);
    show(detail({ mergeable: 'conflicting' }));
    expect(dialog()).toBeNull();
    expect(button(/Merge anyway/)).toBeUndefined();
    expect(host.querySelector('.proutcome')?.textContent).toContain('Conflicts with main');
  });

  it('closes when the checks pass while it is open, and gives Approve & merge back', async () => {
    show(detail());
    await press(/Merge anyway…/);
    show(detail({ mergeState: 'clean', checks: [check('lint', 'success')] }));
    expect(dialog()).toBeNull();
    expect(host.querySelector('.proutcome')?.textContent).toContain('Approve & merge is back');
    expect(button(/Approve & merge/)?.getAttribute('aria-disabled')).toBeNull();
  });

  it("shows GitHub's refusal as the outcome", async () => {
    post.mockResolvedValue({
      verb: 'merge',
      ok: false,
      headMoved: false,
      message:
        "Pull request is not mergeable: the base branch policy prohibits the merge. Nothing was merged. Getting past this rule takes a repo admin override, which Signal doesn't use.",
      output: '',
      exitCode: 1,
      argv: [],
      noted: false,
      claim: null,
      ms: 1,
    } as unknown as PrActionResponse);
    show(detail({ mergeState: 'blocked' }));
    await press(/Merge anyway…/);
    await press(/^Merge anyway$/);
    await press(/past 2 checks$/);
    const said = host.querySelector('.proutcome');
    expect(said?.getAttribute('data-tone')).toBe('error');
    expect(said?.textContent).toContain('base branch policy prohibits the merge');
    expect(said?.textContent).toContain('repo admin override');
  });
});
