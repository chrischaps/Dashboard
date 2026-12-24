import { describe, expect, it } from 'vitest';
import {
  findPresentations,
  isWeakLabel,
  localPresentation,
  presentationTitle,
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

// #318: after the claude.ai account reached its 1,000-artifact limit, PRs #312–#315 linked their
// pages as files in OneDrive. These are those lines, as written.
describe('findPresentations: pages saved to OneDrive', () => {
  const served = (project: string, file: string) =>
    `/api/presentations/${encodeURIComponent(project)}/${encodeURIComponent(file)}`;

  it("reads a path in backticks, labelled by the file's name, not the sentence round it", () => {
    const pr314 =
      "The Artifact quota is full, so it's a local file: `~/OneDrive/Documents/Presentations/Dashboard/2026-11-20 - Sweep Shows Its Progress (#303).html` — before/after, the four states.";
    expect(findPresentations(pr314, 303)).toEqual([
      {
        url: served('Dashboard', '2026-11-20 - Sweep Shows Its Progress (#303).html'),
        label: 'Sweep Shows Its Progress',
      },
    ]);
    const pr313 =
      "**Presentation:** `~/OneDrive/Documents/Presentations/Dashboard/2026-11-20 - Ended Means Ended (#305).html`. It's a local file because the account is at its 1000-artifact limit.";
    expect(findPresentations(pr313, 305)[0]!.label).toBe('Ended Means Ended');
    const pr315 =
      'Presentation: `~/OneDrive/Documents/Presentations/Dashboard/2026-11-20 - What the Wire Carries (GH-308).html` (the Artifact quota is full, 1000/1000).';
    expect(findPresentations(pr315, 308)[0]!.label).toBe('What the Wire Carries');
  });

  it('finds the same file once however its path is written', () => {
    const file = "2026-11-20 - The Root File's Budget.html";
    const forms = [
      `~/OneDrive/Documents/Presentations/Flint/${file}`,
      String.raw`C:\Users\chris\OneDrive\Documents\Presentations\Flint` + '\\' + file,
      `C:/Users/chris/OneDrive/Documents/Presentations/Flint/${file}`,
      `/c/Users/chris/OneDrive/Documents/Presentations/Flint/${file}`,
      `file:///C:/Users/chris/OneDrive/Documents/Presentations/Flint/${file.replaceAll(' ', '%20')}`,
    ];
    const one = [{ url: served('Flint', file), label: "The Root File's Budget" }];
    for (const form of forms) expect(findPresentations(form), form).toEqual(one);
    expect(findPresentations(forms.join('\n'))).toEqual(one);
  });

  it('finds a page in any Presentations folder under home, on any system', () => {
    const one = [{ url: served('Flint', 'a page.html'), label: 'a page' }];
    for (const form of [
      '~/Presentations/Flint/a page.html',
      '~/Documents/Presentations/Flint/a page.html',
      '/Users/sam/Library/Mobile Documents/com~apple~CloudDocs/Presentations/Flint/a page.html',
      '/home/sam/work/Presentations/Flint/a page.html',
      'file:///home/sam/Presentations/Flint/a%20page.html',
      String.raw`C:\Users\sam\Documents\Presentations\Flint\a page.html`,
    ])
      expect(findPresentations(`Presentation: \`${form}\``), form).toEqual(one);
    expect(findPresentations('see src/Presentations/Flint/a page.html')).toEqual([]);
  });

  it('ends a path at its .html, so two on a line are two, and a full stop after one is fine', () => {
    const got = findPresentations(
      'Before: ~/OneDrive/Documents/Presentations/Flint/a one.html, after: ~/OneDrive/Documents/Presentations/Flint/b two.html.',
    );
    expect(got.map((p) => p.label)).toEqual(['a one', 'b two']);
  });

  it('keeps link text, and takes no template or prose that merely names the folder', () => {
    expect(
      findPresentations(
        '[the four states](<~/OneDrive/Documents/Presentations/Dashboard/2026-11-20 - x.html>)',
      )[0]!.label,
    ).toBe('the four states');
    expect(
      findPresentations(
        'write it to `~/OneDrive/Documents/Presentations/<project>/<date> - <title>.html`',
      ),
    ).toEqual([]);
    expect(findPresentations('Saved in ~/OneDrive/Documents/Presentations/Dashboard.')).toEqual([]);
  });

  it("leaves out another issue's row, and a file's own tag doesn't count as the line naming it", () => {
    const rows = [
      '| #302 | ~/OneDrive/Documents/Presentations/Dashboard/2026-11-20 - Reads Once (302).html |',
      '| #303 | ~/OneDrive/Documents/Presentations/Dashboard/2026-11-20 - Progress (#303).html |',
    ].join('\n');
    expect(findPresentations(rows, 303).map((p) => p.label)).toEqual(['Progress']);
    // The path's "(#305)" isn't the line naming #305, so the line still names no issue.
    expect(
      findPresentations('Presentation: ~/OneDrive/Documents/Presentations/D/x (#305).html', 9),
    ).toHaveLength(1);
  });

  it('reads a served URL back to its project and file', () => {
    const url = served('Flint', "2026-11-20 - Float's Tears, Ported.html");
    expect(localPresentation(url)).toEqual({
      project: 'Flint',
      file: "2026-11-20 - Float's Tears, Ported.html",
    });
    expect(localPresentation('https://claude.ai/artifact/abc')).toBeNull();
    expect(localPresentation('/api/presentations/a/b/c.html')).toBeNull();
    expect(presentationTitle('2026-11-20 - One Entry, Once (994).html')).toBe('One Entry, Once');
    expect(presentationTitle('notes.html')).toBe('notes');
  });
});
