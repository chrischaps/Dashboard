import { useEffect, useState } from 'react';
import { issueDetailPath, issueKey, type IssueDetail } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';

export type DetailState =
  | { status: 'loading'; detail: null }
  | { status: 'ok'; detail: IssueDetail }
  | { status: 'error'; detail: null; error: string };

const LOADING: DetailState = { status: 'loading', detail: null };

/**
 * The focused issue's body and comment count, fetched from signald when the issue is focused
 * (bodies aren't in the snapshot; see `collectors/github/issue.ts`). It asks again when the
 * snapshot says the issue changed, which is how a new comment shows up while it's open; the
 * old answer stays on screen until the new one lands.
 */
export function useIssueDetail(projectId: string, issue: number): DetailState {
  const key = issueKey(projectId, issue);
  const updatedAt = useSignal((s) => s.state.issues[key]?.updatedAt);
  const [answer, setAnswer] = useState<{ key: string; state: DetailState } | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    const settle = (state: DetailState) => setAnswer({ key, state });
    signalFetch(issueDetailPath(projectId, issue), { signal: abort.signal })
      .then(async (res) => {
        if (res.ok) return settle({ status: 'ok', detail: (await res.json()) as IssueDetail });
        const why = res.headers.get('content-type')?.includes('json')
          ? ((await res.json()) as { error?: string }).error
          : await res.text();
        settle({ status: 'error', detail: null, error: why || `signald answered ${res.status}` });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted)
          settle({ status: 'error', detail: null, error: err.message || 'signald unreachable' });
      });
    return () => abort.abort();
  }, [key, projectId, issue, updatedAt]);

  return answer?.key === key ? answer.state : LOADING;
}
