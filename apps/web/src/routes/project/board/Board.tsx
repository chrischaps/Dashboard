import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { waited } from '../../field/needs';
import { projectPath } from '../route';
import { board, type WorkingCard } from './lanes';
import './Board.css';

type Tone = 'live' | 'idle' | 'signal' | 'landed' | 'attention';

/**
 * The Board tab (#14): five lanes side by side, Working · Idle · Claimed · Landed today · Decide.
 * Every card that names an issue opens Issue focus over the Board.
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

  const focus = (n: number) => projectPath(projectId, 'board', { issue: n });
  const waiting = lanes.working.filter((c) => c.session.status === 'waiting').length;
  const stale = lanes.claimed.filter((c) => c.stale).length;
  const lingering = lanes.landed.reduce((sum, c) => sum + c.lingering.length, 0);

  const sessionCard = ({ session, issue, unclaimed }: WorkingCard) => (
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
        </>
      }
      flagged={unclaimed}
    />
  );

  return (
    <div className="board">
      <Lane
        title="working"
        tone="live"
        count={lanes.working.length}
        meta={waiting ? `${waiting} waiting on you` : 'sessions in flight'}
        empty="nothing in flight"
      >
        {lanes.working.map(sessionCard)}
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
      >
        {lanes.claimed.map(({ issue, stale }) => (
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
              </>
            }
            hint={issue.claimedBy ?? undefined}
          />
        ))}
      </Lane>

      <Lane
        title="landed today"
        tone="landed"
        count={lanes.landed.length}
        meta={lingering ? `${lingering} still open` : 'closed since midnight'}
        empty="nothing closed yet today"
      >
        {lanes.landed.map(({ issue, closedAt, earlier, lingering }) => (
          <Card
            key={issue.n}
            tone="landed"
            n={issue.n}
            to={focus(issue.n)}
            title={issue.title}
            note={
              <>
                ✓ {earlier ? day(closedAt) : clock(closedAt)}
                {lingering.length > 0 && (
                  <span className="board-lingering">
                    {' '}
                    · ○ {lingering.length === 1 ? 'session' : `${lingering.length} sessions`} still
                    open · {gb(lingering.reduce((sum, s) => sum + s.rssBytes, 0))}
                  </span>
                )}
              </>
            }
            hint={
              lingering.length > 0
                ? `Done, but still open: ${lingering.map((s) => s.name).join(', ')}`
                : undefined
            }
          />
        ))}
      </Lane>

      <Lane
        title="decide"
        tone="attention"
        count={lanes.decide.length}
        meta="needs-decision"
        empty="nothing to decide"
      >
        {lanes.decide.map((d) => (
          <Card
            key={d.key}
            tone="attention"
            n={d.issue.n}
            to={focus(d.issue.n)}
            title={d.issue.title}
            note={`◆ waiting ${waited(d.days)}`}
          />
        ))}
      </Lane>
    </div>
  );
}

function Lane({
  title,
  tone,
  count,
  meta,
  empty,
  children,
}: {
  title: string;
  tone: Tone;
  count: number;
  meta: string;
  empty: string;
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
  n,
  to,
  title,
  note,
  hint,
  flagged,
}: {
  tone: Tone;
  n: number | null;
  to?: string;
  title: string;
  note: ReactNode;
  hint?: string;
  flagged?: boolean;
}) {
  const body = (
    <>
      <span className="board-card-head">
        {n != null && <span className="board-n">#{n}</span>}
        <span className="board-card-title">{title}</span>
      </span>
      <span className="board-card-note">{note}</span>
    </>
  );
  return (
    <li className="board-card" data-tone={tone} data-flagged={flagged || undefined} title={hint}>
      {to ? (
        <Link className="board-card-body" to={to} replace>
          {body}
        </Link>
      ) : (
        <span className="board-card-body">{body}</span>
      )}
    </li>
  );
}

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
