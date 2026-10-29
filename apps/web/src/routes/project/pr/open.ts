import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useSignal } from '../../../store/signal';
import {
  ISSUE_PARAM,
  PR_PARAM,
  PROJECT_ROOT,
  parseProjectPath,
  projectPath,
  type ProjectTabKey,
} from '../route';

/**
 * Where PR focus (#79) lives: the PR's project, on `tab` (the Board by default, where the
 * Review lane is), with `?pr=N`. A link to it from anywhere opens the project and the pane.
 */
export const prFocusPath = (projectId: string, pr: number, tab: ProjectTabKey = 'board'): string =>
  projectPath(projectId, tab, { pr });

/**
 * Opens a PR in PR focus. Inside the PR's own project it stays on the tab that's open (a Review
 * card on the Board, a link in Issue focus) and only swaps the overlay; from anywhere else it
 * pulls the project forward on its Board. The Review lane's cards (#78) call this.
 */
export function useOpenPrFocus(): (projectId: string, pr: number) => void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const projects = useSignal((s) => s.state.projects);
  return useCallback(
    (projectId, pr) => {
      const prefix = `/${PROJECT_ROOT}/`;
      const here = pathname.startsWith(prefix)
        ? parseProjectPath(pathname.slice(prefix.length), (id) =>
            projects[id]
              ? id
              : Object.keys(projects).find((k) => k.toLowerCase() === id.toLowerCase()),
          )
        : null;
      if (here?.projectId === projectId) {
        const params = new URLSearchParams(globalThis.location?.search ?? '');
        params.delete(ISSUE_PARAM);
        params.set(PR_PARAM, String(pr));
        void navigate({ pathname, search: `?${params}` });
      } else void navigate(prFocusPath(projectId, pr));
    },
    [navigate, pathname, projects],
  );
}
