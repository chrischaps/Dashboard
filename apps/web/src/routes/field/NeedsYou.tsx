import { useEffect, useMemo, useState } from 'react';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { Button, Chip } from '../../ui/primitives';
import { useOpenIssueFocus } from './issue-focus';
import { needsYou, waited, type Decision } from './needs';
import './NeedsYou.css';

/** Rows shown before "+N more", the lead included. */
const SHOWN = 6;

/**
 * Needs you (#12): every `needs-decision` issue across the repos, oldest first. The oldest gets
 * the Decide button; the rest are one line each, over a hairline for how long each has waited.
 */
export function NeedsYou() {
  const state = useSignal((s) => s.state);
  const [now, setNow] = useState(() => Date.now());
  const [all, setAll] = useState(false);
  const decisions = useMemo(() => needsYou(state, now), [state, now]);
  const openIssueFocus = useOpenIssueFocus();

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const [lead, ...rest] = decisions;
  const repos = new Set(decisions.map((d) => d.issue.projectId)).size;
  const shown = all ? rest : rest.slice(0, SHOWN - 1);

  return (
    <Pane
      title="needs you"
      meta={lead ? `${repos} ${repos === 1 ? 'repo' : 'repos'} · oldest first` : 'nothing waiting'}
      count={decisions.length}
      countLabel="waiting"
      tone={lead ? 'attention' : 'signal'}
      className="needs"
      footer={
        rest.length > SHOWN - 1 ? (
          <Chip onClick={() => setAll((a) => !a)} pressed={all}>
            {all ? 'show fewer' : `+${rest.length - shown.length} more`}
          </Chip>
        ) : undefined
      }
    >
      {lead && (
        <>
          <div className="needs-lead">
            <span className="needs-where label">
              {lead.projectName} · #{lead.issue.n} · waiting {waited(lead.days)}
            </span>
            <span className="needs-title">{lead.issue.title}</span>
            <Button
              variant="attention"
              className="needs-decide"
              onClick={() => openIssueFocus(lead)}
            >
              Decide…
            </Button>
          </div>
          {shown.length > 0 && (
            <ol className="needs-list" aria-label="Also waiting, oldest first">
              {shown.map((d) => (
                <Row key={d.key} decision={d} oldest={lead.days} />
              ))}
            </ol>
          )}
        </>
      )}
    </Pane>
  );
}

function Row({ decision: d, oldest }: { decision: Decision; oldest: number }) {
  const openIssueFocus = useOpenIssueFocus();
  return (
    <li>
      <button
        type="button"
        className="needs-row"
        onClick={() => openIssueFocus(d)}
        aria-label={`Decide ${d.projectName} #${d.issue.n}: ${d.issue.title}, waiting ${waited(d.days)}`}
      >
        <span className="needs-n">#{d.issue.n}</span>
        <span className="needs-row-title">{d.issue.title}</span>
        <span className="needs-age">{waited(d.days)}</span>
        <span
          className="needs-wait"
          aria-hidden="true"
          style={{ width: `${oldest > 0 ? (d.days / oldest) * 100 : 0}%` }}
        />
      </button>
    </li>
  );
}
