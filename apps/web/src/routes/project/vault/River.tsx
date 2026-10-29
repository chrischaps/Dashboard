import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { daysBetween, dayLabel, ticks, type Day, type River as RiverModel } from './timeline';

const HEIGHT = 150;
const PAD_X = 14;
const AXIS = 22;
/** Half the river's height at its widest, where the busiest day reaches. */
const REACH = (HEIGHT - AXIS - 18) / 2;
const MID = 9 + REACH;

/**
 * The river (#20): one project's notes over time, to scale with real dates. Each day with
 * notes is a bar mirrored about the midline, its height the day's count; cloud-only notes sit
 * at the bar's outer ends, hatched ░. Behind the bars a smoothed envelope of the same counts
 * shows the flow: when the writing was dense, when it went quiet.
 *
 * Point at a day to read it, click to open its newest note. With the river focused, ← → walk
 * the days that have notes and Enter opens one.
 */
export function River({
  river,
  selected,
  onPick,
  tools,
}: {
  river: RiverModel;
  /** The open note's day, marked with a line. */
  selected: string | null;
  onPick: (day: Day) => void;
  /** Controls for the river (its range), at the end of the readout line. */
  tools?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [cursor, setCursor] = useState<string | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const unit = (width - PAD_X * 2) / river.span;
  const x = (day: string) => PAD_X + (daysBetween(river.start, day) + 0.5) * unit;
  const bar = Math.max(1.5, Math.min(unit * 0.66, 9));
  const scale = (n: number) => (n / river.max) * REACH;

  const envelope = useMemo(() => flow(river, width), [river, width]);
  const axis = useMemo(() => ticks(river.start, river.end), [river.start, river.end]);
  const peak = useMemo(
    () =>
      river.days.reduce<Day | null>(
        (a, d) => (!a || d.notes.length > a.notes.length ? d : a),
        null,
      ),
    [river.days],
  );
  const byDay = useMemo(() => new Map(river.days.map((d) => [d.day, d])), [river.days]);

  const nearest = (px: number): Day | null => {
    let best: Day | null = null;
    let gap = Math.max(8, unit);
    for (const d of river.days) {
      const g = Math.abs(x(d.day) - px);
      if (g < gap) [best, gap] = [d, g];
    }
    return best;
  };
  const at = (e: MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return nearest(((e.clientX - rect.left) / rect.width) * width);
  };

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const days = river.days;
    const i = days.findIndex((d) => d.day === (cursor ?? selected));
    const to =
      e.key === 'ArrowRight'
        ? Math.min(i + 1, days.length - 1)
        : e.key === 'ArrowLeft'
          ? i < 0
            ? days.length - 1
            : Math.max(i - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? days.length - 1
              : null;
    if (to !== null) {
      e.preventDefault();
      setCursor(days[to]!.day);
    } else if (e.key === 'Enter' && cursor && byDay.has(cursor)) {
      e.preventDefault();
      onPick(byDay.get(cursor)!);
    }
  };

  const shown = byDay.get(cursor ?? '') ?? byDay.get(selected ?? '') ?? null;

  return (
    <div className="vriver" ref={box}>
      <div className="vriver-top">
        <p className="vriver-readout" aria-live="polite">
          {shown ? (
            <>
              <span className="vriver-readout-day">{dayLabel(shown.day)}</span>
              <span>
                {shown.notes.length} {shown.notes.length === 1 ? 'note' : 'notes'}
              </span>
              {shown.cloud > 0 && (
                <span className="vriver-cloud-ink">░ {shown.cloud} in the cloud</span>
              )}
            </>
          ) : (
            <span className="label">
              {river.total} {river.total === 1 ? 'note' : 'notes'} in {river.span} days
              {peak && ` · busiest ${dayLabel(peak.day)}, ${peak.notes.length}`}
              {river.earlier > 0 && ` · ${river.earlier} earlier`}
            </span>
          )}
        </p>
        {tools}
      </div>
      <svg
        className="vriver-svg"
        viewBox={`0 0 ${width} ${HEIGHT}`}
        width="100%"
        height={HEIGHT}
        role="img"
        aria-label={`Notes by day, ${dayLabel(river.start)} to ${dayLabel(river.end)}: ${river.total} notes, at most ${river.max} in a day. Arrow keys move between days, Enter opens one.`}
        tabIndex={0}
        onKeyDown={onKey}
        onPointerMove={(e) => setCursor(at(e)?.day ?? null)}
        onPointerLeave={() => setCursor(null)}
        onClick={(e) => {
          const d = at(e);
          if (d) onPick(d);
        }}
        onBlur={() => setCursor(null)}
      >
        <defs>
          <pattern id="vriver-hatch" width="3" height="3" patternUnits="userSpaceOnUse">
            <rect width="3" height="3" className="vriver-hatch-ground" />
            <rect width="1.5" height="1.5" className="vriver-hatch-dot" />
            <rect x="1.5" y="1.5" width="1.5" height="1.5" className="vriver-hatch-dot" />
          </pattern>
          <linearGradient id="vriver-flow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" className="vriver-flow-edge" />
            <stop offset="50%" className="vriver-flow-core" />
            <stop offset="100%" className="vriver-flow-edge" />
          </linearGradient>
        </defs>

        {axis.map((t) => (
          <g key={t.day} className="vriver-tick">
            <line x1={x(t.day) - unit / 2} x2={x(t.day) - unit / 2} y1={4} y2={HEIGHT - AXIS + 4} />
            <text x={x(t.day) - unit / 2 + 4} y={HEIGHT - 6}>
              {t.label}
            </text>
          </g>
        ))}

        <path className="vriver-envelope" d={envelope} fill="url(#vriver-flow)" />
        <line className="vriver-mid" x1={PAD_X} x2={width - PAD_X} y1={MID} y2={MID} />

        {river.days.map((d) => {
          const half = scale(d.notes.length);
          const core = scale(d.local);
          const cx = x(d.day);
          const lit = d.day === cursor || d.day === selected;
          return (
            <g key={d.day} className="vriver-day" data-lit={lit || undefined}>
              {d.cloud > 0 && (
                <rect
                  x={cx - bar / 2}
                  width={bar}
                  y={MID - half}
                  height={half * 2}
                  fill="url(#vriver-hatch)"
                  className="vriver-cloud"
                />
              )}
              {d.local > 0 && (
                <rect
                  x={cx - bar / 2}
                  width={bar}
                  y={MID - core}
                  height={Math.max(core * 2, 1.5)}
                  className="vriver-local"
                />
              )}
            </g>
          );
        })}

        {selected && selected >= river.start && selected <= river.end && (
          <g className="vriver-selected">
            <line x1={x(selected)} x2={x(selected)} y1={2} y2={HEIGHT - AXIS + 2} />
            <circle cx={x(selected)} cy={MID} r={2.5} />
          </g>
        )}

        <g className="vriver-today">
          <line
            x1={x(river.end) + unit / 2}
            x2={x(river.end) + unit / 2}
            y1={6}
            y2={HEIGHT - AXIS}
          />
          <text x={x(river.end) + unit / 2 - 3} y={12} textAnchor="end">
            today
          </text>
        </g>
      </svg>
    </div>
  );
}

/**
 * The envelope: the daily counts smoothed with a Gaussian (σ grows with the span, so a year
 * reads as seasons and a fortnight as days), mirrored about the midline. It's scaled so its
 * crest reaches the busiest bar's height: a shape, not a second count.
 */
function flow(river: RiverModel, width: number): string {
  const unit = (width - PAD_X * 2) / river.span;
  const sigma = Math.max(1.2, river.span / 90);
  const counts = new Float64Array(river.span);
  for (const d of river.days) counts[daysBetween(river.start, d.day)] = d.notes.length;
  const radius = Math.ceil(sigma * 3);
  const smooth = Array.from(counts, (_, i) => {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (j >= 0 && j < counts.length) sum += counts[j]! * Math.exp(-(k * k) / (2 * sigma * sigma));
    }
    return sum;
  });
  const top = Math.max(...smooth) || 1;
  const pts = smooth.map((v, i) => [PAD_X + (i + 0.5) * unit, (v / top) * REACH * 0.92] as const);
  const upper = pts.map(([px, h]) => `${px.toFixed(1)},${(MID - h).toFixed(1)}`);
  const lower = [...pts].reverse().map(([px, h]) => `${px.toFixed(1)},${(MID + h).toFixed(1)}`);
  return `M${PAD_X},${MID} L${upper.join(' L')} L${width - PAD_X},${MID} L${lower.join(' L')} Z`;
}
