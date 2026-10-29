import { useMemo } from 'react';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { emptyWords, useFreshness } from '../../../ui/Freshness';
import { age, webUrl } from '../../field/model';
import { daysSince } from '../sessions/model';
import { Empty, State, Table, useNow } from '../sessions/parts';
import { ciRows, formatDuration } from './model';

/**
 * CI (#16, DESIGN.md §4): the last GitHub Actions runs on the default branch, as the GitHub
 * collector (#7) keeps them. Each run links to its page.
 */
export function CiTab({ projectId }: { projectId: string }) {
  const state = useSignal((s) => s.state);
  const remote = useSignal((s) => s.state.projects[projectId]?.remote ?? null);
  const now = useNow();
  const rows = useMemo(() => ciRows(state, projectId), [state, projectId]);
  const repo = webUrl(remote);
  const failing = rows.filter((r) => r.tone === 'attention').length;
  const fresh = useFreshness(['github']);

  return (
    <Pane
      title="CI"
      meta={
        rows.length > 0
          ? `latest runs on the default branch${failing ? ` · ✗ ${failing} failed` : ''}`
          : undefined
      }
      count={rows.length}
      countLabel="runs"
      tone={rows[0]?.tone === 'attention' ? 'attention' : 'signal'}
    >
      {rows.length === 0 ? (
        <Empty>
          {repo
            ? emptyWords(fresh, 'No workflow runs on the default branch.')
            : 'This project has no GitHub remote, so it has no CI runs to show.'}
          {repo && (
            <>
              {' '}
              <a href={`${repo}/actions`} target="_blank" rel="noreferrer">
                actions ↗
              </a>
            </>
          )}
        </Empty>
      ) : (
        <>
          <Table label="CI runs" head={['Result', 'Workflow', 'Run', 'Commit', 'When', 'Took']}>
            {rows.map(({ run, glyph, text, tone, durationMs }) => (
              <tr key={run.id} data-flag={tone === 'attention' ? 'dirty' : undefined}>
                <td>
                  <State glyph={glyph} tone={tone}>
                    {text}
                  </State>
                </td>
                <td className="ptable-main">{run.workflow}</td>
                <td className="ptable-num">
                  <a href={run.url} target="_blank" rel="noreferrer">
                    #{run.runNumber} ↗
                  </a>
                </td>
                <td className="ptable-path">
                  {repo ? (
                    <a href={`${repo}/commit/${run.sha}`} target="_blank" rel="noreferrer">
                      {run.sha.slice(0, 7)}
                    </a>
                  ) : (
                    run.sha.slice(0, 7)
                  )}
                </td>
                <td className="ptable-num" title={run.createdAt}>
                  {age(daysSince(run.createdAt, now))}
                </td>
                <td className="ptable-num">{formatDuration(durationMs)}</td>
              </tr>
            ))}
          </Table>
          {repo && (
            <a
              className="label ptable-more"
              href={`${repo}/actions`}
              target="_blank"
              rel="noreferrer"
            >
              every run on github ↗
            </a>
          )}
        </>
      )}
    </Pane>
  );
}
