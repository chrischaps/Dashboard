import { useEffect, useState } from 'react';
import { pullDetailPath, pullKey, type PullDetail } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';

export type PullState =
  | { status: 'loading'; detail: null }
  | { status: 'ok'; detail: PullDetail }
  | { status: 'error'; detail: null; error: string };

const LOADING: PullState = { status: 'loading', detail: null };

/**
 * The PR in focus, in full, fetched from signald when the pane opens (the snapshot keeps only
 * each PR's headline). It asks again when the snapshot says the PR changed: a comment, a push
 * (a new head, so a new diff), or its checks finishing. The old answer stays on screen until
 * the new one lands, so a check turning green doesn't blank the diff. A new `reload` asks again
 * at once: after PR focus acted on the PR (#80), whose cached detail signald has dropped.
 */
export function usePullDetail(projectId: string, pr: number, reload = 0): PullState {
  const key = pullKey(projectId, pr);
  const stamp = useSignal((s) => {
    const p = s.state.pulls[key];
    return p ? `${p.updatedAt}|${p.headSha}|${p.checks}` : '';
  });
  const [answer, setAnswer] = useState<{ key: string; state: PullState } | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    const settle = (state: PullState) =>
      setAnswer((was) =>
        // A failed refresh keeps the PR that's on screen.
        state.status === 'error' && was?.key === key && was.state.status === 'ok'
          ? was
          : { key, state },
      );
    signalFetch(pullDetailPath(projectId, pr), { signal: abort.signal })
      .then(async (res) => {
        if (res.ok) return settle({ status: 'ok', detail: (await res.json()) as PullDetail });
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
  }, [key, projectId, pr, stamp, reload]);

  return answer?.key === key ? answer.state : LOADING;
}
