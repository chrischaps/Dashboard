// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MERGE_POLICY,
  type IssueDetail,
  type PullComment,
  type PullDetail,
} from '@signal/shared';
import { useIssueDetail, type DetailState } from '../focus/useIssueDetail';
import { PresentationCard } from './PrFocus';

vi.mock('../focus/useIssueDetail', () => ({ useIssueDetail: vi.fn() }));
const issueDetail = vi.mocked(useIssueDetail);

const comment = (body: string, at: string): PullComment => ({
  kind: 'comment',
  author: 'chrischaps',
  body,
  at,
  url: `https://github.com/chrischaps/Dashboard/pull/259#issuecomment-${at.slice(11, 13)}`,
});

// #270: PR #259 as it was, its page posted in a comment and its body linking none.
const detail = (over: Partial<PullDetail> = {}): PullDetail => ({
  projectId: 'chrischaps/Dashboard',
  n: 259,
  title: 'Sweep sees the target/ nested in a repo',
  state: 'merged',
  isDraft: false,
  body: 'Closes #255\n\nWhat changed, in words.',
  author: 'chrischaps',
  url: 'https://github.com/chrischaps/Dashboard/pull/259',
  headRef: 'issue-255',
  headSha: 'a'.repeat(40),
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  policy: DEFAULT_MERGE_POLICY,
  mergeHint: null,
  closes: [255],
  additions: 1,
  deletions: 0,
  files: [],
  filesTruncated: false,
  diffError: null,
  checks: [],
  conversation: [
    comment(
      'Presentation: https://claude.ai/artifact/fromComment01 (a nested target/)',
      '2026-11-04T11:00:00Z',
    ),
  ],
  createdAt: '2026-11-04T10:00:00Z',
  updatedAt: '2026-11-04T11:00:00Z',
  mergedAt: '2026-11-04T12:00:00Z',
  fetchedAt: '2026-11-04T12:00:00Z',
  ...over,
});

let host: HTMLDivElement;
let root: Root;
const show = (d: PullDetail | null) =>
  act(() =>
    root.render(
      <PresentationCard projectId="chrischaps/Dashboard" detail={d} known={null} loading={!d} />,
    ),
  );
const card = () => host.querySelector<HTMLAnchorElement>('a.prfocus-pres');

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  issueDetail.mockReset();
  issueDetail.mockReturnValue({ status: 'loading', detail: null });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('PR focus: the presentation (#270)', () => {
  it("shows a comment's link when the body links none, and says where it was", () => {
    show(detail());
    expect(card()?.href).toBe('https://claude.ai/artifact/fromComment01');
    expect(card()?.textContent).toContain('linked in a comment on PR #259');
    expect(host.textContent).not.toContain('no presentation linked');
    expect(issueDetail).not.toHaveBeenCalled();
  });

  it("keeps the body's link first, the comment's under it", () => {
    show(detail({ body: 'Closes #255\n\nPresentation: https://claude.ai/artifact/fromBody0001' }));
    expect(card()?.href).toBe('https://claude.ai/artifact/fromBody0001');
    expect(card()?.textContent).not.toContain('linked in');
    const more = [...host.querySelectorAll('.prfocus-more a')].map((a) => a.getAttribute('href'));
    expect(more).toEqual(['https://claude.ai/artifact/fromComment01']);
  });

  it('skips a comment line about other issues', () => {
    issueDetail.mockReturnValue({ status: 'ok', detail: { presentations: [] } as never });
    show(
      detail({
        conversation: [
          comment('#31 page: https://claude.ai/artifact/aboutOther31', '2026-11-04T11:00:00Z'),
        ],
      }),
    );
    // The PR closes #255; a comment line about #31 is #31's page, not this one's.
    expect(card()).toBeNull();
    expect(host.textContent).toContain('no presentation linked');
  });

  it('asks the issue it closes when the PR links none, and shows its page', () => {
    const fromIssue: DetailState = {
      status: 'ok',
      detail: {
        presentations: [
          {
            url: 'https://claude.ai/artifact/onTheIssue01',
            label: 'A nested target/',
            sources: [
              {
                kind: 'comment',
                name: 'a comment',
                url: 'https://github.com/chrischaps/Dashboard/issues/255#issuecomment-1',
                at: '2026-11-04T11:30:00Z',
              },
            ],
          },
        ],
      } as unknown as IssueDetail,
    };
    issueDetail.mockReturnValue(fromIssue);
    show(detail({ conversation: [] }));
    expect(issueDetail).toHaveBeenCalledWith('chrischaps/Dashboard', 255);
    expect(card()?.href).toBe('https://claude.ai/artifact/onTheIssue01');
    expect(card()?.textContent).toContain('linked in a comment on issue #255');
  });

  it('says none plainly when neither the PR nor its issue links one', () => {
    issueDetail.mockReturnValue({ status: 'ok', detail: { presentations: [] } as never });
    show(detail({ conversation: [] }));
    expect(card()).toBeNull();
    expect(host.textContent).toContain('no presentation linked');
    expect(host.textContent).toContain('nor does issue #255');
  });
});
