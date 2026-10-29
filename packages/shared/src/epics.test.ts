import { describe, expect, it } from 'vitest';
import { epicStage, isEpic, subIssueProgress } from './epics.ts';
import type { Issue } from './model.ts';

const issue = (over: Partial<Issue> = {}): Pick<Issue, 'state' | 'labels' | 'subIssues'> => ({
  state: 'open',
  labels: [],
  ...over,
});

describe('epics (#134)', () => {
  it('counts an issue as an epic by its label or by having sub-issues', () => {
    expect(isEpic(issue())).toBe(false);
    expect(isEpic(issue({ labels: ['epic'] }))).toBe(true);
    expect(isEpic(issue({ subIssues: { total: 2, completed: 0 } }))).toBe(true);
    expect(isEpic(issue({ subIssues: { total: 0, completed: 0 } }))).toBe(false);
  });

  it('is ready to close out only when every sub-issue is closed and it is still open', () => {
    // #101 as it stood: seven of seven closed, the epic open, filing still broken end to end.
    expect(epicStage(issue({ labels: ['epic'], subIssues: { total: 7, completed: 7 } }))).toBe(
      'closeout',
    );
    expect(epicStage(issue({ labels: ['epic'], subIssues: { total: 7, completed: 6 } }))).toBe(
      'tracking',
    );
    // No label needed: the sub-issues make it an epic.
    expect(epicStage(issue({ subIssues: { total: 1, completed: 1 } }))).toBe('closeout');
  });

  it('keeps an epic with nothing linked yet as tracking, never as ready', () => {
    expect(epicStage(issue({ labels: ['epic'] }))).toBe('tracking');
    expect(epicStage(issue({ labels: ['epic'], subIssues: { total: 0, completed: 0 } }))).toBe(
      'tracking',
    );
  });

  it('has nothing to say about a closed epic or an ordinary issue', () => {
    expect(
      epicStage(
        issue({ state: 'closed', labels: ['epic'], subIssues: { total: 7, completed: 7 } }),
      ),
    ).toBeNull();
    expect(epicStage(issue({ labels: ['bug'] }))).toBeNull();
  });

  it('says how far along the sub-issues are', () => {
    expect(subIssueProgress(issue({ subIssues: { total: 7, completed: 3 } }))).toBe(
      '3/7 sub-issues closed',
    );
    expect(subIssueProgress(issue({ subIssues: { total: 1, completed: 1 } }))).toBe(
      '1/1 sub-issue closed',
    );
    expect(subIssueProgress(issue())).toBeNull();
  });
});
