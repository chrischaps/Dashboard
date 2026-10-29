import type { Command, CommandSource } from '../seams';
import { openRequest } from './request';

/**
 * #107's verbs for the command bar: "request work in <project>" and "report a bug in
 * <project>", which opens the same pane with the kind set. In a project, only that one; on the
 * Field, every project it shows.
 */
export const requestCommands: CommandSource = ({ state, projectId }) => {
  const projects = projectId
    ? [state.projects[projectId]].filter((p) => p !== undefined)
    : Object.values(state.projects).filter((p) => !p.hidden);
  return projects.flatMap((p): Command[] => [
    {
      id: `request:${p.id}`,
      label: `request work in ${p.name}`,
      group: 'skill',
      hint: 'a feature, a bug, an idea · R in a project',
      keywords: ['request', 'work', 'ticket', 'feature', 'idea', p.name],
      run: () => openRequest(p.id),
    },
    {
      id: `request-bug:${p.id}`,
      label: `report a bug in ${p.name}`,
      group: 'skill',
      hint: 'Request work, with the kind set to bug',
      keywords: ['bug', 'report', 'broken', 'request', p.name],
      run: () => openRequest(p.id, { kind: 'bug' }),
    },
  ]);
};
