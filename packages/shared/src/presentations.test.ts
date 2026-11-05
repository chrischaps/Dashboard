import { describe, expect, it } from 'vitest';
import {
  findPresentations,
  isWeakLabel,
  mergePresentations,
  pullPresentations,
  type PresentationSource,
} from './presentations.ts';

// The shapes below are how presentations were actually linked in chrischaps/Dashboard.

describe('findPresentations', () => {
  it('reads a bold lead-in as the label (PR #74)', () => {
    const body =
      'Closes #73\n\n**Presentation (before/after screenshots from the running app):** ' +
      "https://claude.ai/artifact/WNQLSxp31m9FPLQ7mxn1vA. It's private to your account.";
    expect(findPresentations(body, 73)).toEqual([
      {
        url: 'https://claude.ai/artifact/WNQLSxp31m9FPLQ7mxn1vA',
        label: 'Presentation (before/after screenshots from the running app)',
      },
    ]);
  });

  it('adds the parenthesis after a bare link (PR #70 comment)', () => {
    const body =
      'Presentation: https://claude.ai/artifact/TWWsgZuQDaQnHG4qKG1eqX (how the guard judges a commit or push).';
    expect(findPresentations(body)[0]!.label).toBe(
      'Presentation (how the guard judges a commit or push)',
    );
  });

  it("names a table row by its first cell, and leaves out other issues' rows (PR #66)", () => {
    const body = [
      '| Ticket | What it adds | Presentation |',
      '|---|---|---|',
      '| #22 Launch (from #62) | The launch form | [page](https://claude.ai/artifact/WGjSNZAHRN9jC6gS2oLzCY) |',
      '| #23 Session control (from #61) | Attach, Stop | [page](https://claude.ai/artifact/JXAisHMrDWEX7tGufzgHYR) |',
    ].join('\n');
    expect(findPresentations(body, 23)).toEqual([
      {
        url: 'https://claude.ai/artifact/JXAisHMrDWEX7tGufzgHYR',
        label: '#23 Session control (from #61)',
      },
    ]);
    expect(findPresentations(body)).toHaveLength(2);
    expect(
      findPresentations(`chrischaps/Dashboard#20 · https://claude.ai/artifact/v20`, 17),
    ).toEqual([]);
  });

  it('keeps descriptive link text, and takes the sentence round a generic one', () => {
    expect(
      findPresentations('See [the before and after](https://claude.ai/artifact/abc123).')[0]!.label,
    ).toBe('the before and after');
    expect(
      findPresentations(
        '*2026-10-28 · Signal #18 · PR chrischaps/Dashboard#55 · [presentation](https://claude.ai/artifact/2Et6efxaXtwTCjrcUcsHGK)*',
        18,
      )[0]!.label,
    ).toBe('2026-10-28 · Signal #18 · PR chrischaps/Dashboard#55');
  });

  it('finds code-tab artifacts, once each, and nothing else', () => {
    const body =
      'https://claude.ai/code/artifact/7295ba4d-850f-4ac1-946e-c3d631d02c91\n' +
      'again: https://claude.ai/code/artifact/7295ba4d-850f-4ac1-946e-c3d631d02c91\n' +
      'https://claude.ai/chat/123 and https://github.com/chrischaps/Dashboard/pull/57';
    const found = findPresentations(body);
    expect(found.map((f) => f.url)).toEqual([
      'https://claude.ai/code/artifact/7295ba4d-850f-4ac1-946e-c3d631d02c91',
    ]);
    expect(found[0]!.label).toBe('Presentation');
  });
});

describe('weak labels', () => {
  it('knows a label that says only "presentation", and takes the fallback', () => {
    expect(isWeakLabel('2026-10-28 · PR #66 · presentation')).toBe(true);
    expect(isWeakLabel('Presentation')).toBe(true);
    expect(
      isWeakLabel('Date: 2026-10-28 · Issue chrischaps/Dashboard#20 · PR · Presentation'),
    ).toBe(true);
    expect(isWeakLabel('Presentation (the cap, before and after)')).toBe(false);
    expect(isWeakLabel('#23 Session control (from #61)')).toBe(false);
    expect(
      findPresentations('Presentation: https://claude.ai/artifact/p1', 1, 'Session control')[0]!
        .label,
    ).toBe('Session control');
  });
});

describe('mergePresentations', () => {
  const src = (name: string, at: string | null): PresentationSource => ({
    kind: 'pr',
    name,
    url: null,
    at,
  });

  it('lists a page once, oldest source first, with the best label', () => {
    const url = 'https://claude.ai/artifact/x1';
    const merged = mergePresentations([
      { source: src('note', '2026-10-29T00:00:00Z'), links: [{ url, label: 'The claim guard' }] },
      {
        source: src('PR #70', '2026-10-28T00:00:00Z'),
        links: [{ url, label: '2026-10-28 · PR #70 · presentation' }],
      },
      {
        source: src('undated', null),
        links: [{ url: 'https://claude.ai/artifact/y2', label: 'Y' }],
      },
    ]);
    expect(merged.map((p) => [p.label, p.sources.map((s) => s.name)])).toEqual([
      ['The claim guard', ['PR #70', 'note']],
      ['Y', ['undated']],
    ]);
  });
});

// #270: PR #259 linked its page in a comment, posted once the PR was open, and none in its body.
describe('pullPresentations', () => {
  const pr = (body: string, ...comments: [string, string][]) => ({
    number: 259,
    title: 'Sweep sees the target/ nested in a repo',
    url: 'https://github.com/chrischaps/Dashboard/pull/259',
    body,
    createdAt: '2026-11-04T10:00:00Z',
    comments: comments.map(([b, at]) => ({ body: b, createdAt: at, url: `c-${at}` })),
  });

  it("reads the comments after the body, oldest first, and names the comment it's from", () => {
    const got = pullPresentations(
      pr(
        'Closes #255',
        ['Presentation: https://claude.ai/artifact/second02', '2026-11-04T12:00:00Z'],
        ['Presentation: https://claude.ai/artifact/first001', '2026-11-04T11:00:00Z'],
      ),
    );
    expect(got.map((p) => p.url)).toEqual([
      'https://claude.ai/artifact/first001',
      'https://claude.ai/artifact/second02',
    ]);
    expect(got[0]!.sources[0]).toMatchObject({ kind: 'pr-comment', name: 'a comment on PR #259' });
  });

  it('puts the body first, and skips a line about issues the PR does not close', () => {
    const got = pullPresentations(
      pr(
        'Presentation: https://claude.ai/artifact/inBody01',
        ['#31: https://claude.ai/artifact/other031', '2026-11-04T11:00:00Z'],
        ['#255 and #31: https://claude.ai/artifact/both0255', '2026-11-04T11:30:00Z'],
      ),
      [255],
    );
    expect(got.map((p) => p.url)).toEqual([
      'https://claude.ai/artifact/inBody01',
      'https://claude.ai/artifact/both0255',
    ]);
    // An empty list (a PR closing nothing) filters nothing.
    const none = pr('', ['#31: https://claude.ai/artifact/other031', '2026-11-04T11:00:00Z']);
    expect(pullPresentations(none, [])).toHaveLength(1);
  });
});
