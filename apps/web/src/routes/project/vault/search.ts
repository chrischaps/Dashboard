import { useEffect, useState } from 'react';
import { VAULT_HIGHLIGHT, vaultSearchPath, type VaultSearchHit } from '@signal/shared';
import { signalFetch } from '../../../token';

/**
 * Searching the Vault (#20): FTS over every note's title and body, through signald
 * (`GET /api/vault/search`, token required). Words match in any order, the last one as a
 * prefix, so results come as you type; cloud-only notes match by title only.
 *
 * This module is the seam for the command bar (#25, M4), which searches everything from
 * Ctrl K. Reuse it rather than calling the route yourself:
 *   - `useVaultSearch(text, { projectId })` in a component: debounced, the stale answer stays
 *     up until the next lands, and a slow answer to an old query never overwrites a newer one.
 *   - `searchVault(text, options, signal)` anywhere else: one request, no debounce.
 *   - `snippetParts(hit.snippet)` to draw the snippet with its matches marked.
 *   - `notePath(projectId, hit.note.path)` (links.ts) to open a hit in the Vault tab.
 */
export interface VaultSearchOptions {
  /** Only this project's notes; omit for the whole Vault. */
  projectId?: string | null;
  /** At most this many hits (signald caps it at 200). Default 50. */
  limit?: number;
}

export async function searchVault(
  text: string,
  options: VaultSearchOptions = {},
  signal?: AbortSignal,
): Promise<VaultSearchHit[]> {
  if (!text.trim()) return [];
  const res = await signalFetch(vaultSearchPath(text, options), { signal });
  if (!res.ok) throw new Error(`signald answered ${res.status}`);
  return (await res.json()) as VaultSearchHit[];
}

export type VaultSearchState =
  | { status: 'idle'; hits: [] }
  | { status: 'searching' | 'ok'; hits: VaultSearchHit[] }
  | { status: 'error'; hits: VaultSearchHit[]; error: string };

const IDLE: VaultSearchState = { status: 'idle', hits: [] };

export function useVaultSearch(
  text: string,
  { projectId, limit, debounceMs = 140 }: VaultSearchOptions & { debounceMs?: number } = {},
): VaultSearchState {
  const query = text.trim();
  const [state, setState] = useState<{ key: string; state: VaultSearchState }>({
    key: '',
    state: IDLE,
  });
  const key = `${projectId ?? ''}\n${limit ?? ''}\n${query}`;

  useEffect(() => {
    if (!query) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      searchVault(query, { projectId, limit }, abort.signal)
        .then((hits) => setState({ key, state: { status: 'ok', hits } }))
        .catch((err: Error) => {
          if (abort.signal.aborted) return;
          setState((s) => ({
            key,
            state: {
              status: 'error',
              hits: s.state.hits,
              error: err.message || 'signald unreachable',
            },
          }));
        });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [key, query, projectId, limit, debounceMs]);

  if (!query) return IDLE;
  if (state.key === key) return state.state;
  // Typing: keep the last hits on screen, marked as searching.
  return { status: 'searching', hits: state.state.hits };
}

/** A snippet split at its `⟦ ⟧` marks: `[{ text, hit }]`, in order, marks removed. */
export function snippetParts(snippet: string): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  const { open, close } = VAULT_HIGHLIGHT;
  let rest = snippet;
  while (rest) {
    const a = rest.indexOf(open);
    if (a < 0) break;
    const b = rest.indexOf(close, a + open.length);
    if (b < 0) break;
    if (a > 0) out.push({ text: rest.slice(0, a), hit: false });
    out.push({ text: rest.slice(a + open.length, b), hit: true });
    rest = rest.slice(b + close.length);
  }
  if (rest) out.push({ text: rest, hit: false });
  return out;
}
