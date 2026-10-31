import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptySnapshot, type ClaimCheck, type Issue, type Snapshot } from '@signal/shared';
import { Board } from '../../routes/project/board/Board';
import { useSignal } from '../../store/signal';
import { confirmLines } from './ReleaseClaim';

// Release one stale claim from its Board card (#209).
const P = 'chrischaps/Dashboard';
const HOUR = 3_600_000;

const claimed = (n: number, hoursAgo: number, over: Partial<Issue> = {}): Issue => ({
  projectId: P,
  n,
  title: `claimed ${hoursAgo}h ago`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-30T10:00:00Z',
  claimedBy: `MSI-${n}`,
  claimedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
  ...over,
});

function snapshot(claimStyle?: 'issue-branch'): Snapshot {
  const s = emptySnapshot();
  s.projects = {
    [P]: {
      id: P,
      name: 'Signal',
      path: '/dev/Dashboard',
      remote: `https://github.com/${P}.git`,
      aliases: [],
      hidden: false,
      links: [],
      ...(claimStyle ? { claimStyle } : {}),
    },
  };
  s.issues[`${P}#7`] = claimed(7, 50);
  s.issues[`${P}#8`] = claimed(8, 2);
  return s;
}

/** Server rendering reads a store's initial state, so the state now is copied into it. */
const render = () => {
  Object.assign(useSignal.getInitialState(), useSignal.getState());
  return renderToStaticMarkup(
    <MemoryRouter>
      <Board projectId={P} />
    </MemoryRouter>,
  );
};

/** The `<li>` of the card for #n. */
const card = (html: string, n: number) =>
  html.match(new RegExp(`<li[^>]*>(?:(?!</li>).)*?#${n}</span>(?:(?!</li>).)*</li>`))?.[0] ?? '';

describe('the claimed lane (#209)', () => {
  beforeEach(() => useSignal.setState({ state: snapshot() }));

  it('offers Release on a stale claim, and not on a fresh one', () => {
    const html = render();
    expect(card(html, 7)).toContain('stale');
    expect(card(html, 7)).toContain('Release…');
    expect(card(html, 7)).toContain('aria-label="Release #7&#x27;s claim"');
    expect(card(html, 8)).not.toBe('');
    expect(card(html, 8)).not.toContain('Release');
  });

  it('offers no Release where the claim is the work branch (issue-branch)', () => {
    useSignal.setState({ state: snapshot('issue-branch') });
    const html = render();
    expect(card(html, 7)).toContain('stale');
    expect(card(html, 7)).not.toContain('Release');
  });
});

describe('confirmLines: what the confirm says before a release', () => {
  const check: ClaimCheck = {
    projectId: P,
    n: 7,
    sha: '0123456789abcdef0123456789abcdef01234567',
    by: 'MSI-1793000000-4242',
    at: '2026-10-29T10:00:00Z',
    ageMs: 50 * HOUR,
    stale: true,
    closed: false,
    releasable: true,
    reason: null,
    work: [],
  };

  it('names the holder and age, what goes, and that nothing is left behind', () => {
    expect(confirmLines(check).map((l) => l.text)).toEqual([
      'Held by MSI-1793000000-4242 for 2d 2h, past the 24 hours a claim lasts.',
      'Deletes claim/issue-7 on origin, only if it’s still at 0123456: if MSI-1793000000-4242 renews first, nothing is released.',
      'No issue-7 branch or open PR on origin: nothing is left behind.',
      '#7 gets a comment saying who held it and where the work is.',
    ]);
  });

  it('points at work on issue-<n> and an open PR, as CLAUDE.md asks of a steal', () => {
    const lines = confirmLines({
      ...check,
      work: [
        { branch: 'issue-7', ahead: 3, pr: null },
        { branch: 'worktree-signal-7', ahead: 1, pr: 90 },
      ],
    });
    expect(lines.filter((l) => l.tone === 'work').map((l) => l.text)).toEqual([
      'issue-7 has 3 commits not on the default branch. The release leaves it alone: whoever claims #7 next should continue from it.',
      'worktree-signal-7 has 1 commit not on the default branch, open as PR #90. The release leaves it alone: whoever claims #7 next should continue from it.',
    ]);
  });

  it('says why when origin has a younger claim than the Board thought', () => {
    const lines = confirmLines({
      ...check,
      ageMs: 3 * HOUR,
      stale: false,
      releasable: false,
      reason: 'under the 24h a claim lasts',
    });
    expect(lines).toEqual([
      { text: 'Held by MSI-1793000000-4242 for 3h.' },
      { text: 'under the 24h a claim lasts', tone: 'refused' },
    ]);
  });
});
