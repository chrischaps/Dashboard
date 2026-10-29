import { useMemo, useState } from 'react';
import type { SkillPanelProps } from '../../seams';
import { JsonPanel } from '../../JsonPanel';
import { Button } from '../../../ui/primitives';
import { formatBytes } from '../../../routes/project/sessions/model';
import {
  KIND_LABEL,
  asPlan,
  chipsFor,
  countsOf,
  defaultTicks,
  driveBar,
  ramBars,
  rowsOf,
  selectionOf,
  stripsByKind,
  tickable,
  type Kind,
  type SweepItem,
  type SweepPlan,
} from './model';
import './sweep.css';

/**
 * The panel for `sweep` (#28, DESIGN.md §9, the `D-Sweep` mock-up): what the clutter costs,
 * drawn. The drive as one bar, now and after; the reclaimable bytes as strips by kind; the RAM
 * each session holds; and the plan, a row per item with the evidence behind its verdict. Safe
 * items start ticked, review items are amber and can't be ticked (they hold work), and kept
 * items are greyed with their reason. Ticking moves the "after" on the drive bar and lights the
 * item's strip. Removing anything is #29's; this panel only reads the plan.
 */
export function SweepPanel(props: SkillPanelProps) {
  const plan = asPlan(props.result);
  if (!plan) return <JsonPanel {...props} />;
  // Keyed by the plan, so a new run starts from its own defaults.
  return <Sweep key={plan.planHash} plan={plan} />;
}

