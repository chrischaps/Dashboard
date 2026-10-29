import { useMemo } from 'react';
import { SessionActionsSlot } from '../../../actions/seams';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { emptyWords, useFreshness } from '../../../ui/Freshness';
import { age } from '../../field/model';
import { daysSince, formatBytes, SESSION_STATUS, sessionsView } from './model';
import { Empty, IssueCell, State, Table, useNow } from './parts';

/**
 * Sessions (#16, DESIGN.md §4): the Claude sessions running for this project, what each holds
 * in memory, and where its issue stands. An idle session on a closed issue is marked, since
 * that RAM is what Sweep (§9) would give back.
 */
export function SessionsTab({ projectId }: { projectId: string }) {
  const state = useSignal((s) => s.state);
  const now = useNow();
  const view = useMemo(() => sessionsView(state, projectId), [state, projectId]);
  const fresh = useFreshness(['sessions']);
  const meta = [
    `${formatBytes(view.rssBytes)} held`,
    view.stale > 0 && `${view.stale} idle on closed issues · ${formatBytes(view.staleBytes)}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Pane title="Sessions" meta={meta} count={view.rows.length} countLabel="sessions">
      {view.rows.length === 0 ? (
        <Empty>
          {emptyWords(fresh, "No Claude sessions are running in this project's folders.")}
        </Empty>
      ) : (
        <Table
          label="Claude sessions"
          head={['State', 'Session', 'Issue', 'Memory', 'Started', 'Where', 'Act']}
        >
          {view.rows.map(({ session: s, issue, where, stale }) => {
            const st = SESSION_STATUS[s.status];
            return (
              <tr key={s.sessionId} data-flag={stale ? 'stale' : undefined}>
                <td>
                  <State glyph={st.glyph} tone={st.tone}>
                    {s.status}
                  </State>
                </td>
                <td className="ptable-main" title={s.sessionId}>
                  {s.name || <span className="label">unnamed</span>}
                  {stale && <span className="pnote">idle on a closed issue</span>}
                </td>
                <td>
                  <IssueCell issue={issue} />
                </td>
                <td className="ptable-num">{s.rssBytes > 0 ? formatBytes(s.rssBytes) : '—'}</td>
                <td className="ptable-num">{age(daysSince(s.startedAt, now))}</td>
                <td className="ptable-path" title={s.cwd}>
                  {where}
                </td>
                <td>
                  {/* M4 (#23 fills): Attach, Stop, Remove. */}
                  <SessionActionsSlot session={s} projectId={projectId} />
                </td>
              </tr>
            );
          })}
        </Table>
      )}
    </Pane>
  );
}
