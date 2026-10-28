import { useEffect, useState } from 'react';
import { vaultNotePath, type VaultNoteAnswer } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';

export type NoteState =
  | { status: 'loading'; answer: VaultNoteAnswer | null }
  | { status: 'ok'; answer: VaultNoteAnswer }
  | { status: 'error'; answer: null; error: string };

/**
 * One note for the preview, from signald (`GET /api/vault/note`): bodies aren't in the
 * snapshot. It asks again when the snapshot says the note was saved (its `mtime` moved), so an
 * edit in Obsidian shows up while it's open. A cloud-only note answers `cloud-only` with no
 * body; signald never reads its file to answer, so looking at it here downloads nothing.
 */
export function useNote(path: string | null): NoteState {
  const mtime = useSignal((s) => (path ? s.state.notes[path]?.mtime : undefined));
  const [answer, setAnswer] = useState<{ path: string; state: NoteState } | null>(null);

  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    const settle = (state: NoteState) => setAnswer({ path, state });
    signalFetch(vaultNotePath(path), { signal: abort.signal })
      .then(async (res) => {
        if (res.ok) return settle({ status: 'ok', answer: (await res.json()) as VaultNoteAnswer });
        const why = res.headers.get('content-type')?.includes('json')
          ? ((await res.json()) as { error?: string }).error
          : await res.text();
        settle({ status: 'error', answer: null, error: why || `signald answered ${res.status}` });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted)
          settle({ status: 'error', answer: null, error: err.message || 'signald unreachable' });
      });
    return () => abort.abort();
  }, [path, mtime]);

  if (!path) return { status: 'loading', answer: null };
  if (answer?.path === path) return answer.state;
  return { status: 'loading', answer: null };
}
