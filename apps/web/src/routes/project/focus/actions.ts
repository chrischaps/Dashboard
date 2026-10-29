import type { IssueDetail } from '@signal/shared';
import { openLaunch } from '../../../actions/launch';

/** The issue an action acts on: its project and number, and the detail once it's fetched. */
export interface IssueTarget {
  projectId: string;
  issue: number;
  detail: IssueDetail | null;
}

/**
 * An action in Issue focus (DESIGN.md §4, §8). `run` is null until the ticket that brings it
 * lands; the button stays visible but inert, and `pending` says when it comes. An action can
 * have both: it does something now and `pending` says what's still to come.
 */
export interface IssueAction {
  key: string;
  /** Without the `…`: the command bar builds "Send an agent to #557" from it. */
  label: string;
  /** The click opens a further step (a form) rather than acting: the button adds `…` (#73). */
  asks: boolean;
  run: ((target: IssueTarget) => void) | null;
  pending: string;
}

/**
 * The seams M4 fills. `send-agent` opens the launch form with this issue picked (#24 wired it
 * to `openLaunch`, #22 filled the form).
 * The decision-memo skill sets `run` on `memo`. Open in GitHub isn't here: it's a plain link
 * and works now.
 */
export const ISSUE_ACTIONS: IssueAction[] = [
  {
    key: 'send-agent',
    label: 'Send an agent',
    asks: true,
    run: ({ projectId, issue }) =>
      openLaunch({ projectId, issues: [issue], skillId: null, from: 'focus' }),
    pending: '',
  },
  {
    key: 'memo',
    label: 'Draft a decision memo',
    // Inert until #68 wires it; set `asks` then, by whether it opens a form or just runs.
    asks: false,
    run: null,
    pending: 'Decision memos arrive with M4',
  },
];
