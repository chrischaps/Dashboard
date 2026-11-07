import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { openLaunch, SessionActionsSlot } from '../../actions/seams';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { Button, Chip } from '../../ui/primitives';
import { projectPath } from '../project/route';
import { SESSION_STATUS } from '../project/sessions/model';
import { useNow } from '../project/sessions/parts';
import { PULSE_MS } from './pulse';
import { queuedText } from '@signal/shared';
import { cancelQueued, useBudget, useBudgetStore, useSlots } from '../../actions/launch/budget';
import { PausedActions } from '../../actions/launch/PausedActions';
import {
  blockedRows,
  elapsed,
  moved,
  pausedRows,
  queuedRows,
  restingLabel,
  slotsMeta,
  workingView,
  type BlockedRow,
  type PausedRow,
  type QueuedRow,
  type WorkingRow,
} from './working';
import { emptyWords, FreshnessTag, useFreshness } from '../../ui/Freshness';
import './working.css';

/** #31: what this pane reads; "nothing running" is only true while it reads well. */
const SOURCES = ['sessions'] as const;

/**
 * Working (#89): who is at work right now, on what, across every project. One row per working
 * or waiting session, the longest-running first, its time ticking; idle and failed ones fold
 * into one line under them. A row that starts or changes state pulses once.
 */
