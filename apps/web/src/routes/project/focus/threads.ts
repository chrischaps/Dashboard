import { useEffect, useState } from 'react';
import {
  issueKey,
  issueThreadsPath,
  type IssueThread,
  type IssueThreads,
  type Note,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';
import { notePath } from '../vault/links';

export type { IssueThread };

/**
 * Vault threads (DESIGN.md §6, "How Vault notes link to issues and projects"): the notes that
 * already know something about an issue, so deciding starts from what's been written.
 *
 *   direct   the note belongs to the issue's project (its title prefix matches an alias) and
 *            its title has `(#N)` or its body mentions `#N`. A strong link.
 *   keyword  an FTS match between distinctive words of the issue's title and the note's body
 *            ("faucet" for #557). Weak, and always labelled as such.
 *
 * signald works them out (#19, `apps/signald/src/vault/threads.ts`) and serves them from
 * `GET /api/issue-notes/<owner>/<repo>/<n>`. They aren't in the snapshot: keyword links need
 * the daemon's full-text index. Answers are kept per issue for the page's life, so focusing an
 * issue a second time paints its threads at once while a fresh answer is fetched behind them.
 */
export type ThreadsState =
  | { status: 'loading'; threads: null }
  | { status: 'ok'; threads: IssueThreads }
  | { status: 'error'; threads: null; error: string };

const LOADING: ThreadsState = { status: 'loading', threads: null };
const seen = new Map<string, IssueThreads>();

/**
 * An issue's threads, with the words searched for and how many of the project's notes are
 * cloud-only. Asks again when the issue's title changes (the keywords come from it) or a note
 * arrives or leaves.
 */
export function useIssueThreads(projectId: string, issue: number): ThreadsState {
  const key = issueKey(projectId, issue);
  const title = useSignal((s) => s.state.issues[key]?.title);
  const noteCount = useSignal((s) => Object.keys(s.state.notes).length);
  const [answer, setAnswer] = useState<{ key: string; state: ThreadsState } | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    const settle = (state: ThreadsState) => setAnswer({ key, state });
    const path = issueThreadsPath(projectId, issue);
    signalFetch(title ? `${path}?title=${encodeURIComponent(title)}` : path, {
      signal: abort.signal,
    })
      .then(async (res) => {
        if (!res.ok) return settle({ status: 'error', threads: null, error: await res.text() });
        const threads = (await res.json()) as IssueThreads;
        seen.set(key, threads);
        settle({ status: 'ok', threads });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted)
          settle({ status: 'error', threads: null, error: err.message || 'signald unreachable' });
      });
    return () => abort.abort();
  }, [key, projectId, issue, title, noteCount]);

  if (answer?.key === key) return answer.state;
  const cached = seen.get(key);
  return cached ? { status: 'ok', threads: cached } : LOADING;
}

/** The threads alone, direct first, then keyword ones by rank. */
export function useIssueNotes(projectId: string, issue: number): IssueThread[] {
  const state = useIssueThreads(projectId, issue);
  return state.status === 'ok' ? state.threads.threads : [];
}

export const VAULT_THREADS_LIVE = true;

/**
 * Where clicking a thread goes: the note in the Vault tab's preview (#20), which has its own
 * Open in Obsidian. A route inside Signal, so link to it with the router, not a plain href.
 */
export function noteHref(projectId: string, note: Note): string {
  return notePath(projectId, note.path);
}
