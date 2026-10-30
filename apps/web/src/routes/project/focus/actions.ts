import {
  DECISION_MEMO_SKILL,
  decisionMemoSkill,
  type CarriedSkillName,
  type IssueDetail,
  type Skill,
} from '@signal/shared';
import { openLaunch } from '../../../actions/launch';
import { useSignal } from '../../../store/signal';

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
  /** Offered only on an open `needs-decision` issue. */
  deciding?: boolean;
  /** Offered only on an open epic with sub-issues still open (`runnableEpic`, #166). */
  epic?: boolean;
  /** Why it can't run here yet (a skill that isn't installed), or null when it can. */
  blocked?: (skills: Record<string, Skill>, projectId: string) => string | null;
  /**
   * The skill Signal carries that it runs, and how to find the copy this project would run
   * (#156): Issue focus offers the install under the button while it's missing, or the update
   * while the global copy is behind.
   */
  needs?: {
    name: CarriedSkillName;
    find: (skills: Record<string, Skill>, projectId: string) => Skill | null;
  };
}

/**
 * The seams M4 fills. `send-agent` opens the launch form with this issue picked (#24 wired it
 * to `openLaunch`, #22 filled the form). `memo` (#68) opens it with the decision-memo skill
 * picked too; the skill posts the memo as a comment on the issue, and Issue focus shows it.
 * `run-epic` (#166) opens it on an epic, drawn as its sub-issues' dependency graph.
 * Open in GitHub isn't here: it's a plain link and works now.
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
    key: 'run-epic',
    label: 'Run this epic',
    asks: true,
    run: ({ projectId, issue }) =>
      openLaunch({ projectId, issues: [], epic: issue, skillId: null, from: 'focus' }),
    pending: '',
    epic: true,
  },
  {
    key: 'memo',
    label: 'Draft a decision memo',
    asks: true,
    run: ({ projectId, issue }) => {
      const skill = decisionMemoSkill(useSignal.getState().state.skills, projectId);
      if (skill) openLaunch({ projectId, issues: [issue], skillId: skill.id, from: 'focus' });
    },
    pending: '',
    deciding: true,
    blocked: (skills, projectId) =>
      decisionMemoSkill(skills, projectId)
        ? null
        : 'the decision-memo skill isn’t installed: Issue focus installs it from skills/decision-memo',
    needs: { name: DECISION_MEMO_SKILL, find: decisionMemoSkill },
  },
];
