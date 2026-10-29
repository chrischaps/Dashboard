import type { Session } from '@signal/shared';
import './actions.css';

/** The Sessions tab's last cell until #23: where Attach, Stop and Remove will be. */
export function SessionActionsPlaceholder({ session }: { session: Session; projectId: string }) {
  return (
    <span
      className="act-session-soon label"
      title={`Attach, Stop and Remove for ${session.name || session.sessionId} arrive with #23`}
    >
      #23
    </span>
  );
}
