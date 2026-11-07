import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import { issueKey, pausedOf, pausedRuns, queuedText, type EpicPause } from '@signal/shared';
import { useSlots } from '../../../actions/launch/budget';
import { ReleaseClaim } from '../../../actions/claims/ReleaseClaim';
import { CloseMerged } from '../../../actions/launch/CloseMerged';
import { PausedActions } from '../../../actions/launch/PausedActions';
import { QueueMoves } from '../../../actions/launch/QueueMoves';
import { StallActions } from '../../../actions/launch/StallActions';
import {
  failedText,
  heldText,
  offBaseHint,
  offBaseText,
  stallHint,
  stallText,
  waitingText,
} from '../../field/epicRuns';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { waited, type Decision } from '../../field/needs';
import { useIssueDetail } from '../focus/useIssueDetail';
import { prFocusPath } from '../pr/open';
import { blocker, checksLabel, mergeLabel, sizeLabel, type PullStatus } from '../../field/pulls';
import { projectPath } from '../route';
import { ClaimsKitNote } from './ClaimsKit';
import { board, type WorkingCard } from './lanes';
import './Board.css';

/**
 * `queued`: a launch waiting for a slot (#133), at the foot of Working. Under it, `asleep`: a
 * session Chris paused to free its slot (#153), then `blocked`: an epic run waiting on a merge,
 * and `paused`: one held behind a failure (#167).
 */
type Tone =
  | 'live'
  | 'idle'
  | 'signal'
  | 'review'
  | 'landed'
  | 'attention'
  | 'queued'
  | 'asleep'
  | 'blocked'
  | 'paused';

/**
 * The Board tab (#14): six lanes side by side, Working · Idle · Claimed · Review · Landed
 * today · Decide. Every card that names an issue opens Issue focus over the Board; a Review
 * card opens PR focus (#79, `?pr=N`).
 */
