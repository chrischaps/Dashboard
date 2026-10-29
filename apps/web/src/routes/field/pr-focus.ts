import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { projectPath } from '../project/route';

/**
 * Where a PR opens (#78): its project, pulled forward on the Board, with the PR in PR focus
 * (#79, `PrFocusSlot` in project/seams.tsx) over it. Like Decide, the Field stays mounted
 * underneath, so closing lands back where the PR was picked.
 */
export const prFocusPath = (projectId: string, n: number): string =>
  projectPath(projectId, 'board', { pr: n });

/** A ready PR's click: opens it in PR focus. */
export function useOpenPrFocus(): (projectId: string, n: number) => void {
  const navigate = useNavigate();
  return useCallback((projectId, n) => void navigate(prFocusPath(projectId, n)), [navigate]);
}
