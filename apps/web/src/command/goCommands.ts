import type { Issue, Note, Project, PullRequest, Snapshot } from '@signal/shared';
import type { Command, CommandContext, CommandSource } from '../actions/seams';
import { runnableEpic } from '../actions/launch/model';
import { openKeysHelp } from '../keys/help';
import { NEEDS_DECISION } from '../routes/field/needs';
import { webUrl } from '../routes/field/model';
import { ISSUE_ACTIONS } from '../routes/project/focus/actions';
import { prFocusPath } from '../routes/project/pr/open';
import { notePath } from '../routes/project/vault/links';
import { PROJECT_TAB_KEYS, projectPath, type ProjectTabKey } from '../routes/project/route';

/**
 * #25's own verbs: going places. Everything the UI opens with a click (the Field, a project
 * and each of its tabs, an issue in focus, a note, the GitHub pages it links to) and every
 * Issue focus action (`ISSUE_ACTIONS`: "Send an agent to #557" goes through `openLaunch`),
 * so the bar reaches each without a mouse. Ids carry the project id and issue number, so the
 * bar can tell which commands belong to where it was opened.
 */

export const TAB_LABEL: Record<ProjectTabKey, string> = {
  board: 'Board',
  issues: 'Issues',
  sessions: 'Sessions',
  vault: 'Vault',
  worktrees: 'Worktrees',
  ci: 'CI',
};

/** Opens a page outside Signal (GitHub) in a new tab. */
export function openExternal(href: string): void {
  globalThis.open?.(href, '_blank', 'noopener,noreferrer');
}

/** How an Issue focus action reads as a sentence about one issue. */
const JOIN: Record<string, string> = { 'send-agent': 'to', memo: 'for', 'run-epic': '' };

const visible = (state: Snapshot): Project[] =>
  Object.values(state.projects)
    .filter((p) => !p.hidden)
    .sort((a, b) => a.name.localeCompare(b.name));

/** The id of the command that focuses an issue; also its prefix for that issue's verbs. */
export const issueRef = (projectId: string, n: number): string => `${projectId}#${n}`;

