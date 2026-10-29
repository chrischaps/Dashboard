import { dockedSkills, isRequestWork, skillCommand, skillLabel } from '@signal/shared';
import type { Command, CommandSource } from '../seams';
import { openSkillRun, runsAsPanel, runsOf } from './skillRun';

/**
 * #26's verbs for the command bar: "run <skill>" for each docked skill with a JSON result, and
 * "last <skill> result" for those that have run, which opens the panel on that run.
 */
export const skillRunCommands: CommandSource = ({ state, projectId }) =>
  dockedSkills(state.skills, projectId)
    .filter((skill) => runsAsPanel(skill) && !isRequestWork(skill))
    .flatMap((skill): Command[] => {
      const label = skillLabel(skill);
      const run: Command = {
        id: `skill-run:${skill.id}`,
        label: `run ${label}`,
        group: 'skill',
        hint: `${skillCommand(skill)} · answer as a panel`,
        keywords: ['run', skill.name, label],
        run: () => openSkillRun({ skillId: skill.id, projectId, runId: null }),
      };
      const last = runsOf(state.runs, skill.id)[0];
      if (!last) return [run];
      return [
        run,
        {
          id: `skill-run-last:${skill.id}`,
          label: `last ${label} result`,
          group: 'skill',
          hint: `${last.status} · ${new Date(last.startedAt).toLocaleString()}`,
          keywords: ['result', 'panel', skill.name],
          run: () => openSkillRun({ skillId: skill.id, projectId, runId: last.id }),
        },
      ];
    });
