import { useMemo, useState } from 'react';
import {
  SWEEP_PHASE_LABEL,
  progressState,
  runError,
  workKept,
  type CarriedSkillStatus,
  type Run,
  type SweepExecuted,
  type SweepProgress,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { useClock } from '../../../ui/Freshness';
import type { SkillPanelProps } from '../../seams';
import { JsonPanel } from '../../JsonPanel';
import { Button } from '../../../ui/primitives';
import { RunsBehindCopy, SkillCopyNote, useSkillCopy } from '../../skills/InstallSkill';
import { formatBytes } from '../../../routes/project/sessions/model';
import {
  KIND_LABEL,
  asPlan,
  branchGroups,
  chipsFor,
  countsOf,
  coveredTrims,
  defaultTicks,
  driveBar,
  idsToSweep,
  ramBars,
  rowsOf,
  selectionOf,
  stripsByKind,
  tickable,
  type Kind,
  type SweepItem,
  type SweepPlan,
} from './model';
import { executeSweep, executedOf, executionsOf, isDryRun, stepLine, summaryOf } from './execute';
import './sweep.css';

/**
 * The panel for `sweep` (#28, DESIGN.md §9, the `D-Sweep` mock-up): what the clutter costs,
 * drawn. The drive as one bar, now and after; the reclaimable bytes as strips by kind; the RAM
 * each session holds; and the plan, a row per item with the evidence behind its verdict. Safe
 * items start ticked; review items are amber, and the build output among them (a target/ or a
 * cargo cache, whose only cost is a rebuild) can be ticked but starts unticked (#321), as can a
 * cold Unity Library or node_modules (#353), while a review worktree or session can't be ticked
 * at all (it holds work); kept items are greyed with their reason. Ticking moves the "after" on
 * the drive bar and lights the item's strip. A recent target/'s `incremental/` is a safe row of its
 * own (#352); ticking the whole target/ ticks and locks that row, since both then go.
 *
 * Merged branches (#337) have a group of their own, a line per repo, since they cost attention
 * and not space, and there can be hundreds. They start unticked, and a repo's are ticked at once,
 * those on this machine and those on GitHub apart. The rows show them only when asked for.
 *
 * Sweep (#29) sends the ticked ids and the plan's hash to signald, which runs only that plan,
 * re-checking every item against live state first. Its report replaces the footer: what was
 * freed, measured on the drive, what was skipped and why, and the note it left in the Vault.
 *
 * Signal runs the copy in `~/.claude/skills/sweep`, and a fix merged to `skills/sweep` never
 * reaches it on its own (#205): when that copy differs from this checkout's, the panel says so
 * and offers the update, and the confirm step says it again, since executing is where it shows.
 * A run that failed, or hasn't started, has no plan and never gets here: the run overlay
 * (SkillRunSlot.tsx) shows the same note for those (#316).
 *
 * While a sweep runs (#303), its card says how far it is: items settled of all, the space freed
 * so far, measured on the drive, and the item in hand. One that has gone quiet for a few
 * minutes says since when, and on what, so a hung sweep is seen rather than waited on.
 */
export function SweepPanel(props: SkillPanelProps) {
  const runs = useSignal((s) => s.state.runs);
  const progress = useSignal((s) => s.state.progress);
  const copy = useSkillCopy(props.skill);
  const plan = asPlan(props.result);
  if (!plan)
    return (
      <>
        {/* An older copy may well be why there's no plan (#316). */}
        <SkillCopyNote copy={copy} />
        <JsonPanel {...props} />
      </>
    );
  const skillId = props.skill?.id ?? props.run.skillId;
  // Keyed by the plan, so a new run starts from its own defaults.
  return (
    <SweepView
      key={plan.planHash}
      plan={plan}
      run={props.run}
      executions={executionsOf(runs, skillId, plan.planHash)}
      progress={progress}
      installed={copy.behind}
      onInstalled={copy.onInstalled}
    />
  );
}

/**
 * The panel without the store: the plan, its run, and that plan's executions, newest first.
 * `installed` is the global sweep skill's line of `GET /api/skills/carried`, null when there's
 * nothing to say: a current copy, a project's own, or no answer yet.
 */
export function SweepView({
  plan,
  run,
  executions,
  progress,
  installed = null,
  onInstalled = () => {},
}: {
  plan: SweepPlan;
  run: Run;
  executions: Run[];
  /** Each running execution's progress, by run id (#303). */
  progress?: Record<string, SweepProgress>;
  installed?: Omit<CarriedSkillStatus, 'name'> | null;
  onInstalled?: (said: string) => void;
}) {
  const [ticked, setTicked] = useState(() => defaultTicks(plan));
  // What the update said outlives the note that offered it: where the old copy was kept.
  const [said, setSaid] = useState<string | null>(null);
  const behind = installed?.installed === 'behind';
  const [hot, setHot] = useState<string | null>(null);
  const toggle = (id: string) =>
    setTicked((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const setAll = (ids: string[], on: boolean) =>
    setTicked((old) => {
      const next = new Set(old);
      for (const id of ids)
        if (on) next.add(id);
        else next.delete(id);
      return next;
    });

  return (
    <section className="sweep" aria-label="Sweep plan">
      <p className="label sweep-meta">
        inventory {when(plan.generatedAt)} · {plan.host} · {plan.root}
        {plan.durationMs !== undefined && ` · ${(plan.durationMs / 1000).toFixed(0)} s`} · plan{' '}
        {plan.planHash.slice(7, 15)}
      </p>
      {installed && behind ? (
        <RunsBehindCopy
          name="sweep"
          status={installed}
          onInstalled={(line) => {
            setSaid(line);
            onInstalled(line);
          }}
        />
      ) : (
        said && (
          <p className="label sweep-noted" role="status">
            {said}
          </p>
        )
      )}
      <div className="sweep-top">
        <Disk plan={plan} ticked={ticked} hot={hot} setHot={setHot} />
        <Memory plan={plan} ticked={ticked} hot={hot} setHot={setHot} />
      </div>
      <Branches plan={plan} ticked={ticked} setAll={setAll} />
      <Plan plan={plan} ticked={ticked} toggle={toggle} hot={hot} setHot={setHot} />
      <Go
        plan={plan}
        run={run}
        executions={executions}
        progress={progress}
        ticked={ticked}
        behind={behind}
      />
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

/**
 * The footer: Sweep the ticked items, after a second press that says what happens; or a dry run,
 * which re-checks and lists what would run. Then the newest execution's report.
 */
function Go({
  plan,
  run,
  executions,
  progress,
  ticked,
  behind,
}: {
  plan: SweepPlan;
  run: Run;
  executions: Run[];
  progress?: Record<string, SweepProgress>;
  ticked: ReadonlySet<string>;
  /** The installed skill differs from this checkout's, and its executor is the one that runs. */
  behind: boolean;
}) {
  const sel = selectionOf(plan, ticked);
  const latest = executions[0] ?? null;
  const swept = executions.some((r) => !isDryRun(r) && r.status === 'done');
  const live = latest?.status === 'running' || latest?.status === 'queued';
  const [armed, setArmed] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async (dryRun: boolean) => {
    setPosting(true);
    setError(null);
    try {
      const ids = idsToSweep(plan, ticked);
      await executeSweep({ runId: run.id, planHash: plan.planHash, ids, dryRun });
      setArmed(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPosting(false);
    }
  };

  const what = (
    <>
      {sel.count} {sel.count === 1 ? 'item' : 'items'} · {formatBytes(sel.bytes)}
      {sel.ramBytes > 0 && ` · ${formatBytes(sel.ramBytes)} RAM`}
    </>
  );
  return (
    <>
      {latest &&
        (live ? (
          <Running run={latest} progress={progress?.[latest.id]} />
        ) : (
          <Report run={latest} />
        ))}
      <footer className="sweep-go">
        {swept ? (
          <span className="label">
            this plan has been swept · run Sweep again for a fresh inventory
          </span>
        ) : live ? (
          <>
            <Button variant="attention" disabled>
              {isDryRun(latest) ? 'Dry run' : 'Sweeping'}…
            </Button>
            <span className="label">
              each item is re-checked against live state just before it goes
            </span>
          </>
        ) : armed ? (
          <>
            <Button variant="attention" disabled={posting} onClick={() => void go(false)} autoFocus>
              Remove {what} now
            </Button>
            <Button variant="ghost" disabled={posting} onClick={() => setArmed(false)}>
              Cancel
            </Button>
            {behind ? (
              <span className="sweep-error" role="alert">
                this runs the installed sweep skill, which differs from this checkout’s: update it
                above first, or what merged since won’t be in this sweep
              </span>
            ) : (
              <span className="label">
                {sel.review > 0 &&
                  `${sel.review} of them held at review: the next build there starts cold · `}
                {sel.trims > 0 &&
                  `${sel.trims} of them only incremental/: dependencies stay built · `}
                {sel.projects > 0 &&
                  `${sel.projects} of them a cold Library or node_modules: the project needs a reimport or an install before it runs again · `}
                {sel.branches > 0 &&
                  `${sel.branches} of them ${sel.branches === 1 ? 'a merged branch' : 'merged branches'}, ${sel.onOrigin} on GitHub: the report keeps each one’s commit · `}
                each is checked again first; anything that changed since the plan is skipped
              </span>
            )}
          </>
        ) : (
          <>
            <Button
              variant="attention"
              disabled={sel.count === 0 || posting}
              onClick={() => setArmed(true)}
            >
              Sweep {what}
            </Button>
            <Button
              variant="ghost"
              disabled={sel.count === 0 || posting}
              onClick={() => void go(true)}
              title="Re-check the ticked items and list what would run, removing nothing"
            >
              Dry run
            </Button>
            <span className="label">
              only this plan, by its hash · git worktree remove, never rm -rf · a note to the Vault
            </span>
          </>
        )}
        {error && (
          <p className="sweep-error" role="alert">
            {error}
          </p>
        )}
      </footer>
    </>
  );
}

/**
 * A sweep while it runs (#303): how far, what it has freed, what it's on. The executor writes
 * at each item and every few seconds while it waits on a deletion, so a long silence means it
 * is stuck, and the card says since when. An executor that writes nothing is an installed copy
 * from before #303: the card says progress is unavailable, never 0%.
 */
function Running({ run, progress }: { run: Run; progress: SweepProgress | undefined }) {
  const now = useClock(5_000);
  const state = progressState(run, progress, now);
  const dry = isDryRun(run);
  const p = state.kind === 'moving' || state.kind === 'stalled' ? state.progress : null;
  return (
    <div
      className="sweep-card sweep-progress"
      data-state={state.kind}
      role="status"
      aria-label="Sweep progress"
    >
      <p className="sweep-card-title">
        {dry ? 'Dry run' : 'Sweeping'}
        {p && ` · ${SWEEP_PHASE_LABEL[p.phase] ?? p.phase}`} · since {clock(run.startedAt)}
      </p>
      {p && (
        <>
          <div
            className="sweep-meter"
            role="progressbar"
            aria-label="items settled"
            aria-valuemin={0}
            aria-valuemax={p.total}
            aria-valuenow={p.done}
          >
            <i data-seg="done" style={{ flexGrow: p.done }} />
            <i data-seg="left" style={{ flexGrow: Math.max(0, p.total - p.done) }} />
          </div>
          <div className="sweep-stats">
            <div className="sweep-stat" data-big>
              <span className="label">settled</span>
              <span className="sweep-num">
                {p.done} <small>of {p.total}</small>
              </span>
            </div>
            {!dry && (
              <Stat
                label="freed so far, measured"
                bytes={Math.max(0, p.freedBytes)}
                tone="live"
                big
              />
            )}
            <div className="sweep-stat sweep-hand">
              <span className="label">{stepLine(p)}</span>
              <span className="sweep-hand-name" title={p.current ?? undefined}>
                {p.current || '—'}
              </span>
            </div>
          </div>
        </>
      )}
      {state.kind === 'stalled' && (
        <p className="sweep-error" role="alert">
          No progress since {clock(state.progress.at)} ({Math.floor(state.quietMs / 60_000)} min)
          {state.progress.current ? `, still on ${state.progress.current}` : ''}: it may be hung
          there.
        </p>
      )}
      {state.kind === 'unavailable' && (
        <p className="label">
          progress unavailable · the installed sweep skill’s executor writes none, so it predates
          #303 · update it to see N of M here; this sweep carries on regardless
        </p>
      )}
      {state.kind === 'starting' && <p className="label sweep-pulse">reading the plan…</p>}
    </div>
  );
}

/** One execution: running, failed, or its report. */
function Report({ run }: { run: Run }) {
  if (run.status === 'running' || run.status === 'queued') return null;
  const done = executedOf(run);
  if (!done) {
    return (
      <div className="sweep-card sweep-report" data-state="failed" role="status">
        <p className="sweep-card-title">The sweep failed</p>
        <p className="sweep-why-text">{runError(run) ?? 'no report came back'}</p>
      </div>
    );
  }
  return <Swept executed={done} dryRun={isDryRun(run)} />;
}

function Swept({ executed, dryRun }: { executed: SweepExecuted; dryRun: boolean }) {
  const { report, kept, note, noteError } = executed;
  const sum = summaryOf(report);
  const [showKept, setShowKept] = useState(false);
  const shown = report.results.filter((r) => r.outcome !== 'manual');
  const workCount = workKept(kept);
  const { before, after } = report.disk;
  return (
    <div className="sweep-card sweep-report" data-state={dryRun ? 'dry' : 'done'} role="status">
      <p className="sweep-card-title">
        {dryRun ? 'Dry run · nothing removed' : 'Swept'} · {when(report.finishedAt)}
        {report.durationMs !== undefined && ` · ${Math.round(report.durationMs / 1000)} s`}
      </p>
      <div className="sweep-stats">
        {dryRun ? (
          <Stat label={`would run · ${sum.wouldRun}`} bytes={sum.wouldFreeBytes} tone="live" big />
        ) : (
          <>
            <Stat label="freed, measured on the drive" bytes={sum.freedBytes} tone="live" big />
            <Stat label="the plan expected" bytes={sum.plannedBytes} />
            {sum.ramFreedBytes > 0 && <Stat label="RAM freed" bytes={sum.ramFreedBytes} />}
            <div className="sweep-stat">
              <span className="label">{after.drive} free before → after</span>
              <span className="sweep-num">
                {gb(before.freeBytes)} <span aria-hidden="true">→</span>{' '}
                <b className="sweep-after">{gb(after.freeBytes)}</b> <small>GB</small>
              </span>
            </div>
          </>
        )}
      </div>
      <p className="label">
        {dryRun
          ? `${sum.wouldRun} would run · ${sum.skipped} would be skipped`
          : `${sum.done} removed · ${sum.skipped} skipped · ${sum.failed} failed`}
        {workCount > 0 && ` · ${workCount} kept because they hold work`}
      </p>
      {sum.targets.count > 0 && (
        <p className="label sweep-noted">
          {dryRun ? 'would clear' : 'cleared'}{' '}
          {sum.targets.count === sum.targets.worktrees
            ? 'the target/ of'
            : `${sum.targets.count} target/ folders in`}{' '}
          {sum.targets.worktrees} {sum.targets.worktrees === 1 ? 'worktree' : 'worktrees'} ·{' '}
          {formatBytes(sum.targets.bytes)} · each worktree, its branch and its files stay
        </p>
      )}
      {sum.mainTargets.count > 0 && (
        <p className="label sweep-noted">
          {dryRun ? 'would clear' : 'cleared'} {sum.mainTargets.count} target/{' '}
          {sum.mainTargets.count === 1 ? 'folder' : 'folders'} in main checkouts ·{' '}
          {formatBytes(sum.mainTargets.bytes)} · each checkout stays, and its next build starts cold
        </p>
      )}
      {sum.trims.count > 0 && (
        <p className="label sweep-noted">
          {dryRun ? 'would trim' : 'trimmed'} incremental/ from {sum.trims.count} recent target/{' '}
          {sum.trims.count === 1 ? 'folder' : 'folders'} · {formatBytes(sum.trims.bytes)} · every
          dependency stays built
        </p>
      )}
      {sum.branches.count > 0 && (
        <p className="label sweep-noted">
          {dryRun ? 'would delete' : 'deleted'} {sum.branches.count} merged{' '}
          {sum.branches.count === 1 ? 'branch' : 'branches'}, {sum.branches.onOrigin} on GitHub
          {!dryRun && ' · each line’s tooltip is the command that puts it back'}
        </p>
      )}
      <ul className="sweep-outcomes">
        {shown.map((r) => (
          <li key={r.id} data-outcome={r.outcome}>
            <b>{r.outcome}</b>
            <span className="sweep-name" title={r.restore ?? r.path}>
              {r.label ?? r.id}
            </span>
            <span className="sweep-size">{r.sizeBytes ? formatBytes(r.sizeBytes) : '—'}</span>
            <span className="sweep-outcome-why">{r.reason}</span>
          </li>
        ))}
      </ul>
      {kept.length > 0 && (
        <>
          <button
            type="button"
            className="sweep-filter"
            aria-expanded={showKept}
            onClick={() => setShowKept((v) => !v)}
          >
            {showKept ? 'hide' : 'show'} what was kept, and why · {kept.length}
          </button>
          {showKept && (
            <ul className="sweep-kept">
              {kept.map((k) => (
                <li
                  key={`${k.verdict}|${k.holdsWork}|${k.why}`}
                  data-verdict={k.holdsWork ? 'review' : 'keep'}
                >
                  <b>{k.count}</b> {k.why}
                  {k.bytes > 0 && ` · ${formatBytes(k.bytes)}`}
                  <small>
                    {' '}
                    {k.labels.slice(0, 5).join(', ')}
                    {k.labels.length > 5 && ` and ${k.labels.length - 5} more`}
                  </small>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {note && (
        <p className="label sweep-noted">
          noted in the Vault ·{' '}
          <a href={note.obsidian} title={note.path}>
            {note.title}
          </a>
        </p>
      )}
      {noteError && <p className="sweep-error">No Vault note: {noteError}</p>}
    </div>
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
  const covered = coveredTrims(plan, ticked);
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
                      data-ticked={ticked.has(s.id) || covered.has(s.id) || undefined}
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

/**
 * The merged branches (#337), a line per repo: how many are on this machine and how many on
 * GitHub, each a box that ticks them all, and a bar of both against the repo with the most.
 */
function Branches({
  plan,
  ticked,
  setAll,
}: {
  plan: SweepPlan;
  ticked: ReadonlySet<string>;
  setAll: (ids: string[], on: boolean) => void;
}) {
  const groups = useMemo(() => branchGroups(plan), [plan]);
  if (groups.length === 0) return null;
  const local = groups.flatMap((g) => g.local);
  const origin = groups.flatMap((g) => g.origin);
  const review = groups.reduce((n, g) => n + g.review, 0);
  const most = Math.max(1, ...groups.map((g) => g.local.length + g.origin.length));
  return (
    <div className="sweep-card sweep-branches">
      <p className="sweep-card-title">Merged branches · {local.length + origin.length}</p>
      <p className="sweep-note">
        Each is a commit GitHub says a pull request merged. None is ticked until you tick it, and
        one that moves before its turn stays.
        {review > 0 && ` ${review} more need a look: they are in the plan below, under branches.`}
      </p>
      <ul className="sweep-repos">
        {groups.length > 1 && (
          <li className="sweep-repo" data-all>
            <span className="sweep-name">every repo</span>
            <TickAll ids={local} ticked={ticked} setAll={setAll} where="on this machine" of="all" />
            <TickAll ids={origin} ticked={ticked} setAll={setAll} where="on GitHub" of="all" />
            <span />
          </li>
        )}
        {groups.map((g) => (
          <li key={g.repo} className="sweep-repo">
            <span className="sweep-name" title={g.repo}>
              {g.repo.split('/').pop()}
              {g.review > 0 && <small> {g.review} to look at</small>}
            </span>
            <TickAll
              ids={g.local}
              ticked={ticked}
              setAll={setAll}
              where="on this machine"
              of={g.repo}
            />
            <TickAll ids={g.origin} ticked={ticked} setAll={setAll} where="on GitHub" of={g.repo} />
            <span className="sweep-repo-bar" aria-hidden="true">
              {(['local', 'origin'] as const).map((where) => {
                const on = g[where].filter((id) => ticked.has(id)).length;
                const off = g[where].length - on;
                return [
                  on > 0 && (
                    <i key={`${where}-on`} data-where={where} data-on style={{ flexGrow: on }} />
                  ),
                  off > 0 && (
                    <i key={`${where}-off`} data-where={where} style={{ flexGrow: off }} />
                  ),
                ];
              })}
              <i data-where="rest" style={{ flexGrow: most - g.local.length - g.origin.length }} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A box for a whole set of ids: ticked when all are, half when some are. */
function TickAll({
  ids,
  ticked,
  setAll,
  where,
  of,
}: {
  ids: string[];
  ticked: ReadonlySet<string>;
  setAll: (ids: string[], on: boolean) => void;
  where: string;
  of: string;
}) {
  if (ids.length === 0) return <span className="sweep-tick-all" data-none />;
  const on = ids.filter((id) => ticked.has(id)).length;
  return (
    <label className="sweep-tick-all">
      <input
        type="checkbox"
        checked={on === ids.length}
        ref={(el) => {
          if (el) el.indeterminate = on > 0 && on < ids.length;
        }}
        onChange={() => setAll(ids, on < ids.length)}
        aria-label={`${ids.length} merged ${ids.length === 1 ? 'branch' : 'branches'} ${where}, ${of}`}
      />
      <b>{ids.length}</b> {where}
    </label>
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
  const covered = coveredTrims(plan, ticked);
  const counts = countsOf(plan);
  const kinds = [...new Set(rows.map((r) => r.kind))];
  // Branches have their own group above; hundreds of rows here would bury the rest (#337).
  const shown = rows.filter(
    (r) =>
      (kind === 'all' ? r.kind !== 'branch' : r.kind === kind) &&
      (showKept || r.verdict !== 'keep'),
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
            covered={covered.has(item.id)}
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
  covered,
  toggle,
  hot,
  setHot,
  open,
  setOpen,
}: {
  item: SweepItem;
  ticked: boolean;
  /** Its whole target/ is ticked, which takes this with it (#352). */
  covered: boolean;
  toggle: (id: string) => void;
  hot: boolean;
  setHot: (id: string | null) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const can = tickable(item);
  const id = `sweep-${item.id}`;
  const size = item.sizeBytes ?? item.ramBytes ?? null;
  const why = covered
    ? 'Its whole target/ is ticked, and this goes with it.'
    : item.verdict === 'review' && (item.kind === 'worktree' || item.kind === 'session')
      ? 'Holds work, so Sweep never removes it. You decide.'
      : item.verdict === 'review' && can
        ? `${item.reason} Tick it and Sweep deletes it${item.kind === 'project-cache' ? '.' : '; a rebuild is the cost.'}`
        : item.verdict === 'review'
          ? item.reason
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
          checked={covered || (can && ticked)}
          disabled={covered || !can}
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
                : can
                  ? 'Sweep runs, if you tick it'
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

/**
 * The files a worktree holds that no commit does, as `git status --porcelain --ignored` prints
 * them: uncommitted, then git-ignored (`!!`, #324).
 */
function Dirty({ item }: { item: SweepItem }) {
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const { dirtySample, ignoredSample } = item.evidence;
  const lines = [...list(dirtySample), ...list(ignoredSample).map((p) => `!! ${p}`)];
  if (lines.length === 0) return null;
  return (
    <pre className="sweep-dirty" aria-label="Files no commit holds">
      {lines.join('\n')}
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

/** The time of day alone, for a run that started today. */
function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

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