export function WorkingPane() {
  const state = useSignal((s) => s.state);
  const now = useNow(15_000);
  const view = useMemo(() => workingView(state, now), [state, now]);
  const pulsing = usePulsing();
  const [resting, setResting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const fresh = useFreshness(SOURCES);
  const slots = useSlots();
  const budget = useBudget();
  const queued = useMemo(() => queuedRows(slots, state, now), [slots, state, now]);
  const blocked = useMemo(() => blockedRows(state, now), [state, now]);
  const paused = useMemo(() => pausedRows(state, now), [state, now]);
  const slotLine = slotsMeta(slots);

  const n = view.busy.length;
  const row = (r: WorkingRow) => (
    <Row
      key={r.key}
      row={r}
      pulse={pulsing.get(r.key)}
      open={open === r.key}
      onMenu={() => setOpen((o) => (o === r.key ? null : r.key))}
    />
  );

  return (
    <Pane
      title="working"
      meta={
        <>
          {slotLine && (
            <span
              className="working-slots"
              data-full={slots.used >= (slots.budget ?? Infinity) || undefined}
            >
              {slotLine} ·{' '}
            </span>
          )}
          {n > 0
            ? `across ${view.projects} ${view.projects === 1 ? 'project' : 'projects'}`
            : 'nothing running'}{' '}
          · <FreshnessTag sources={SOURCES} />
        </>
      }
      count={n}
      countLabel={n === 1 ? 'session' : 'sessions'}
      className="working"
      footer={
        (view.resting.length > 0 || budget) && (
          <>
            {view.resting.length > 0 && (
              <Chip onClick={() => setResting((r) => !r)} pressed={resting}>
                {resting ? 'hide resting' : restingLabel(view.resting)}
              </Chip>
            )}
            {budget && <BudgetField budget={budget.budget} path={budget.path} />}
          </>
        )
      }
    >
      {n === 0 && queued.length === 0 && blocked.length === 0 && paused.length === 0 ? (
        <span className="working-empty">
          <span>
            {emptyWords(fresh, 'Nothing running.')} Agents you send show up here while they work.
          </span>
          <Button
            variant="ghost"
            onClick={() =>
              openLaunch({ projectId: null, issues: [], skillId: null, from: 'field' })
            }
          >
            Send an agent…
          </Button>
        </span>
      ) : (
        n > 0 && (
          <ol className="working-list" aria-label="Working sessions, longest-running first">
            {view.busy.map(row)}
          </ol>
        )
      )}
      {queued.length > 0 && (
        <ol className="working-list working-queue" aria-label="Waiting for a slot, next first">
          {queued.map((q) => (
            <QueuedItem key={q.key} row={q} of={queued.length} />
          ))}
        </ol>
      )}
      {paused.length > 0 && (
        <ol
          className="working-list working-paused"
          aria-label="Paused by you: they take no slot until resumed"
        >
          {paused.map((p) => (
            <PausedItem key={p.key} row={p} />
          ))}
        </ol>
      )}
      {blocked.length > 0 && (
        <ol
          className="working-list working-blocked"
          aria-label="Epic runs waiting on a merge: they take no slot"
        >
          {blocked.map((b) => (
            <BlockedItem key={b.key} row={b} />
          ))}
        </ol>
      )}
      {resting && view.resting.length > 0 && (
        <ol className="working-list working-resting" aria-label="Idle and failed sessions">
          {view.resting.map(row)}
        </ol>
      )}
    </Pane>
  );
}

/**
 * A launch waiting for a slot (#133): where it'll run, its place, how long it has waited, and a
 * cancel that takes it off the queue without anything ever being spawned.
 */
function QueuedItem({ row: q, of }: { row: QueuedRow; of: number }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const to = q.projectId
    ? q.issue
      ? projectPath(q.projectId, 'issues', { issue: q.issue.n })
      : projectPath(q.projectId, 'board')
    : null;
  const place = queuedText(q.position, of);
  const cancel = async () => {
    setBusy(true);
    setError(await cancelQueued(q.runId));
    setBusy(false);
  };
  const main = (
    <>
      <span className="working-where">
        <span className="working-project">{q.projectName}</span>
        {q.issue && <span className="working-n">#{q.issue.n}</span>}
        {q.issue?.title && <span className="working-title">{q.issue.title}</span>}
      </span>
      <span className="working-who">
        {q.resumes && '↻ resumes · '}
        {place}
        {!q.issue && ` · ${q.name}`}
      </span>
    </>
  );
  return (
    <li className="working-row working-queued" data-tone="attention">
      <span className="working-glyph working-pos" aria-hidden="true">
        {q.position}
      </span>
      {to ? (
        <button
          type="button"
          className="working-main"
          onClick={() => void navigate(to)}
          aria-label={`${q.projectName}, ${q.name}: ${place}, waiting ${elapsed(q.ms)}`}
        >
          {main}
        </button>
      ) : (
        <span className="working-main">{main}</span>
      )}
      <span className="working-age" title="waiting for a slot">
        {elapsed(q.ms)}
      </span>
      <button
        type="button"
        className="working-cancel"
        disabled={busy}
        aria-label={`Cancel ${q.name}: it never starts`}
        title="Take it off the queue; nothing is started"
        onClick={() => void cancel()}
      >
        {busy ? '…' : '×'}
      </button>
      {error && <span className="working-acts working-error">{error}</span>}
    </li>
  );
}

/**
 * A session Chris paused to free its slot (#153): how long it has rested, and its ways back. Its
 * cancel forgets the run; the session itself stays stopped, its conversation and worktree kept.
 */
function PausedItem({ row: p }: { row: PausedRow }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const to = p.projectId
    ? p.issue
      ? projectPath(p.projectId, 'issues', { issue: p.issue.n })
      : projectPath(p.projectId, 'board')
    : null;
  const forget = async () => {
    setBusy(true);
    setError(await cancelQueued(p.runId));
    setBusy(false);
  };
  const main = (
    <>
      <span className="working-where">
        <span className="working-project">{p.projectName}</span>
        {p.issue && <span className="working-n">#{p.issue.n}</span>}
        {p.issue?.title && <span className="working-title">{p.issue.title}</span>}
      </span>
      <span className="working-who">
        paused · holds no slot
        {!p.issue && ` · ${p.name}`}
      </span>
    </>
  );
  return (
    <li className="working-row working-asleep">
      <span className="working-glyph" aria-hidden="true">
        ‖
      </span>
      {to ? (
        <button
          type="button"
          className="working-main"
          onClick={() => void navigate(to)}
          aria-label={`${p.projectName}, ${p.name}: paused ${elapsed(p.ms)} ago, holding no slot`}
        >
          {main}
        </button>
      ) : (
        <span className="working-main">{main}</span>
      )}
      <span className="working-age" title="paused for">
        {elapsed(p.ms)}
      </span>
      <button
        type="button"
        className="working-cancel"
        disabled={busy}
        aria-label={`Forget ${p.name}: it stays stopped, its worktree kept`}
        title="Forget the pause: the session stays stopped, and a resume by hand still wakes it"
        onClick={() => void forget()}
      >
        {busy ? '…' : '×'}
      </button>
      <span className="working-acts working-resume">
        <PausedActions runId={p.runId} name={p.name} />
        {p.error && <span className="working-error"> last resume: {p.error}</span>}
        {error && <span className="working-error">{error}</span>}
      </span>
    </li>
  );
}

/**
 * An epic run waiting on a merge, or paused behind a failure (#167). It takes no slot, so it has
 * no place to show; its cancel takes this one run back, as the queue's does.
 */
function BlockedItem({ row: b }: { row: BlockedRow }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const to = projectPath(b.projectId, 'issues', { issue: b.closeOut ? b.epic : b.issue.n });
  const cancel = async () => {
    setBusy(true);
    setError(await cancelQueued(b.runId));
    setBusy(false);
  };
  return (
    <li className="working-row working-held" data-paused={b.paused || undefined}>
      <span className="working-glyph" aria-hidden="true">
        {b.paused ? '⏸' : b.stalled ? '⟲' : '⧖'}
      </span>
      <button
        type="button"
        className="working-main"
        onClick={() => void navigate(to)}
        aria-label={`${b.projectName} #${b.issue.n}: ${b.note}, for epic #${b.epic}`}
      >
        <span className="working-where">
          <span className="working-project">{b.projectName}</span>
          <span className="working-n">#{b.issue.n}</span>
          <span className="working-title">{b.closeOut ? 'close-out' : b.issue.title}</span>
        </span>
        <span className="working-who">
          {b.note} · epic #{b.epic}
        </span>
      </button>
      <span className="working-age" title="waiting on a merge: no slot held">
        {elapsed(b.ms)}
      </span>
      <button
        type="button"
        className="working-cancel"
        disabled={busy}
        aria-label={`Cancel #${b.issue.n} in epic #${b.epic}: it never starts`}
        title="Take it out of the epic run; nothing is started"
        onClick={() => void cancel()}
      >
        {busy ? '…' : '×'}
      </button>
      {error && <span className="working-acts working-error">{error}</span>}
    </li>
  );
}

/**
 * This machine's budget, changed in place (#133): it writes `agentBudget` to config.local.json
 * through signald, which drains the queue if the new number has room.
 */
function BudgetField({ budget, path }: { budget: number | null; path: string }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (value: number | null) => {
    setSaving(true);
    const err = await useBudgetStore.getState().set(value);
    setSaving(false);
    setError(err);
    if (!err) setEditing(false);
  };
  if (!editing)
    return (
      <Chip
        onClick={() => {
          setText(budget === null ? '' : String(budget));
          setError(null);
          setEditing(true);
        }}
      >
        <span title={`agentBudget in ${path}`}>
          {budget === null ? 'no budget · set one' : `budget ${budget}`}
        </span>
      </Chip>
    );
  const n = Number(text);
  const valid = text.trim() !== '' && Number.isInteger(n) && n >= 1;
  return (
    <form
      className="working-budget"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void save(n);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setEditing(false);
        }
      }}
    >
      <label className="label">
        slots
        <input
          type="number"
          min={1}
          step={1}
          inputMode="numeric"
          value={text}
          autoFocus
          aria-label="Agent budget: how many sessions may be live on this machine"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <Button type="submit" variant="ghost" disabled={!valid || saving}>
        {saving ? 'saving…' : 'set'}
      </Button>
      {budget !== null && (
        <Button variant="ghost" disabled={saving} onClick={() => void save(null)}>
          no limit
        </Button>
      )}
      {error && <span className="working-error">{error}</span>}
    </form>
  );
}

