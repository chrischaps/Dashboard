import type { CommandSource, Command } from '../actions/seams';
import { prFocusPath } from '../routes/field/pr-focus';
import { blocker, openPulls, sizeLabel } from '../routes/field/pulls';
import { projectPath } from '../routes/project/route';
import { openExternal } from './goCommands';

/**
 * #78's verbs: "review #N" for every open PR (it opens PR focus, #79), "open PRs" for each
 * project with any (its Board, where the Review lane is), and each PR on GitHub. Ready PRs
 * come first, oldest first, the order Needs you lists them in.
 */
export const reviewCommands: CommandSource = ({ state }) => {
  const pulls = openPulls(state).sort(
    (a, b) => Number(a.status !== 'ready') - Number(b.status !== 'ready'),
  );
  const out: Command[] = [];

  const perProject = new Map<string, { name: string; open: number; ready: number }>();
  for (const { pr, projectName, status } of pulls) {
    const p = perProject.get(pr.projectId) ?? { name: projectName, open: 0, ready: 0 };
    p.open++;
    if (status === 'ready') p.ready++;
    perProject.set(pr.projectId, p);
  }
  for (const [projectId, p] of perProject) {
    out.push({
      id: `review:prs:${projectId}`,
      label: `Open PRs in ${p.name}`,
      group: 'go',
      hint: `${p.open} open · ${p.ready} ready · the Board's Review lane`,
      keywords: ['open prs', 'pull requests', 'review', 'board', p.name, projectId],
      run: ({ navigate }) => navigate(projectPath(projectId, 'board')),
    });
  }

  for (const { pr, projectName, status } of pulls) {
    const why = blocker(pr);
    const keywords = ['review', 'pr', 'pull request', projectName, pr.projectId, pr.headRef];
    if (pr.issueN != null) keywords.push(`#${pr.issueN}`);
    out.push(
      {
        id: `review:pr:${pr.projectId}#${pr.n}`,
        label: `Review #${pr.n} ${pr.title}`,
        group: 'go',
        hint: [projectName, status === 'ready' ? 'ready' : why, sizeLabel(pr)]
          .filter(Boolean)
          .join(' · '),
        keywords,
        run: ({ navigate }) => navigate(prFocusPath(pr.projectId, pr.n)),
      },
      {
        id: `review:pr-github:${pr.projectId}#${pr.n}`,
        label: `Open PR #${pr.n} on GitHub`,
        group: 'go',
        hint: `${pr.title} · ${projectName} ↗`,
        keywords: ['github', ...keywords],
        run: () => openExternal(pr.url),
      },
    );
  }
  return out;
};