function Sweep({ plan }: { plan: SweepPlan }) {
  const [ticked, setTicked] = useState(() => defaultTicks(plan));
  const [hot, setHot] = useState<string | null>(null);
  const sel = selectionOf(plan, ticked);
  const toggle = (id: string) =>
    setTicked((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section className="sweep" aria-label="Sweep plan">
      <p className="label sweep-meta">
        inventory {when(plan.generatedAt)} · {plan.host} · {plan.root}
        {plan.durationMs !== undefined && ` · ${(plan.durationMs / 1000).toFixed(0)} s`} · read-only
        · nothing removed yet
      </p>
      <div className="sweep-top">
        <Disk plan={plan} ticked={ticked} hot={hot} setHot={setHot} />
        <Memory plan={plan} ticked={ticked} hot={hot} setHot={setHot} />
      </div>
      <Plan plan={plan} ticked={ticked} toggle={toggle} hot={hot} setHot={setHot} />
      <footer className="sweep-go">
        <Button variant="attention" disabled title="Safe execution is #29">
          Sweep {sel.count} {sel.count === 1 ? 'item' : 'items'} · {formatBytes(sel.bytes)}
          {sel.ramBytes > 0 && ` · ${formatBytes(sel.ramBytes)} RAM`}
        </Button>
        <span className="label">
          execution comes with #29: it re-checks every item against live state first, and uses git
          worktree remove, never rm -rf
        </span>
      </footer>
      {plan.warnings.length > 0 && (
        <ul className="sweep-warnings" aria-label="Warnings">
          {plan.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface Linked {
  plan: SweepPlan;
  ticked: ReadonlySet<string>;
  hot: string | null;
  setHot: (id: string | null) => void;
}

/** The drive bar, the headline numbers over it, and the strips by kind under it. */
function Disk({ plan, ticked, hot, setHot }: Linked) {
  const bar = driveBar(plan, ticked);
  const groups = useMemo(() => stripsByKind(plan), [plan]);
  const review = plan.items.filter((i) => i.verdict === 'review');
  const reviewBytes = review.reduce((n, i) => n + (i.sizeBytes ?? 0), 0);
  const { drive, totalBytes } = plan.disk;
  return (
    <div className="sweep-card sweep-disk">
      <div className="sweep-stats">
        <Stat label="ticked to reclaim" bytes={bar.ticked} tone="live" big />
        <Stat label={`needs a look · ${review.length}`} bytes={reviewBytes} tone="attention" />
        <div className="sweep-stat">
          <span className="label">{drive} free now → after</span>
          <span className="sweep-num">
            {gb(bar.free)} <span aria-hidden="true">→</span>{' '}
            <b className="sweep-after">{gb(bar.freeAfter)}</b> <small>GB</small>
          </span>
        </div>
      </div>
      <div
        className="sweep-drive"
        role="img"
        aria-label={`Drive ${drive} holds ${formatBytes(totalBytes)}, of which ${formatBytes(bar.ticked)} ticked to reclaim, ${formatBytes(bar.review)} for review, ${formatBytes(bar.free)} free`}
      >
        <i data-seg="used" style={{ flexGrow: bar.used }} />
        <i data-seg="ticked" style={{ flexGrow: bar.ticked }} />
        <i data-seg="review" style={{ flexGrow: bar.review }} />
        <i data-seg="free" style={{ flexGrow: bar.free }} />
      </div>
      <p className="label sweep-legend">
        <span data-seg="used">used {gb(bar.used)}</span>
        <span data-seg="ticked">ticked {gb(bar.ticked)}</span>
        <span data-seg="review">review {gb(bar.review)}</span>
        <span data-seg="free">free {gb(bar.free)}</span>
        <span>of {gb(totalBytes)} GB</span>
      </p>

      {groups.length > 0 && (
        <>
          <p className="label">reclaimable, by kind · strip width = size</p>
          <div className="sweep-kinds">
            {groups.map((g) => (
              <div key={g.kind} className="sweep-kind" style={{ flexGrow: g.bytes }}>
                <p className="sweep-kind-head">
                  <b>{g.label}</b> · {g.count} · {formatBytes(g.bytes)}
                </p>
                <div className="sweep-strips">
                  {g.strips.map((s, i) => (
                    <i
                      key={s.id}
                      className="sweep-strip"
                      data-verdict={s.verdict}
                      data-ticked={ticked.has(s.id) || undefined}
                      data-hot={hot === s.id || undefined}
                      style={{ flexGrow: s.bytes, animationDelay: `${Math.min(i, 24) * 22}ms` }}
                      title={`${s.label} · ${formatBytes(s.bytes)} · ${s.verdict}`}
                      onMouseEnter={() => setHot(s.id)}
                      onMouseLeave={() => setHot(null)}
                    >
                      {s.bytes / g.bytes > 0.07 && <span>{s.label}</span>}
                    </i>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** One bar per session, as tall as the RAM it holds, coloured by what it's doing. */
function Memory({ plan, ticked, hot, setHot }: Linked) {
  const bars = ramBars(plan);
  if (bars.length === 0) return null;
  const max = Math.max(...bars.map((b) => b.ramBytes), 1);
  const all = bars.reduce((n, b) => n + b.ramBytes, 0);
  const closed = bars.filter((b) => b.state === 'closed');
  const closedBytes = closed.reduce((n, b) => n + b.ramBytes, 0);
  const byHand = closed.filter((b) => b.manual).length;
  return (
    <div className="sweep-card sweep-ram">
      <p className="sweep-card-title">Sessions · RAM</p>
      <div className="sweep-stats">
        <Stat label={`all ${bars.length}`} bytes={all} />
        <Stat
          label={`idle on closed issues · ${closed.length}`}
          bytes={closedBytes}
          tone="attention"
        />
      </div>
      <div className="sweep-bars" role="list" aria-label="RAM per session">
        {bars.map((b, i) => (
          <i
            key={b.id}
            role="listitem"
            aria-label={`${b.label}: ${formatBytes(b.ramBytes)}, ${STATE_WORD[b.state]}`}
            title={`${b.label} · ${formatBytes(b.ramBytes)} · ${STATE_WORD[b.state]}`}
            data-state={b.state}
            data-ticked={ticked.has(b.id) || undefined}
            data-hot={hot === b.id || undefined}
            style={{ height: `${(b.ramBytes / max) * 100}%`, animationDelay: `${i * 18}ms` }}
            onMouseEnter={() => setHot(b.id)}
            onMouseLeave={() => setHot(null)}
          />
        ))}
      </div>
      <p className="label sweep-legend">
        <span data-state="working">working</span>
        <span data-state="closed">idle, issue closed</span>
        <span data-state="idle">idle, other</span>
      </p>
      {byHand > 0 && (
        <p className="sweep-note">
          {byHand} of the {closed.length} on closed issues {byHand === 1 ? 'is an' : 'are'}{' '}
          interactive session{byHand === 1 ? '' : 's'}: close {byHand === 1 ? 'it' : 'them'} in the
          Claude app or {byHand === 1 ? 'its' : 'their'} terminal. Sweep only stops{' '}
          <code>--bg</code> sessions itself.
        </p>
      )}
    </div>
  );
}

const STATE_WORD = { working: 'working', closed: 'idle, issue closed', idle: 'idle' } as const;

type KindFilter = Kind | 'all';

/** The plan, a row per item; kind filters, and kept items folded away until asked for. */
function Plan({ plan, ticked, toggle, hot, setHot }: Linked & { toggle: (id: string) => void }) {
  const [kind, setKind] = useState<KindFilter>('all');
  const [showKept, setShowKept] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useMemo(() => rowsOf(plan), [plan]);
  const counts = countsOf(plan);
  const kinds = [...new Set(rows.map((r) => r.kind))];
  const shown = rows.filter(
    (r) => (kind === 'all' || r.kind === kind) && (showKept || r.verdict !== 'keep'),
  );

  return (
    <div className="sweep-card sweep-plan">
      <div className="sweep-plan-head">
        <p className="sweep-card-title">Plan · {plan.items.length} items</p>
        <span className="label">
          <span className="sweep-v" data-verdict="safe">
            {counts.safe} safe
          </span>{' '}
          ·{' '}
          <span className="sweep-v" data-verdict="review">
            {counts.review} review
          </span>{' '}
          · {counts.keep} kept
        </span>
        <span className="sweep-grow" />
        <div className="sweep-filters" role="group" aria-label="Kind">
          {(['all', ...kinds] as KindFilter[]).map((k) => (
            <button
              key={k}
              type="button"
              className="sweep-filter"
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {k === 'all' ? 'all' : KIND_LABEL[k].toLowerCase()}
            </button>
          ))}
          <button
            type="button"
            className="sweep-filter"
            aria-pressed={showKept}
            onClick={() => setShowKept((v) => !v)}
          >
            {showKept ? 'hide' : 'show'} kept · {counts.keep}
          </button>
        </div>
      </div>

      <div className="sweep-row sweep-row-head label" aria-hidden="true">
        <span />
        <span>item</span>
        <span>size</span>
        <span>evidence</span>
        <span>verdict</span>
      </div>
      <ul className="sweep-rows">
        {shown.map((item) => (
          <Row
            key={item.id}
            item={item}
            ticked={ticked.has(item.id)}
            toggle={toggle}
            hot={hot === item.id}
            setHot={setHot}
            open={open === item.id}
            setOpen={(o) => setOpen(o ? item.id : null)}
          />
        ))}
        {shown.length === 0 && <li className="sweep-empty label">nothing here</li>}
      </ul>
    </div>
  );
}

function Row({
  item,
  ticked,
  toggle,
  hot,
  setHot,
  open,
  setOpen,
}: {
  item: SweepItem;
  ticked: boolean;
  toggle: (id: string) => void;
  hot: boolean;
  setHot: (id: string | null) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const can = tickable(item);
  const id = `sweep-${item.id}`;
  const size = item.sizeBytes ?? item.ramBytes ?? null;
  const why =
    item.verdict === 'review'
      ? 'Holds work, so Sweep never removes it. You decide.'
      : item.action.manual
        ? item.action.note
        : item.verdict === 'keep'
          ? item.reason
          : undefined;
  return (
    <li
      className="sweep-item"
      data-verdict={item.verdict}
      data-hot={hot || undefined}
      onMouseEnter={() => setHot(item.id)}
      onMouseLeave={() => setHot(null)}
    >
      <div className="sweep-row">
        <input
          id={id}
          type="checkbox"
          checked={can && ticked}
          disabled={!can}
          title={why}
          onChange={() => toggle(item.id)}
        />
        <label htmlFor={id} className="sweep-name" title={item.path}>
          {item.label}
          {item.repo && <small> {item.repo.split('/')[1]}</small>}
        </label>
        <span className="sweep-size" data-ram={item.sizeBytes == null || undefined}>
          {size === null ? '—' : formatBytes(size)}
        </span>
        <span className="sweep-chips">
          {chipsFor(item).map((c) => (
            <span key={c.text} className="sweep-chip" data-tone={c.tone}>
              {c.text}
            </span>
          ))}
        </span>
        <button
          type="button"
          className="sweep-verdict"
          data-verdict={item.verdict}
          aria-expanded={open}
          aria-controls={`${id}-why`}
          onClick={() => setOpen(!open)}
        >
          {item.verdict}
          {item.action.manual && item.verdict === 'safe' && ' · by hand'}
          <span aria-hidden="true">{open ? ' ▴' : ' ▾'}</span>
        </button>
      </div>
      {open && (
        <div className="sweep-why" id={`${id}-why`}>
          <p>{item.reason}</p>
          <Dirty item={item} />
          {item.action.command.length > 0 && (
            <p className="label">
              {item.verdict === 'safe' && !item.action.manual
                ? 'Sweep would run'
                : 'to run yourself'}{' '}
              · <code>{item.action.command.join(' ')}</code>
            </p>
          )}
          <p className="label">{item.action.note}</p>
        </div>
      )}
    </li>
  );
}

/** The uncommitted files a worktree holds, as `git status --porcelain` printed them. */
function Dirty({ item }: { item: SweepItem }) {
  const sample = item.evidence.dirtySample;
  if (!Array.isArray(sample) || sample.length === 0) return null;
  return (
    <pre className="sweep-dirty" aria-label="Uncommitted files">
      {sample.map(String).join('\n')}
    </pre>
  );
}

function Stat({
  label,
  bytes,
  tone,
  big,
}: {
  label: string;
  bytes: number;
  tone?: 'live' | 'attention';
  big?: boolean;
}) {
  const [n, unit] = formatBytes(bytes).split(' ');
  return (
    <div className="sweep-stat" data-tone={tone} data-big={big || undefined}>
      <span className="label">{label}</span>
      <span className="sweep-num">
        {n} <small>{unit}</small>
      </span>
    </div>
  );
}

/** Whole GB, grouped: the drive's numbers are big enough that decimals are noise. */
const gb = (bytes: number) => Math.round(bytes / 1024 ** 3).toLocaleString('en-US');

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
}
