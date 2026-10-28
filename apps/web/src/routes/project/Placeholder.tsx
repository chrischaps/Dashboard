import { Pane } from '../../ui/Pane';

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
