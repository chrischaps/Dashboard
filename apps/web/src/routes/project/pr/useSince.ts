import { useEffect, useState } from 'react';
import { pullSincePath, type PullSince } from '@signal/shared';
import { signalFetch } from '../../../token';

export type SinceState =
  | { status: 'idle' | 'loading'; since: null }
  | { status: 'ok'; since: PullSince }
  | { status: 'error'; since: null; error: string };

/**
 * What the agent pushed after a review (#81): the compare from the reviewed commit to the head,
 * asked for only while PR focus shows it. A new head asks again.
 */
export function useSince(
  projectId: string,
  pr: number,
  from: string | null,
  head: string | null,
): SinceState {
  const key = from && head ? `${projectId}#${pr}@${from}...${head}` : null;
  const [answer, setAnswer] = useState<{ key: string; state: SinceState } | null>(null);

  useEffect(() => {
    if (!key || !from) return;
    const abort = new AbortController();
    signalFetch(pullSincePath(projectId, pr, from), { signal: abort.signal })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as PullSince & { error?: string };
        setAnswer({
          key,
          state: res.ok
            ? { status: 'ok', since: json }
            : {
                status: 'error',
                since: null,
                error: json.error ?? `signald answered ${res.status}`,
              },
        });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted)
          setAnswer({ key, state: { status: 'error', since: null, error: err.message } });
      });
    return () => abort.abort();
  }, [key, projectId, pr, from]);

  if (!key) return { status: 'idle', since: null };
  return answer?.key === key ? answer.state : { status: 'loading', since: null };
}
