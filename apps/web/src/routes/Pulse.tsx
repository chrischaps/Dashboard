import { useSignal } from '../store/signal';
import './Pulse.css';

const time = (iso: string) => iso.slice(11, 19);

/**
 * A plain readout of the live store until the Field's panes arrive (M1): what signald holds,
 * and the last few events as they land. Each new row glows once, so a change is visible.
 */
export function Pulse() {
  const link = useSignal((s) => s.link);
  const state = useSignal((s) => s.state);
  const lastPatchId = useSignal((s) => s.lastPatchId);

  const issues = Object.values(state.issues);
  const counts: [string, number][] = [
    ['projects', Object.keys(state.projects).length],
    ['open issues', issues.filter((i) => i.state === 'open').length],
    ['claimed', issues.filter((i) => i.claimedBy).length],
    ['sessions', Object.keys(state.sessions).length],
    ['notes', Object.keys(state.notes).length],
  ];

  return (
    <div className="pulse" aria-live="polite">
      <p className="pulse-head">
        <span className={`pulse-link ${link}`}>{link === 'live' ? 'live' : link}</span>
        <span>event {state.cursor}</span>
      </p>
      <dl className="pulse-counts">
        {counts.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n}</dd>
          </div>
        ))}
      </dl>
      <ol className="pulse-stream">
        {state.stream.slice(0, 6).map((e) => (
          <li key={e.id} className={e.id === lastPatchId ? 'fresh' : undefined}>
            <time dateTime={e.at}>{time(e.at)}</time>
            <span className="kind">{e.kind}</span>
            <span className="summary">{e.summary}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
