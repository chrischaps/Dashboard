import { dockedSkills, isRequestWork, skillCommand, skillLabel } from '@signal/shared';
import type { CommandSource } from '../seams';
import { LAUNCH_LIVE, openLaunch } from '../launch';
import { skillGist, skillOrigin } from './model';

/**
 * #24's verbs for the command bar (#25): the skills the dock here would show, one command
 * each. Running one opens the launch slot with the skill picked, exactly as its dock button
 * does.
 */
export const skillCommands: CommandSource = ({ state, projectId }) =>
  dockedSkills(state.skills, projectId)
    // #107's own verbs (request/commands.ts) open its pane.
    .filter((skill) => !isRequestWork(skill))
    .map((skill) => ({
      id: `skill:${skill.id}`,
      label: skillLabel(skill),
      group: 'skill',
      hint: [skillCommand(skill), skillOrigin(skill), skillGist(skill, 90)]
        .filter(Boolean)
        .join(' · '),
      keywords: [skill.name, ...(skill.dashboard ? [skill.dashboard.label] : [])],
      ...(LAUNCH_LIVE ? {} : { pending: 'Running skills arrives with #22 and #26' }),
      run: () => openLaunch({ projectId, issues: [], skillId: skill.id, from: 'command' }),
    }));
