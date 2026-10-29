import { getIssueSelection } from '../../routes/project/issues/selection';
import type { CommandSource } from '../seams';
import { openLaunch } from '../launch';

/**
 * #22's verbs for the command bar (#25): send an agent from wherever the bar opened, and, in a
 * project with issues picked on its Issues tab, launch those.
 */
export const launchCommands: CommandSource = ({ projectId }) => {
  const picked = projectId ? getIssueSelection(projectId) : [];
  return [
    ...(projectId && picked.length > 0
      ? [
          {
            id: 'launch:selection',
            label: `Launch ${picked.length} picked`,
            group: 'launch' as const,
            hint: picked.map((n) => `#${n}`).join(' '),
            keywords: ['send', 'agent', 'issues', 'selection'],
            run: () => openLaunch({ projectId, issues: picked, skillId: null, from: 'command' }),
          },
        ]
      : []),
    {
      id: 'launch:agent',
      label: 'Send an agent',
      group: 'launch' as const,
      hint: 'claude --bg in a worktree, this checkout or the cloud',
      keywords: ['launch', 'session', 'claude', 'new'],
      run: () => openLaunch({ projectId, issues: [], skillId: null, from: 'command' }),
    },
  ];
};
