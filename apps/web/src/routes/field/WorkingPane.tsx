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
import { elapsed, moved, restingLabel, workingView, type WorkingRow } from './working';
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
        view.resting.length > 0 ? (
          <Chip onClick={() => setResting((r) => !r)} pressed={resting}>
            {resting ? 'hide resting' : restingLabel(view.resting)}
          </Chip>
        ) : undefined
      }
    >
      {n === 0 ? (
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
        <ol className="working-list" aria-label="Working sessions, longest-running first">
          {view.busy.map(row)}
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
    >
      <span className="working-glyph" aria-hidden="true">
        {st.glyph}
      </span>
      {to ? (
        <button
          type="button"
          className="working-main"
          onClick={() => void navigate(to)}
          aria-label={`${r.projectName}, ${what}: ${r.name} is ${s.status}, running ${elapsed(r.ms)}. ${r.issue ? 'Open in Issue focus' : 'Open the Sessions tab'}`}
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
