import type { IssueDetail } from '@signal/shared';

/** The issue an action acts on: its project and number, and the detail once it's fetched. */
export interface IssueTarget {
  projectId: string;
  issue: number;
  detail: IssueDetail | null;
}

/**
 * An action in Issue focus (DESIGN.md §4, §8). `run` is null until the ticket that brings it
 * lands; the button stays visible but inert, and `pending` says when it comes.
 */
export interface IssueAction {
  key: string;
  label: string;
  run: ((target: IssueTarget) => void) | null;
  pending: string;
}

/**
 * The seams M4 fills. #22 (launch) sets `run` on `send-agent` to open its Launch flow with this
 * issue selected; the decision-memo skill sets `run` on `memo`. Open in GitHub isn't here: it's
 * a plain link and works now.
 */
export const ISSUE_ACTIONS: IssueAction[] = [
  {
    key: 'send-agent',
    label: 'Send an agent',
    run: null,
    pending: 'Launching agents arrives with #22 (M4)',
  },
  {
    key: 'memo',
    label: 'Draft a decision memo',
    run: null,
    pending: 'Decision memos arrive with M4',
  },
];
