import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { clock, useStreamRows } from './streamRows';
import './traces.css';

/**
 * The Stream (DESIGN.md §4): what the agents and the workshop did, newest first. Claims,
 * sessions changing state, new Vault notes and CI results, one line each.
 */
export function StreamPane() {
  const rows = useStreamRows();
  const projects = useSignal((s) => s.state.projects);
  const now = new Date();

  return (
    <Pane
      title="stream"
      meta={rows.length > 0 ? `${rows.length} recent` : 'quiet'}
      className="stream-pane"
    >
      {rows.length === 0 ? (
        <span className="stream-empty">Claims, sessions, notes and CI results land here.</span>
      ) : (
        <span className="stream-list" role="log" aria-label="Stream, newest first">
          {rows.map((r) => (
            <span
              key={r.id}
              className="stream-row"
              data-kind={r.kind}
              data-tone={r.tone}
              data-whole={r.whole}
            >
              <time className="stream-time" dateTime={r.at}>
                {clock(r.at, now)}
              </time>
              <span className="stream-glyph" aria-hidden="true">
                {r.glyph}
              </span>
              <span className="stream-text">
                {r.projectId && (
                  <span className="stream-project">
                    {projects[r.projectId]?.name ?? r.projectId.split('/').pop()}
                  </span>
                )}
                {r.text}
              </span>
            </span>
          ))}
        </span>
      )}
    </Pane>
  );
}
