import { useEffect, useRef, useState } from 'react';
import { usageSparkline, usageTone, USAGE_HISTORY_HOURS } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { meter } from './usage';
import './usage.css';

/**
 * Claude usage in the Field's header strip (#88): how much of the session (5-hour) and weekly
 * windows is gone and when each resets, so the next launch is a choice and not a stall.
 * Quiet with headroom, amber past 75%, red past 90%. Clicking it opens the week's shape.
 */
export function UsageMeter({ now }: { now: number }) {
  const usage = useSignal((s) => s.state.usage);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const m = meter(usage, now);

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
      <div className="usage" data-state="none" role="status">
        <span className="usage-label">usage</span>
        <span className="usage-note">
          no reading yet · add <code>scripts/usage-hook.sh</code> to the status line
        </span>
      </div>
    );

  const summary = m.bars
    .map((b) => `${b.label} ${b.pct === null ? b.note : `${Math.round(b.pct)}%, ${b.note}`}`)
    .join('; ');
  return (
    <div className="usage" data-state={m.state} ref={root}>
      <button
        type="button"
        className="usage-face"
        aria-expanded={open}
        aria-label={`Claude usage: ${summary}. ${m.state === 'stale' ? 'Stale, ' : ''}${m.source}. Show the last 7 days.`}
        onClick={() => setOpen((o) => !o)}
      >
        {m.bars.map((b) => (
          <span key={b.key} className="usage-bar" data-tone={b.tone}>
            <span className="usage-label">{b.label}</span>
            <span className="usage-track" aria-hidden="true">
              <span className="usage-fill" style={{ width: `${Math.min(100, b.pct ?? 0)}%` }} />
              <span className="usage-tick" style={{ left: '75%' }} />
              <span className="usage-tick" style={{ left: '90%' }} />
            </span>
            <span className="usage-pct">{b.pct === null ? '—' : `${Math.round(b.pct)}%`}</span>
            {b.note && <span className="usage-note">{b.note}</span>}
          </span>
        ))}
        <span className="usage-source">
          {m.state === 'stale' && <span className="usage-stale">stale · </span>}
          {m.source}
        </span>
      </button>
      {open && <UsageWeek now={now} />}
    </div>
  );
}

const W = USAGE_HISTORY_HOURS;
const H = 48;

/** The session window's hourly peaks for the last 7 days, with the 75% and 90% lines. */
function UsageWeek({ now }: { now: number }) {
  const usage = useSignal((s) => s.state.usage);
  const line = usageSparkline(usage, now);
  const known = line.filter((v): v is number => v !== null);
  const days: { x: number; label: string }[] = [];
  const first = now - (W - 1) * 3_600_000;
  for (let i = 0; i < W; i++) {
    const d = new Date(first + i * 3_600_000);
    if (d.getHours() === 0)
      days.push({ x: i, label: d.toLocaleDateString(undefined, { weekday: 'short' }) });
  }
  const y = (pct: number) => H - (Math.min(100, pct) / 100) * H;
  return (
    <div className="usage-week" role="dialog" aria-label="Session usage, last 7 days">
      <div className="usage-week-head">
        <span className="usage-label">session · hourly peak · 7 days</span>
        <span className="usage-note">
          {known.length === 0
            ? 'no readings this week'
            : `${known.filter((v) => v >= 90).length} hours past 90%`}
        </span>
      </div>
      <svg
        className="usage-spark"
        viewBox={`0 0 ${W} ${H + 12}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Peak session usage per hour; highest ${Math.round(Math.max(0, ...known))}%`}
      >
        <line className="usage-spark-limit" data-tone="amber" x1={0} x2={W} y1={y(75)} y2={y(75)} />
        <line className="usage-spark-limit" data-tone="red" x1={0} x2={W} y1={y(90)} y2={y(90)} />
        {line.map((v, i) =>
          v === null ? null : (
            <rect
              key={i}
              className="usage-spark-bar"
              data-tone={usageTone(v)}
              x={i + 0.1}
              width={0.8}
              y={y(v)}
              height={Math.max(0.6, H - y(v))}
            />
          ),
        )}
        {days.map((d) => (
          <line key={d.x} className="usage-spark-day" x1={d.x} x2={d.x} y1={0} y2={H} />
        ))}
      </svg>
      <div className="usage-week-days" aria-hidden="true">
        {days.map((d) => (
          <span key={d.x} style={{ left: `${(d.x / W) * 100}%` }}>
            {d.label}
          </span>
        ))}
      </div>
    </div>
  );
}