export function Board({ projectId }: { projectId: string }) {
  const state = useSignal((s) => s.state);
  const [now, setNow] = useState(() => Date.now());
  const lanes = useMemo(() => board(state, projectId, now), [state, projectId, now]);

  // "Today" and the ages move with the clock, not only with events.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // #133: this project's launches waiting for a slot, each with its place in the whole queue.
  const slots = useSlots();
  const queued = slots.queue.filter((q) => q.run.projectId === projectId);
  // #153: this project's paused sessions, longest paused first. They hold no slot.
  const asleep = useMemo(
    () => pausedRuns(Object.values(state.runs)).filter((r) => r.projectId === projectId),
    [state.runs, projectId],
  );
  const issueTitle = (n: number) => state.issues[issueKey(projectId, n)]?.title;
  // #209: a stale claim can be released here only where the claim is its own branch; Soba's
  // (`issue-branch`) is its work, so its card has no Release.
  const releasable = state.projects[projectId]?.claimStyle !== 'issue-branch';

  const focus = (n: number) => projectPath(projectId, 'board', { issue: n });
  const waiting = lanes.working.filter((c) => c.session.status === 'waiting').length;
  const stale = lanes.claimed.filter((c) => c.stale).length;
  const lingering = lanes.landed.reduce((sum, c) => sum + c.lingering.length, 0);
  const paused = lanes.blocked.filter((b) => b.paused).length;
  const held = lanes.blocked.length - paused;

  const sessionCard = ({ session, issue, unclaimed, closeout }: WorkingCard) => (
    <Card
      key={session.sessionId}
      tone={session.status === 'idle' ? 'idle' : 'live'}
      n={session.issueN}
      to={session.issueN != null ? focus(session.issueN) : undefined}
      title={issue?.title ?? session.name}
      note={
        <>
          {glyph(session.status)} {session.status} · {session.kind}
          {unclaimed && (
            <span
              className="board-unclaimed"
              title={`No claim/issue-${session.issueN} branch on origin`}
            >
              {' '}
              · ⚑ unclaimed
            </span>
          )}
          {closeout && <CloseOut />}
        </>
      }
      flagged={unclaimed}
    />
  );
  const prFocus = (n: number) => prFocusPath(projectId, n);
  const ready = lanes.review.filter((c) => c.status === 'ready').length;
  const fix = lanes.review.filter((c) => c.status === 'fix').length;
  const back = lanes.review.filter((c) => c.status === 'changes').length;

  return (
    <div className="board">
      <Lane
        title="working"
        tone="live"
        count={lanes.working.length}
        meta={[
          waiting ? `${waiting} waiting on you` : 'sessions in flight',
          queued.length > 0 && `${queued.length} queued`,
          asleep.length > 0 && `${asleep.length} paused by you`,
          held > 0 && `${held} waiting on a merge`,
          paused > 0 && `${paused} paused`,
        ]
          .filter(Boolean)
          .join(' · ')}
        empty="nothing in flight"
      >
        {lanes.working.map(sessionCard)}
        {queued.map(({ run, place, position }) => (
          <Card
            key={run.id}
            tone="queued"
            n={run.issueN}
            to={run.issueN != null ? focus(run.issueN) : undefined}
            title={(run.issueN != null && issueTitle(run.issueN)) || place.name}
            note={
              <>
                {place.resume ? '↻' : '⧗'} {queuedText(position, slots.queue.length)} ·{' '}
                {place.resume ? 'resumes when a slot frees' : 'waiting for a slot'}
                {slots.budget !== null && ` · ${slots.used} / ${slots.budget} slots`}
              </>
            }
            actions={
              <QueueMoves
                runId={run.id}
                name={place.name}
                position={position}
                of={slots.queue.length}
              />
            }
          />
        ))}
        {asleep.map((run) => {
          const pause = pausedOf(run)!;
          return (
            <Card
              key={run.id}
              tone="asleep"
              n={run.issueN}
              to={run.issueN != null ? focus(run.issueN) : undefined}
              title={(run.issueN != null && issueTitle(run.issueN)) || pause.name}
              note={
                <>
                  ‖ paused {ago(now - Date.parse(pause.at))} · holds no slot
                  {pause.error && <span className="board-asleep-error"> · {pause.error}</span>}
                </>
              }
              hint={`Stopped between turns; its conversation and worktree are kept${pause.worktree ? ` (${pause.worktree})` : ''}`}
              actions={<PausedActions runId={run.id} name={pause.name} />}
            />
          );
        })}
        {lanes.blocked.map((b) => (
          <Card
            key={b.key}
            tone={b.paused ? 'paused' : 'blocked'}
            n={b.n}
            to={focus(b.hold.closeOut ? b.hold.epic : b.n)}
            title={b.title}
            note={
              <>
                {b.paused ? '⏸' : b.stalled ? '⟲' : '⧖'} {waitingText(b)}
                {b.hold.closeOut ? ' · ◈ close-out' : ` · epic #${b.hold.epic}`}
              </>
            }
            hint={
              b.paused
                ? pausedHint(b.paused)
                : b.stalled
                  ? 'A dependency cycle: none of it can start until a Depends on line or a blocked-by relation on GitHub breaks it'
                  : 'Takes no slot until a merge releases it'
            }
          />
        ))}
      </Lane>

      <Lane
        title="idle"
        tone="idle"
        count={lanes.idle.length}
        meta="live, sitting still"
        empty="no idle sessions"
      >
        {lanes.idle.map(sessionCard)}
      </Lane>

      <Lane
        title="claimed"
        tone="signal"
        count={lanes.claimed.length}
        meta={stale ? `${stale} past 24h` : 'no session here'}
        empty="every claim has a session"
        notice={<ClaimsKitNote projectId={projectId} />}
      >
        {lanes.claimed.map(({ issue, stale, closeout }) => (
          <Card
            key={issue.n}
            tone="signal"
            n={issue.n}
            to={focus(issue.n)}
            title={issue.title}
            note={
              <>
                <span className="board-elsewhere">◇ held elsewhere</span>
                {issue.claimedAt && (
                  <span className={stale ? 'board-stale' : undefined}>
                    {' '}
                    · {ago(now - Date.parse(issue.claimedAt))}
                    {stale && ' · stale'}
                  </span>
                )}
                {issue.state === 'closed' && ' · closed'}
                {asleep.some((r) => r.issueN === issue.n) && (
                  <span className="board-asleep-claim"> · ‖ paused here, claim kept</span>
                )}
                {closeout && <CloseOut />}
              </>
            }
            hint={issue.claimedBy ?? undefined}
            actions={
              stale && releasable ? <ReleaseClaim projectId={projectId} n={issue.n} /> : undefined
            }
          />
        ))}
      </Lane>

      <Lane
        title="review"
        tone="review"
        count={lanes.review.length}
        meta={
          lanes.review.length
            ? [
                `${ready} ready`,
                fix ? `${fix} need a fix` : null,
                back ? `${back} with the agent` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : 'open PRs'
        }
        empty="no open PRs"
      >
        {lanes.review.map(({ pr, status, issue, session, offBase }) => {
          const checks = checksLabel(pr);
          const merge = mergeLabel(pr);
          const why = blocker(pr);
          return (
            <Card
              key={pr.n}
              tone="review"
              status={status}
              flagged={offBase != null}
              n={pr.n}
              to={prFocus(pr.n)}
              title={pr.title}
              note={
                <>
                  <span className="board-pr-status" data-status={status}>
                    {STATUS_GLYPH[status]} {why ?? 'ready'}
                  </span>
                  {pr.issueN != null && (
                    <span className="board-pr-issue">
                      {' '}
                      · #{pr.issueN}
                      {issue?.state === 'closed' ? ' closed' : ''}
                    </span>
                  )}
                  {session && <span className="board-here"> · ● {session.status}</span>}
                  {offBase && (
                    <span className="board-off-base">
                      <br />◆ {offBaseText(offBase)}
                    </span>
                  )}
                </>
              }
              facts={
                <>
                  <span data-tone={checks.tone}>{checks.text}</span>
                  <span data-tone={merge.tone}>{merge.text}</span>
                  <span>{sizeLabel(pr)}</span>
                </>
              }
              hint={
                offBase
                  ? `${pr.headRef} → ${pr.baseRef} · ${offBaseHint(offBase, pr.n)}`
                  : `${pr.headRef} → ${pr.baseRef}`
              }
            />
          );
        })}
      </Lane>

      <Lane
        title="landed today"
        tone="landed"
        count={lanes.landed.length}
        meta={lingering ? `${lingering} still open` : 'closed or merged since midnight'}
        empty="nothing landed yet today"
      >
        {lanes.landed.map(({ issue, pr, closedAt, earlier, lingering, held }) => (
          <Card
            key={issue ? `i${issue.n}` : `p${pr!.n}`}
            tone={held ? 'attention' : 'landed'}
            n={issue?.n ?? pr!.n}
            to={issue ? focus(issue.n) : prFocus(pr!.n)}
            title={issue?.title ?? pr!.title}
            note={
              <>
                ✓ {earlier ? day(closedAt) : clock(closedAt)}
                {pr && (issue ? ` · ⤵ PR #${pr.n} merged` : ' · ⤵ PR merged')}
                {lingering.length > 0 && (
                  <span className="board-lingering">
                    {' '}
                    · ○ {lingering.length === 1 ? 'session' : `${lingering.length} sessions`} still
                    open · {gb(lingering.reduce((sum, s) => sum + s.rssBytes, 0))}
                  </span>
                )}
                {held && (
                  <span className="board-held">
                    {' '}
                    · ◆ {pr ? 'merged' : 'closed'}, claim still held
                  </span>
                )}
              </>
            }
            hint={
              [
                held &&
                  `claim/issue-${held.n} is still held by ${held.by}: its session, or scripts/issue.sh land, releases it`,
                lingering.length > 0 &&
                  `Done, but still open: ${lingering.map((s) => s.name).join(', ')}`,
              ]
                .filter(Boolean)
                .join(' · ') || undefined
            }
          />
        ))}
      </Lane>

      <Lane
        title="decide"
        tone="attention"
        count={lanes.decide.length + lanes.stalls.length}
        meta={lanes.stalls.length ? 'needs-decision · stalled epic runs' : 'needs-decision'}
        empty="nothing to decide"
      >
        {lanes.decide.map((d) => (
          <DecideCard key={d.key} decision={d} projectId={projectId} to={focus(d.issue.n)} />
        ))}
        {lanes.stalls.map((s) => {
          // One sub-issue: the card is that sub-issue. Several (#202): the epic, naming them all.
          const one = s.by.length === 1 ? s.by[0]! : null;
          return (
            <Card
              key={s.key}
              tone="attention"
              n={one ? one.n : s.epic.n}
              to={focus(s.epic.n)}
              title={one ? (one.title ?? `#${one.n}`) : (s.epic.title ?? `epic #${s.epic.n}`)}
              note={
                <>
                  {s.merged.length === s.by.length ? '⤳' : '✗'} {stallText(s)} · {heldText(s.held)}
                </>
              }
              hint={stallHint(s)}
              actions={
                <>
                  <StallActions projectId={s.projectId} epic={s.epic.n} causes={s.by} />
                  {s.merged.map((m) => (
                    <CloseMerged key={m.by} projectId={s.projectId} n={m.by} merged={m} />
                  ))}
                </>
              }
            />
          );
        })}
      </Lane>
    </div>
  );
}

/**
 * A decision, and whether a memo has been drafted for it (#68). The memo lives in a comment, so
 * each card asks signald for its issue in full, as Issue focus does: one point each, cached
 * until the issue changes. Until the answer comes, or if it can't, the card says only how long
 * it has waited.
 */
function DecideCard({
  decision,
  projectId,
  to,
}: {
  decision: Decision;
  projectId: string;
  to: string;
}) {
  const { detail } = useIssueDetail(projectId, decision.issue.n);
  const memo = detail?.memo ?? null;
  return (
    <Card
      tone="attention"
      n={decision.issue.n}
      to={memo ? `${to}#memo` : to}
      title={decision.issue.title}
      note={
        <>
          ◆ waiting {waited(decision.days)}
          {memo && <span className="board-memo"> · ✎ memo drafted</span>}
        </>
      }
      hint={memo ? 'Open Issue focus: the decision memo is at the top' : undefined}
    />
  );
}

/**
 * A paused blocked card's hint: what holds it, and how each is answered. Failures are relaunched
 * or fixed by hand (#167); a merge off default is closed once its base will reach the default
 * (#199). Every one is said (#202).
 */
function pausedHint(paused: readonly EpicPause[]): string {
  const ended = paused.filter((p) => p.status !== 'merged');
  const ways = [
    ...(ended.length
      ? [
          `${failedText(ended)}: relaunch ${ended.length > 1 ? 'them' : 'it'}, or merge a fix by hand`,
        ]
      : []),
    ...paused.flatMap((p) =>
      p.status === 'merged'
        ? [
            `#${p.by} merged into ${p.base}, so GitHub left it open: close it once ${p.base} will reach ${p.defaultRef}`,
          ]
        : [],
    ),
  ];
  return `${ways.join('; ')}, and this branch carries on`;
}

/**
 * On a card for an epic whose sub-issues are all closed (#134). Its work has landed, but the
 * epic's own Done-when still wants one end-to-end pass (the close-epic skill) before it closes.
 */
function CloseOut() {
  return (
    <span
      className="board-closeout"
      title="Every sub-issue is closed. Check the epic's Done-when end to end, then close it: /close-epic"
    >
      {' '}
      · ◈ ready to close out
    </span>
  );
}

function Lane({
  title,
  tone,
  count,
  meta,
  empty,
  notice,
  children,
}: {
  title: string;
  tone: Tone;
  count: number;
  meta: string;
  empty: string;
  /** Above the cards: something about the lane as a whole (the claims kit, #216). */
  notice?: ReactNode;
  children: ReactNode[];
}) {
  return (
    <Pane
      title={title}
      meta={meta}
      count={count}
      countLabel={count === 1 ? 'card' : 'cards'}
      tone={tone === 'attention' && count > 0 ? 'attention' : 'signal'}
      className="board-lane"
      style={{ '--lane': `var(--board-${tone})` } as CSSProperties}
    >
      {notice}
      {children.length > 0 ? (
        <ol className="board-cards" aria-label={title}>
          {children}
        </ol>
      ) : (
        <span className="board-empty label">{empty}</span>
      )}
    </Pane>
  );
}

function Card({
  tone,
  status,
  n,
  to,
  title,
  note,
  facts,
  hint,
  flagged,
  actions,
}: {
  tone: Tone;
  /** A Review card's state, which colours its edge. */
  status?: PullStatus;
  n: number | null;
  to?: string;
  title: string;
  note: ReactNode;
  /** A second, smaller line: a PR's checks, mergeability and size. */
  facts?: ReactNode;
  hint?: string;
  flagged?: boolean;
  /** Controls beside the card, outside its link: a queued run's moves, a paused one's resume. */
  actions?: ReactNode;
}) {
  const body = (
    <>
      <span className="board-card-head">
        {n != null && <span className="board-n">#{n}</span>}
        <span className="board-card-title">{title}</span>
      </span>
      <span className="board-card-note">{note}</span>
      {facts && <span className="board-card-facts">{facts}</span>}
    </>
  );
  return (
    <li
      className="board-card"
      data-tone={tone}
      data-status={status}
      data-flagged={flagged || undefined}
      title={hint}
    >
      {to ? (
        <Link className="board-card-body" to={to} replace>
          {body}
        </Link>
      ) : (
        <span className="board-card-body">{body}</span>
      )}
      {actions && <span className="board-card-actions">{actions}</span>}
    </li>
  );
}

const STATUS_GLYPH: Record<PullStatus, string> = {
  ready: '◆',
  fix: '✗',
  changes: '↺',
  running: '◌',
  draft: '○',
};

const glyph = (status: string) => (status === 'working' ? '●' : status === 'waiting' ? '◆' : '○');

/** "4m", "3h", "2d": how long a claim has been held. */
function ago(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** "Oct 28": the day an earlier landing closed. */
const day = (iso: string) =>
  new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

/** "1.2 GB", "640 MB": what a lingering session holds. */
const gb = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;

/** Local time of day, 24-hour: "14:05". */
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
