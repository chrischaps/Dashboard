import type { RunResult } from '../../run.js';
import { parseGhOutput, type GhResponse } from './response.js';

/**
 * #268: two REST lists that move whenever something Signal shows moves, asked with the ETag each
 * last returned. A `304 Not Modified` costs nothing, so Signal can ask "did anything change?"
 * before it spends GraphQL points on a repo (docs/spikes/github-rate-limits-tickets/etag-probes.md).
 *   issues  the most recently updated issue or PR: an edit, comment, label, close or merge bumps it.
 *   runs    the five newest Actions runs: one starting, or changing status, changes the list.
 */
export const probePaths = (id: string): Record<ProbeName, string> => ({
  issues: `repos/${id}/issues?state=all&sort=updated&direction=desc&per_page=1`,
  runs: `repos/${id}/actions/runs?per_page=5`,
});

export type ProbeName = 'issues' | 'runs';

/** What one probe said. */
export type ProbeAnswer =
  /** 304: nothing on this list has changed since `etag`. */
  | { kind: 'same'; res: GhResponse }
  /** 200: the list is new, and this is the ETag to ask with next time (null if GitHub sent none). */
  | { kind: 'changed'; etag: string | null; res: GhResponse }
  /** Anything else: a network error, a 404, a limit. The caller polls rather than trust it. */
  | { kind: 'failed'; res: GhResponse; stderr: string };

/** Asks one list whether it moved since `etag`; with no ETag yet, it simply reads it. */
export async function probe(
  gh: (args: string[]) => Promise<RunResult>,
  path: string,
  etag: string | undefined,
): Promise<ProbeAnswer> {
  const result = await gh(['api', '-i', ...(etag ? ['-H', `If-None-Match: ${etag}`] : []), path]);
  const res = parseGhOutput(result.stdout);
  // gh exits 1 on a 304 ("gh: HTTP 304"): that's the answer we asked for, not a failure.
  if (res.status === 304 && etag) return { kind: 'same', res };
  if (res.status === 200 && result.exitCode === 0)
    // Kept as GitHub sent it on the 200: the 304 echoes it back strong (`"…"`) where the 200 sent
    // it weak (`W/"…"`), and the weak form is the one that matches.
    return { kind: 'changed', etag: res.headers['etag'] ?? null, res };
  return { kind: 'failed', res, stderr: result.stderr };
}
