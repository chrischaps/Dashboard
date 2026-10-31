import { useEffect, useMemo, useState } from 'react';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { Button, Chip } from '../../ui/primitives';
import { useOpenIssueFocus } from './issue-focus';
import { needsYou, waited, type Decision } from './needs';
import { useNavigate } from 'react-router';
import { prFocusPath } from '../project/pr/open';
import { projectPath } from '../project/route';
import { heldText, stallHint, stallText, stalls, type Stall } from './epicRuns';
import { CloseMerged } from '../../actions/launch/CloseMerged';
import { checksLabel, reviewQueue, sizeLabel, type ReviewPull } from './pulls';
import { FreshnessTag, useFreshness } from '../../ui/Freshness';
import { StallActions } from '../../actions/launch/StallActions';
import './NeedsYou.css';

/** #31: decisions and PRs both come from GitHub. */
const SOURCES = ['github'] as const;

/** Rows shown before "+N more", the lead included. */
const SHOWN = 6;
/** PR rows shown per list (ready, needs a fix) before "+N more". */
const PULLS_SHOWN = 4;

/**
 * Needs you (#12): every `needs-decision` issue across the repos, oldest first. The oldest gets
 * the Decide button; the rest are one line each, over a hairline for how long each has waited.
 * Under them, the PRs ready for review (#78), oldest first, and apart from those the ones that
 * need a fix, so a red PR never reads as ready. Between them, epic runs a failure has paused
 * (#167). The count is decisions, stalled epic runs and ready PRs.
 */
