import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { projectPath } from '../project/route';
import type { Decision } from './needs';

/**
 * Where Decide goes (#17): the decision's project, pulled forward on its Issues tab, with the
 * issue in focus over it. The Field stays mounted underneath, so closing the project lands
 * back where Decide was pressed.
 */
export const issueFocusPath = (decision: Decision): string =>
  projectPath(decision.issue.projectId, 'issues', { issue: decision.issue.n });

/** Decide's click: opens the decision in Issue focus. */
export function useOpenIssueFocus(): (decision: Decision) => void {
  const navigate = useNavigate();
  return useCallback((decision) => void navigate(issueFocusPath(decision)), [navigate]);
}