export const goCommands: CommandSource = (ctx) => {
  const { state } = ctx;
  const out: Command[] = [
    {
      id: 'go:field',
      label: 'Go to the Field',
      group: 'go',
      hint: 'every project at once',
      keywords: ['home', 'back', 'field', 'signal'],
      run: ({ navigate }) => navigate('/'),
    },
    {
      id: 'go:kitchen',
      label: 'Open the Kitchen',
      group: 'go',
      hint: 'every Glass part on one page',
      keywords: ['kitchen', 'parts', 'design'],
      run: ({ navigate }) => navigate('/kitchen'),
    },
    {
      id: 'go:keys',
      label: 'Show the keys',
      group: 'go',
      hint: 'every keyboard binding · ?',
      keywords: ['keyboard', 'shortcuts', 'bindings', 'help', 'keymap', 'hotkeys'],
      run: () => openKeysHelp(),
    },
  ];

  const projects = visible(state);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  for (const p of projects) out.push(...projectCommands(p));

  const issues = Object.values(state.issues)
    .filter((i) => names.has(i.projectId))
    // Open before closed, then newest first: the order a person would look in.
    .sort(
      (a, b) =>
        Number(a.state !== 'open') - Number(b.state !== 'open') ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  for (const issue of issues) {
    const project = state.projects[issue.projectId]!;
    out.push(...issueCommands(issue, project, state.skills));
  }

  const pulls = Object.values(state.pulls)
    .filter((p) => names.has(p.projectId))
    .sort(
      (a, b) =>
        Number(a.state !== 'open') - Number(b.state !== 'open') ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  for (const pr of pulls) out.push(...pullCommands(pr, state.projects[pr.projectId]!));
  return out;
};

/** A pull request: open it in PR focus (#79), or on GitHub. */
function pullCommands(pr: PullRequest, project: Project): Command[] {
  const ref = issueRef(pr.projectId, pr.n);
  const where = [
    project.name,
    pr.state === 'merged' ? 'merged' : pr.isDraft ? 'draft' : 'open',
    pr.issueN !== null ? `for #${pr.issueN}` : null,
    pr.checks ? `CI ${pr.checks}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const keywords = ['pr', 'pull', 'review', 'diff', project.name, pr.projectId, pr.headRef];
  return [
    {
      id: `go:pr:${ref}`,
      label: `PR #${pr.n} ${pr.title}`,
      group: 'go',
      hint: where,
      keywords,
      run: ({ navigate }) => navigate(prFocusPath(pr.projectId, pr.n)),
    },
    {
      id: `go:pr-github:${ref}`,
      label: `Open PR #${pr.n} on GitHub`,
      group: 'go',
      hint: `${pr.title} · ${project.name} ↗`,
      keywords: ['github', pr.title, ...keywords],
      run: () => openExternal(pr.url),
    },
  ];
}

function projectCommands(p: Project): Command[] {
  const keywords = [p.id, ...p.aliases];
  const web = webUrl(p.remote);
  const out: Command[] = [
    {
      id: `go:project:${p.id}`,
      label: `Open ${p.name}`,
      group: 'go',
      hint: p.id,
      keywords: ['project', ...keywords],
      run: ({ navigate }) => navigate(projectPath(p.id)),
    },
    ...PROJECT_TAB_KEYS.map((tab): Command => ({
      id: `go:tab:${p.id}:${tab}`,
      label: `Open ${p.name} ${TAB_LABEL[tab]}`,
      group: 'go',
      hint: `${p.id} · ${TAB_LABEL[tab]} tab`,
      keywords: [tab, ...keywords],
      run: ({ navigate }) => navigate(projectPath(p.id, tab)),
    })),
  ];
  if (web) {
    out.push(
      {
        id: `go:github:${p.id}`,
        label: `Open ${p.name} on GitHub`,
        group: 'go',
        hint: `${web.replace(/^https:\/\//, '')} ↗`,
        keywords: ['github', 'repo', 'remote', ...keywords],
        run: () => openExternal(web),
      },
      {
        id: `go:actions:${p.id}`,
        label: `Open ${p.name} CI on GitHub`,
        group: 'go',
        hint: 'GitHub Actions ↗',
        keywords: ['actions', 'workflows', 'ci', 'github', ...keywords],
        run: () => openExternal(`${web}/actions`),
      },
    );
  }
  return out;
}

function issueCommands(issue: Issue, project: Project, skills: Snapshot['skills']): Command[] {
  const { projectId, n } = issue;
  const ref = issueRef(projectId, n);
  const open = issue.state === 'open';
  const where = [
    project.name,
    open ? null : 'closed',
    issue.labels.includes(NEEDS_DECISION) && open ? 'needs a decision' : null,
    issue.claimedBy && open ? `claimed by ${issue.claimedBy}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const keywords = ['issue', 'focus', project.name, projectId, ...issue.labels];
  const web = webUrl(project.remote);

  const out: Command[] = [
    {
      id: `go:issue:${ref}`,
      label: `#${n} ${issue.title}`,
      group: 'go',
      hint: where,
      keywords,
      run: ({ navigate }) => navigate(projectPath(projectId, 'issues', { issue: n })),
    },
  ];
  if (open) {
    for (const action of ISSUE_ACTIONS) {
      const run = action.run;
      if (!run) continue;
      if (action.deciding && !issue.labels.includes(NEEDS_DECISION)) continue;
      if (action.epic && !runnableEpic(issue)) continue;
      const pending = action.blocked?.(skills, projectId) ?? action.pending;
      out.push({
        id: `issue:${action.key}:${ref}`,
        label: [action.label, JOIN[action.key] ?? 'on', `#${n}`].filter(Boolean).join(' '),
        group: action.key in JOIN ? 'launch' : 'go',
        hint: `${issue.title} · ${project.name}`,
        keywords: [issue.title, ...keywords],
        ...(pending ? { pending } : {}),
        run: () => run({ projectId, issue: n, detail: null }),
      });
    }
  }
  if (web) {
    out.push({
      id: `go:issue-github:${ref}`,
      label: `Open #${n} on GitHub`,
      group: 'go',
      hint: `${issue.title} · ${project.name} ↗`,
      keywords: ['github', issue.title, ...keywords],
      run: () => openExternal(`${web}/issues/${n}`),
    });
  }
  return out;
}

/**
 * A note as a command: opens it in the Vault tab's preview. The project is where the bar was
 * opened, else the note's own, else the first on the Field (any project's Vault tab can show
 * any note). Notes come from #20's search as the user types, not from `commandsFor`.
 */
export function noteCommand(note: Note, ctx: CommandContext, snippet?: string): Command {
  const projectId =
    ctx.projectId ?? (note.projectId && ctx.state.projects[note.projectId] ? note.projectId : null);
  const name = note.projectId ? ctx.state.projects[note.projectId]?.name : null;
  return {
    id: `note:${note.path}`,
    label: note.title,
    group: 'go',
    hint: snippet ?? [name, note.date].filter(Boolean).join(' · '),
    keywords: ['note', 'vault'],
    run: ({ navigate, state }) => {
      const where = projectId ?? visible(state)[0]?.id;
      if (where) navigate(notePath(where, note.path));
    },
  };
}