function Row({
  row: r,
  pulse,
  open,
  onMenu,
}: {
  row: WorkingRow;
  pulse: number | undefined;
  open: boolean;
  onMenu: () => void;
}) {
  const navigate = useNavigate();
  const s = r.session;
  const st = SESSION_STATUS[s.status];
  const to = r.projectId
    ? r.issue
      ? projectPath(r.projectId, 'issues', { issue: r.issue.n })
      : projectPath(r.projectId, 'sessions')
    : null;
  const what = r.issue ? `#${r.issue.n}${r.issue.title ? ` ${r.issue.title}` : ''}` : 'no issue';

  const main = (
    <>
      <span className="working-where">
        <span className="working-project">{r.projectName}</span>
        {r.issue && <span className="working-n">#{r.issue.n}</span>}
        {r.issue?.title && <span className="working-title">{r.issue.title}</span>}
      </span>
      <span className="working-who">
        {/* First, so the pane's ellipsis never cuts it off (#153). */}
        {r.pausing && <span className="working-pausing">‖ pausing at its next turn · </span>}
        {r.name} · {s.kind}
        {s.status !== 'working' && ` · ${s.status}`}
      </span>
    </>
  );

  return (
    <li
      className="working-row"
      data-status={s.status}
      data-tone={st.tone}
      data-pulse={pulse === undefined ? undefined : pulse % 2}
      data-open={open || undefined}
      data-pausing={r.pausing || undefined}
    >
      <span className="working-glyph" aria-hidden="true">
        {r.pausing ? '‖' : st.glyph}
      </span>
      {to ? (
        <button
          type="button"
          className="working-main"
          onClick={() => void navigate(to)}
          aria-label={`${r.projectName}, ${what}: ${r.name} is ${s.status}${r.pausing ? ', pausing at its next turn' : ''}, running ${elapsed(r.ms)}. ${r.issue ? 'Open in Issue focus' : 'Open the Sessions tab'}`}
        >
          {main}
        </button>
      ) : (
        <span className="working-main" title={s.cwd}>
          {main}
        </span>
      )}
      <time className="working-age" dateTime={s.startedAt} title={`started ${s.startedAt}`}>
        {elapsed(r.ms)}
      </time>
      <button
        type="button"
        className="working-menu"
        aria-expanded={open}
        aria-label={`Act on ${r.name}`}
        title="Attach, stop…"
        onClick={onMenu}
      >
        ⋯
      </button>
      {open && (
        <span className="working-acts">
          <SessionActionsSlot session={s} projectId={r.projectId ?? ''} />
        </span>
      )}
    </li>
  );
}

/**
 * The sessions to pulse now, each with a beat that flips so a second pulse restarts the
 * animation. The snapshot on connect never pulses, as on the panes (pulse.ts): only sessions
 * that arrive or move while the Field is open.
 */
function usePulsing(): Map<string, number> {
  const [pulsing, setPulsing] = useState<Map<string, number>>(() => new Map());
  const beat = useRef(0);

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const unsubscribe = useSignal.subscribe((s, prev) => {
      if (s.lastPatchId === null || s.state.sessions === prev.state.sessions) return;
      const ids = moved(prev.state.sessions, s.state.sessions);
      if (ids.size === 0) return;
      const b = ++beat.current;
      setPulsing((p) => new Map([...p, ...[...ids].map((id) => [id, b] as const)]));
      const timer = setTimeout(() => {
        timers.delete(timer);
        setPulsing((p) => new Map([...p].filter(([, at]) => at !== b)));
      }, PULSE_MS);
      timers.add(timer);
    });
    return () => {
      unsubscribe();
      timers.forEach(clearTimeout);
    };
  }, []);

  return pulsing;
}