export function NeedsYou() {
  const state = useSignal((s) => s.state);
  const [now, setNow] = useState(() => Date.now());
  const [all, setAll] = useState(false);
  const decisions = useMemo(() => needsYou(state, now), [state, now]);
  const pulls = useMemo(() => reviewQueue(state, now), [state, now]);
  const stalled = useMemo(() => stalls(state, now), [state, now]);
  const openIssueFocus = useOpenIssueFocus();
  const fresh = useFreshness(SOURCES);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const [lead, ...rest] = decisions;
  const repos = new Set([
    ...decisions.map((d) => d.issue.projectId),
    ...pulls.ready.map((p) => p.pr.projectId),
    ...stalled.map((s) => s.projectId),
  ]).size;
  const shown = all ? rest : rest.slice(0, SHOWN - 1);
  const ready = all ? pulls.ready : pulls.ready.slice(0, PULLS_SHOWN);
  const fix = all ? pulls.fix : pulls.fix.slice(0, PULLS_SHOWN);
  const hidden =
    rest.length -
    shown.length +
    (pulls.ready.length - ready.length) +
    (pulls.fix.length - fix.length);
  const overflows =
    rest.length > SHOWN - 1 || pulls.ready.length > PULLS_SHOWN || pulls.fix.length > PULLS_SHOWN;
  const waiting = decisions.length + stalled.length + pulls.ready.length;

  return (
    <Pane
      title="needs you"
      meta={
        <>
          {waiting
            ? `${repos} ${repos === 1 ? 'repo' : 'repos'} · oldest first`
            : fresh.kind === 'waiting' || (fresh.kind === 'error' && fresh.ageMs === null)
              ? "can't tell yet"
              : 'nothing waiting'}{' '}
          · <FreshnessTag sources={SOURCES} />
        </>
      }
      count={waiting}
      countLabel="waiting"
      tone={waiting ? 'attention' : 'signal'}
      className="needs"
      footer={
        overflows ? (
          <Chip onClick={() => setAll((a) => !a)} pressed={all}>
            {all ? 'show fewer' : `+${hidden} more`}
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
      <StallList stalls={stalled} />
      <PullList label="ready for review" total={pulls.ready.length} pulls={ready} kind="ready" />
      <PullList label="needs a fix" total={pulls.fix.length} pulls={fix} kind="fix" />
    </Pane>
  );
}

/**
 * Epic runs a failure has paused (#167): the sub-issues that failed or were stopped, and the runs
 * behind them that wait on them. One row per epic run, naming every failure in it (#202). Each
 * opens the epic's Issue focus, where the whole run stands; under it, what happened in words
 * and the buttons that answer it: Relaunch #n (#203), Close #n (#199).
 */
function StallList({ stalls }: { stalls: Stall[] }) {
  if (stalls.length === 0) return null;
  return (
    <section className="needs-pulls" data-kind="stall" aria-label="stalled epic runs">
      <h3 className="label needs-pulls-head">
        ⏸ {stalls.length} {stalls.length === 1 ? 'epic run stalled' : 'epic runs stalled'}
      </h3>
      <ol className="needs-list">
        {stalls.map((s) => (
          <StallRow key={s.key} stall={s} />
        ))}
      </ol>
    </section>
  );
}

/**
 * One stalled epic run. With one sub-issue holding it, the row is that sub-issue, as it always
 * was. With several, it names them all and takes the epic's title, so answering the first can't
 * leave a second one unseen (#202). Each merge off the default branch gets its Close #n (#199).
 */
function StallRow({ stall: s }: { stall: Stall }) {
  const navigate = useNavigate();
  const [one] = s.by;
  const several = s.by.length > 1;
  const epic = `epic #${s.epic.n}`;
  const statuses = [
    ...new Set(s.by.map((c) => (c.status === 'merged' ? 'merged off default' : c.status))),
  ].join(' · ');
  const allMerged = s.merged.length === s.by.length;
  return (
    <li
      className="needs-stall"
      data-reason={allMerged ? 'merged' : several ? 'several' : one!.status}
    >
      <button
        type="button"
        className="needs-row"
        data-several={several || undefined}
        onClick={() => void navigate(projectPath(s.projectId, 'issues', { issue: s.epic.n }))}
        aria-label={`${s.projectName} ${several ? '' : `#${one!.n} `}${stallText(s)}: ${several ? 'they' : 'it'} ${heldText(s.held)} in ${epic}`}
        title={stallHint(s)}
      >
        <span className="needs-n">{s.by.map((c) => `#${c.n}`).join(' ')}</span>
        <span className="needs-row-title">
          {several ? (s.epic.title ?? epic) : (one!.title ?? `#${one!.n}`)}
        </span>
        <span className="needs-age">
          {statuses} · {waited(s.days)}
        </span>
        <span className="needs-held">
          {several
            ? `${stallText(s)} · ${heldText(s.held)}`
            : `${s.merged.length ? `${stallText(s)}: ` : ''}${heldText(s.held)} · ${epic}`}
        </span>
      </button>
      <StallActions projectId={s.projectId} epic={s.epic.n} causes={s.by} />
      {s.merged.map((m) => (
        <div key={m.by} className="needs-stall-act">
          <CloseMerged projectId={s.projectId} n={m.by} merged={m} />
        </div>
      ))}
    </li>
  );
}

/** Ready PRs, or the ones that need a fix: one line each, opening PR focus. */
function PullList({
  label,
  total,
  pulls,
  kind,
}: {
  label: string;
  /** How many there are; `pulls` may be the first few. */
  total: number;
  pulls: ReviewPull[];
  kind: 'ready' | 'fix';
}) {
  const navigate = useNavigate();
  if (pulls.length === 0) return null;
  return (
    <section className="needs-pulls" data-kind={kind} aria-label={label}>
      <h3 className="label needs-pulls-head">
        {kind === 'ready' ? '◆' : '✗'} {total} {label}
      </h3>
      <ol className="needs-list">
        {pulls.map(({ key, pr, projectName, days }) => (
          <li key={key}>
            <button
              type="button"
              className="needs-row needs-pull"
              onClick={() => void navigate(prFocusPath(pr.projectId, pr.n))}
              aria-label={`Review ${projectName} PR #${pr.n}: ${pr.title}, ${checksLabel(pr).text}, open ${waited(days)}`}
              title={`${projectName} · ${sizeLabel(pr)}`}
            >
              <span className="needs-n">#{pr.n}</span>
              <span className="needs-row-title">{pr.title}</span>
              <span className="needs-age">
                {projectName} · {waited(days)}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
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
