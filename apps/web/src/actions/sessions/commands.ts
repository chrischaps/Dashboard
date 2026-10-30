import type { SessionVerb } from '@signal/shared';
import { projectPath } from '../../routes/project/route';
import { pauseSession } from '../launch/budget';
import type { Command, CommandSource } from '../seams';
import { CONFIRMS, VERB_LABEL, isManaged, postSessionAction, useSessionConfirm } from './model';

const HINT: Record<SessionVerb, string> = {
  attach: 'claude attach in a Windows Terminal tab',
  desktop: 'stop the background job, continue it in the Claude app',
  stop: 'claude stop · asks first, on the Sessions tab',
  remove: 'claude rm · asks first, on the Sessions tab',
};

/**
 * #23's verbs for the command bar (#25): Attach, Open in desktop, Stop and Remove for each
 * background session here (every one on the Field). Attach and Open in desktop act at once;
 * Stop and Remove go to the session's row and open its confirmation there, so the bar never
 * removes anything without the page saying what will happen.
 */
export const sessionCommands: CommandSource = ({ state, projectId }) =>
  Object.values(state.sessions)
    .filter(isManaged)
    .filter((s) => projectId === null || s.projectId === projectId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .flatMap((s) => {
      const name = s.name || s.sessionId.slice(0, 8);
      const verbs: SessionVerb[] = ['attach', 'desktop', 'stop', 'remove'];
      // #153: from the bar, a pause is always the safe one, at the session's next turn.
      const pause: Command[] =
        s.projectId !== null && (s.status === 'working' || s.status === 'waiting')
          ? [
              {
                id: `session:pause:${s.sessionId}`,
                label: `Pause · ${name}`,
                group: 'session',
                hint: 'frees its slot at its next turn; resume it from the Field',
                keywords: [s.sessionId.slice(0, 8), ...(s.issueN ? [`#${s.issueN}`] : [])],
                run: () => void pauseSession(s.sessionId),
              },
            ]
          : [];
      return verbs
        .filter((verb) => !CONFIRMS.has(verb) || s.projectId !== null)
        .map((verb): Command => ({
          id: `session:${verb}:${s.sessionId}`,
          label: `${VERB_LABEL[verb]} · ${name}`,
          group: 'session',
          hint: HINT[verb],
          keywords: [s.sessionId.slice(0, 8), ...(s.issueN ? [`#${s.issueN}`] : [])],
          run: ({ navigate }) => {
            if (!CONFIRMS.has(verb)) return void postSessionAction(s.sessionId, verb);
            navigate(projectPath(s.projectId!, 'sessions'));
            useSessionConfirm.getState().ask(s.sessionId, verb);
          },
        }))
        .concat(pause);
    });
