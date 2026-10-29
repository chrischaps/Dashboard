import { useEffect, useMemo, useState } from 'react';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';
import { Pane } from '../../../ui/Pane';
import { emptyWords, useFreshness } from '../../../ui/Freshness';
import { age } from '../../field/model';
import { daysSince, formatBytes } from '../sessions/model';
import { Empty, IssueCell, State, Table, useNow } from '../sessions/parts';
import { worktreesView } from './model';

/**
 * Worktrees (#16, DESIGN.md §4): every checkout of this project, with the work that exists
 * only there (uncommitted changes, commits the default branch lacks), its issue's state and
 * what it costs on disk. Opening the tab asks signald's disk worker for sizes it doesn't have
 * fresh; they fill in as each walk finishes.
 */
export function WorktreesTab({ projectId }: { projectId: string }) {
  const state = useSignal((s) => s.state);
  const now = useNow();
  const view = useMemo(() => worktreesView(state, projectId), [state, projectId]);
  // The project whose size request failed, if any; until then the empty sizes are on their way.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const failed = failedFor === projectId;

  useEffect(() => {
    let alive = true;
    signalFetch('/api/worktrees/sizes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId }),
    })
      .then((res) => alive && setFailedFor(res.ok ? null : projectId))
      .catch(() => alive && setFailedFor(projectId));
    return () => {
      alive = false;
    };
  }, [projectId]);

  const total = view.rows.length;
  const meta = [
    view.dirty > 0 && `◆ ${view.dirty} dirty`,
    view.unmerged > 0 && `${view.unmerged} unmerged`,
    view.measured > 0 &&
      `${formatBytes(view.measuredBytes)}${view.measured < total ? ` in ${view.measured} of ${total}` : ''}`,
    failed && 'sizes unavailable',
  ]
    .filter(Boolean)
    .join(' · ');
  const pendingSize = failed ? '—' : 'measuring…';
  const fresh = useFreshness(['registry']);

  return (
    <Pane title="Worktrees" meta={meta || 'all clean'} count={total} countLabel="worktrees">
      {total === 0 ? (
        <Empty>
          {emptyWords(fresh, "The registry hasn't listed any checkouts of this project yet.")}
        </Empty>
      ) : (
        <Table
          label="Worktrees"
          head={['Worktree', 'Branch', 'Dirty', 'Unmerged', 'Issue', 'Size', 'Touched']}
        >
          {view.rows.map(({ worktree: w, name, main, issue, sessions, flag }) => (
            <tr key={w.path} data-flag={flag ?? undefined}>
              <td className="ptable-main ptable-path" title={w.path}>
                {name}
                {main && <span className="pnote">main checkout</span>}
                {sessions > 0 && (
                  <span className="pnote" data-tone="live">
                    ● {sessions} {sessions === 1 ? 'session' : 'sessions'}
                  </span>
                )}
              </td>
              <td className="ptable-path">
                {w.branch ?? <span className="label">detached</span>}
                {w.onDefault && <span className="pnote">default</span>}
              </td>
              <td className="ptable-num">
                {w.dirtyCount > 0 ? (
                  <State glyph="◆" tone="attention">
                    {w.dirtyCount} dirty
                  </State>
                ) : (
                  <State tone="muted">clean</State>
                )}
              </td>
              <td className="ptable-num">
                {w.unmergedCount > 0 ? (
                  <State glyph="↑" tone="signal">
                    {w.unmergedCount}
                  </State>
                ) : (
                  <State tone="muted">0</State>
                )}
              </td>
              <td>{main ? <span className="label">—</span> : <IssueCell issue={issue} />}</td>
              <td className="ptable-num">
                {w.sizeBytes !== null ? (
                  formatBytes(w.sizeBytes)
                ) : (
                  <span className="label">{pendingSize}</span>
                )}
              </td>
              <td className="ptable-num">{w.mtime ? age(daysSince(w.mtime, now)) : '—'}</td>
            </tr>
          ))}
        </Table>
      )}
    </Pane>
  );
}
