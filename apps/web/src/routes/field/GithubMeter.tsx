import { useEffect, useRef, useState } from 'react';
import { useSignal } from '../../store/signal';
import { points, quotaMeter, type GraphqlBar } from './quota';
import './usage.css';
import './quota.css';

/**
 * GitHub's hourly budget in the Field's header strip (#181), beside Claude usage. Signal, every
 * agent and every machine draw on the same 5,000 GraphQL points an hour, so the bar is split:
 * Signal's share bright, everything else dim, and a tick where Signal stops for the reserve.
 * Clicking it says what each part is. When Signal waits for the budget, it says until when.
 */
export function GithubMeter({ now }: { now: number }) {
  const quota = useSignal((s) => s.state.github);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const m = quotaMeter(quota, now);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  if (m.state === 'none')
    return (
      <div className="usage quota" data-state="none" role="status">
        <span className="usage-label">github</span>
        <span className="usage-note">no quota reading yet</span>
      </div>
    );

  const g = m.graphql;
  const pct = (n: number, of: number) => (of > 0 ? (n / of) * 100 : 0);
  const summary = g
    ? `${points(g.used)} of ${points(g.limit)} GraphQL points used, ${points(g.signal)} by Signal, ${g.note}`
    : `GraphQL ${m.graphqlNote}`;
  return (
    <div className="usage quota" data-state={m.state} ref={root}>
      <button
        type="button"
        className="usage-face"
        aria-expanded={open}
        aria-label={`GitHub quota: ${summary}.${m.paused ? ` ${m.paused}.` : ''} Show who spent it.`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="usage-bar" data-tone={g?.tone ?? 'quiet'}>
          <span className="usage-label">GitHub</span>
          <span className="usage-track quota-track" aria-hidden="true">
            {g && <Split bar={g} />}
          </span>
          <span className="usage-pct">{g ? `${Math.round(pct(g.used, g.limit))}%` : '—'}</span>
          {m.paused ? (
            <span className="quota-paused">{m.paused}</span>
          ) : (
            <span className="usage-note">{g?.note ?? m.graphqlNote}</span>
          )}
        </span>
        {m.core && (
          <span className="usage-bar" data-tone={m.core.tone}>
            <span className="usage-label">REST</span>
            <span className="usage-pct">{Math.round(pct(m.core.used, m.core.limit))}%</span>
          </span>
        )}
        {m.state === 'stale' && <span className="usage-source usage-stale">stale</span>}
      </button>
      {open && (
        <div className="usage-week quota-detail" role="dialog" aria-label="GitHub quota this hour">
          <div className="usage-week-head">
            <span className="usage-label">github · this hour</span>
            <span className="usage-note">{m.source}</span>
          </div>
          {g ? (
            <>
              <div className="quota-big" data-tone={g.tone}>
                <span className="usage-track quota-track" aria-hidden="true">
                  <Split bar={g} />
                </span>
              </div>
              <dl className="quota-rows">
                <dt>
                  <i className="quota-key" data-part="signal" /> Signal, this machine
                </dt>
                <dd>{points(g.signal)}</dd>
                <dt>
                  <i className="quota-key" data-part="others" /> everything else
                </dt>
                <dd>{points(g.others)}</dd>
                <dt className="quota-aside">agents, other machines&rsquo; Signals, you</dt>
                <dd />
                <dt>
                  <i className="quota-key" data-part="free" /> left
                </dt>
                <dd>
                  {points(g.limit - g.used)} of {points(g.limit)}
                </dd>
                <dt>
                  <i className="quota-key" data-part="reserve" /> Signal stops with
                </dt>
                <dd>{points(g.reserve)} left</dd>
              </dl>
              <p className="usage-note">
                GraphQL {g.note}
                {m.paused ? ` · ${m.paused}` : ''}
                {m.core &&
                  ` · REST ${points(m.core.used)} of ${points(m.core.limit)}, a budget of its own`}
              </p>
            </>
          ) : (
            <p className="usage-note">GraphQL: {m.graphqlNote}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Signal's share bright, everything else dim, and the reserve tick. */
function Split({ bar }: { bar: GraphqlBar }) {
  const of = (n: number) => `${Math.min(100, bar.limit > 0 ? (n / bar.limit) * 100 : 0)}%`;
  return (
    <>
      <span className="quota-fill" data-part="signal" style={{ width: of(bar.signal) }} />
      <span
        className="quota-fill"
        data-part="others"
        style={{ left: of(bar.signal), width: of(bar.others) }}
      />
      <span className="usage-tick quota-reserve" style={{ left: `${bar.reservePct}%` }} />
    </>
  );
}
