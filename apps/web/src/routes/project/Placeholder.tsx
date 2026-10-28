import { Pane } from '../../ui/Pane';
import { Button } from '../../ui/primitives';
import { issueKey } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { webUrl } from '../field/model';

/** A tab that hasn't arrived yet: what it will hold, and the ticket that brings it. */
export function TabPlaceholder({
  projectId,
  ticket,
  what,
}: {
  projectId: string;
  ticket: number;
  what: string;
}) {
  return (
    <Pane title={what} className="pshell-placeholder">
      <span className="label">
        arrives with #{ticket} · {projectId}
      </span>
    </Pane>
  );
}

/** Issue focus until #17: the issue's title and a way out to GitHub. */
export function IssueFocusPlaceholder({
  projectId,
  issue,
  onClose,
}: {
  projectId: string;
  issue: number;
  onClose: () => void;
}) {
  const found = useSignal((s) => s.state.issues[issueKey(projectId, issue)]);
  const remote = useSignal((s) => s.state.projects[projectId]?.remote ?? null);
  const repo = webUrl(remote);
  const href = repo ? `${repo}/issues/${issue}` : null;
  return (
    <div className="pshell-focus" role="dialog" aria-label={`Issue #${issue}`}>
      <Pane title={`#${issue}`} tone="attention" meta={found?.labels.join(' · ')}>
        <span>{found?.title ?? 'not in the snapshot'}</span>
        <span className="label">issue focus arrives with #17</span>
        <span className="pshell-focus-actions">
          {href && (
            <a href={href} target="_blank" rel="noreferrer">
              open on github ↗
            </a>
          )}
          <Button variant="ghost" onClick={onClose}>
            close · esc
          </Button>
        </span>
      </Pane>
    </div>
  );
}
