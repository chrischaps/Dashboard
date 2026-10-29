import { projectPath } from '../project/route';

/**
 * Where a PR opens (#78): its project's Board with `?pr=N`, which PR focus (#79) reads.
 *
 * A shim until #87 lands: #79 owns the seam (`PR_PARAM`, `PrFocusSlot`) and exports the real
 * `prFocusPath` / `useOpenPrFocus` from `routes/project/pr/open.ts`. Once it merges, import
 * those instead and delete this file. It builds the same URL, so nothing else changes.
 */
export const prFocusPath = (projectId: string, n: number): string =>
  `${projectPath(projectId, 'board')}?pr=${n}`;
