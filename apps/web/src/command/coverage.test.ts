import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dockedSkills,
  emptySnapshot,
  issueKey,
  pullKey,
  type Issue,
  type Note,
  type Project,
  type PullRequest,
  type Skill,
  type Snapshot,
} from '@signal/shared';
import { commandsFor, useLaunchStore, type Command, type CommandContext } from '../actions/seams';
import { ISSUE_ACTIONS } from '../routes/project/focus/actions';
import { prFocusPath } from '../routes/project/pr/open';
import { notePath } from '../routes/project/vault/links';
import { PROJECT_TAB_KEYS, projectPath } from '../routes/project/route';
import { useSignal } from '../store/signal';
import { issueRef, noteCommand } from './goCommands';

// "Every action in the UI can also be reached from the command bar" (#25), checked against the
// UI as it is on main. Where a registry exists (the tabs, Issue focus's actions, the docks)
// the test walks it, so a tab or action added later is covered without touching this file.

const project = (id: string, name: string, over: Partial<Project> = {}): Project => ({
  id,
  name,
  path: `C:/dev/${name}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden: false,
  links: [],
  ...over,
});

const issue = (projectId: string, n: number, over: Partial<Issue> = {}): Issue => ({
  projectId,
  n,
  title: `Issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-28T10:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...over,
});

const CAPITOL = 'chrischaps/thecapitol';
const SIGNAL = 'chrischaps/dashboard';

const sweep: Skill = {
  id: 'global:sweep',
  name: 'sweep',
  source: 'global',
  projectId: null,
  path: '/skills/sweep/SKILL.md',
  description: 'Find stale work.',
  dashboard: {
    label: 'Sweep',
    scope: 'global',
    icon: 'broom',
    inputs: [],
    result: 'json',
    schema: null,
  },
};
const nextIssue: Skill = {
  id: `repo:${CAPITOL}:next-issue`,
  name: 'next-issue',
  source: 'repo',
  projectId: CAPITOL,
  path: '/capitol/.claude/skills/next-issue/SKILL.md',
  description: null,
  dashboard: null,
};

const note: Note = {
  path: 'C:/vault/The Capitol - grass caps the faucet - 2026-10-20.md',
  title: 'The Capitol - grass caps the faucet - 2026-10-20',
  date: '2026-10-20',
  projectId: CAPITOL,
  cloudOnly: false,
  mtime: '2026-10-20T10:00:00Z',
};

const STATE: Snapshot = {
  ...emptySnapshot(),
  projects: {
    [CAPITOL]: project(CAPITOL, 'TheCapitol'),
    [SIGNAL]: project(SIGNAL, 'Dashboard'),
    scratch: project('scratch', 'scratch', { remote: null }),
    'old/hidden': project('old/hidden', 'Hidden', { hidden: true }),
  },
  issues: Object.fromEntries(
    [
      // An epic too (#166), so every Issue focus action applies to it.
      issue(CAPITOL, 557, {
        title: 'Grass caps the faucet',
        labels: ['needs-decision', 'epic'],
        subIssues: { total: 2, completed: 1 },
      }),
      issue(CAPITOL, 12, { state: 'closed', title: 'Old bug' }),
      issue(SIGNAL, 25, { title: 'Command bar (Ctrl K)' }),
      issue('old/hidden', 1),
    ].map((i) => [issueKey(i.projectId, i.n), i]),
  ),
  skills: { [sweep.id]: sweep, [nextIssue.id]: nextIssue },
  notes: { [note.path]: note },
};

const ctx = (
  projectId: string | null,
  navigate = vi.fn(),
): CommandContext & { navigate: typeof navigate } => ({
  state: STATE,
  projectId,
  navigate,
});

const byId = (c: CommandContext) => new Map(commandsFor(c).map((x) => [x.id, x]));

/** Runs the command and returns where it navigated. */
const lands = (cmd: Command | undefined, c = ctx(null)): string | undefined => {
  expect(cmd, 'a command exists').toBeDefined();
  cmd!.run(c);
  return c.navigate.mock.calls.at(-1)?.[0] as string | undefined;
};

const opened = vi.fn();
vi.stubGlobal('open', opened);

afterEach(() => {
  useLaunchStore.getState().close();
  opened.mockClear();
});

const visibleProjects = Object.values(STATE.projects).filter((p) => !p.hidden);

describe('every UI action on main is in the command bar', () => {
  it('the wordmark and "← field": go to the Field', () => {
    expect(lands(byId(ctx(CAPITOL)).get('go:field'), ctx(CAPITOL))).toBe('/');
  });

  it('the Kitchen route', () => {
    expect(lands(byId(ctx(null)).get('go:kitchen'))).toBe('/kitchen');
  });

  it("a project's pane on the Field: open it", () => {
    const cmds = byId(ctx(null));
    for (const p of visibleProjects)
      expect(lands(cmds.get(`go:project:${p.id}`))).toBe(projectPath(p.id));
  });

  it('each tab of each project (PROJECT_TAB_KEYS)', () => {
    const cmds = byId(ctx(CAPITOL));
    for (const p of visibleProjects)
      for (const tab of PROJECT_TAB_KEYS)
        expect(lands(cmds.get(`go:tab:${p.id}:${tab}`))).toBe(projectPath(p.id, tab));
  });

  it('the header\'s "github ↗" and the CI tab\'s Actions link, for projects with a remote', () => {
    const cmds = byId(ctx(null));
    cmds.get(`go:github:${CAPITOL}`)!.run(ctx(null));
    expect(opened).toHaveBeenLastCalledWith(
      'https://github.com/chrischaps/thecapitol',
      '_blank',
      'noopener,noreferrer',
    );
    cmds.get(`go:actions:${CAPITOL}`)!.run(ctx(null));
    expect(opened.mock.calls.at(-1)![0]).toBe('https://github.com/chrischaps/thecapitol/actions');
    expect(cmds.has('go:github:scratch')).toBe(false);
  });

  it('a Board card, an Issues row, Decide, a Sessions issue link: focus the issue', () => {
    const cmds = byId(ctx(null));
    for (const i of Object.values(STATE.issues).filter((x) => x.projectId !== 'old/hidden'))
      expect(lands(cmds.get(`go:issue:${issueRef(i.projectId, i.n)}`))).toBe(
        projectPath(i.projectId, 'issues', { issue: i.n }),
      );
  });

  it('Issue focus\'s "Open in GitHub"', () => {
    byId(ctx(null))
      .get(`go:issue-github:${issueRef(CAPITOL, 557)}`)!
      .run(ctx(null));
    expect(opened.mock.calls.at(-1)![0]).toBe(
      'https://github.com/chrischaps/thecapitol/issues/557',
    );
  });

  it('every Issue focus action that runs (ISSUE_ACTIONS), on every open issue', () => {
    const cmds = byId(ctx(null));
    const live = ISSUE_ACTIONS.filter((a) => a.run);
    expect(live.map((a) => a.key)).toContain('send-agent');
    for (const a of live) {
      const cmd = cmds.get(`issue:${a.key}:${issueRef(CAPITOL, 557)}`);
      expect(cmd).toBeDefined();
      // A closed issue has nothing to act on.
      expect(cmds.has(`issue:${a.key}:${issueRef(CAPITOL, 12)}`)).toBe(false);
    }
  });

  it('"Send an agent to #557" opens the launch slot (#22 fills it)', () => {
    const cmd = byId(ctx(null)).get(`issue:send-agent:${issueRef(CAPITOL, 557)}`)!;
    expect(cmd.label).toBe('Send an agent to #557');
    expect(cmd.group).toBe('launch');
    cmd.run(ctx(null));
    expect(useLaunchStore.getState().request).toEqual({
      projectId: CAPITOL,
      issues: [557],
      skillId: null,
      from: 'focus',
    });
  });

  it('"Draft a decision memo for #557" launches the decision-memo skill on it (#68)', () => {
    const memo: Skill = {
      id: 'global:decision-memo',
      name: 'decision-memo',
      source: 'global',
      projectId: null,
      path: '/skills/decision-memo/SKILL.md',
      description: null,
      dashboard: null,
    };
    // Without the skill installed it's listed, inert, saying what to do.
    const bare = byId(ctx(null)).get(`issue:memo:${issueRef(CAPITOL, 557)}`)!;
    expect(bare.label).toBe('Draft a decision memo for #557');
    expect(bare.pending).toMatch(/skills\/decision-memo/);
    // Only a needs-decision issue has one.
    expect(byId(ctx(null)).has(`issue:memo:${issueRef(SIGNAL, 25)}`)).toBe(false);

    const state = { ...STATE, skills: { ...STATE.skills, [memo.id]: memo } };
    useSignal.setState({ state });
    try {
      const cmd = byId({ state, projectId: null, navigate: vi.fn() }).get(
        `issue:memo:${issueRef(CAPITOL, 557)}`,
      )!;
      expect(cmd.pending).toBeUndefined();
      cmd.run(ctx(null));
      expect(useLaunchStore.getState().request).toEqual({
        projectId: CAPITOL,
        issues: [557],
        skillId: 'global:decision-memo',
        from: 'focus',
      });
    } finally {
      useSignal.setState({ state: emptySnapshot() });
    }
  });

  it('every skill on a dock, wherever the dock is', () => {
    for (const where of [null, CAPITOL, SIGNAL]) {
      const cmds = byId(ctx(where));
      for (const s of dockedSkills(STATE.skills, where))
        expect(cmds.has(`skill:${s.id}`)).toBe(true);
    }
  });

  it('"Run sweep" goes through the skill command into the launch slot', () => {
    byId(ctx(null)).get('skill:global:sweep')!.run(ctx(null));
    expect(useLaunchStore.getState().request?.skillId).toBe('global:sweep');
  });

  it("the Vault tab's note list and a search hit: open the note", () => {
    expect(lands(noteCommand(note, ctx(SIGNAL)), ctx(SIGNAL))).toBe(notePath(SIGNAL, note.path));
    // From the Field, in its own project.
    expect(lands(noteCommand(note, ctx(null)))).toBe(notePath(CAPITOL, note.path));
  });

  it("leaves out what the UI doesn't show: hidden projects and their issues", () => {
    // Bar the way back (#154), which the Field's Hidden list also offers.
    const ids = [...byId(ctx(null)).keys()].filter((id) => !id.startsWith('project:show:'));
    expect(ids.some((id) => id.includes('old/hidden'))).toBe(false);
  });

  it("a pane's hide tab, and the Hidden list's bring back (#154)", () => {
    const cmds = byId(ctx(null));
    for (const p of Object.values(STATE.projects)) {
      expect(cmds.has(`project:hide:${p.id}`)).toBe(!p.hidden);
      expect(cmds.has(`project:show:${p.id}`)).toBe(p.hidden);
    }
    expect(Object.values(STATE.projects).some((p) => p.hidden)).toBe(true);
  });
});

/**
 * Controls that change how the screen you're on looks, not where you are or what happens.
 * They stay where they are; the bar takes you to them. Listed so the claim above is honest.
 */
export const VIEW_CONTROLS_NOT_COMMANDS = [
  'Field: list / layout toggle, reset layout',
  'Needs you: show all',
  'Issues tab: state and label filters, sort, row checkboxes, clear selection',
  'Vault tab: range and scope chips',
  'Kitchen: reduce-motion preview and demo buttons',
] as const;

/** Verbs wave 2 adds through COMMAND_SOURCES; the bar lists them without knowing them. */
export const WAVE_2_VERBS = {
  '#22 launch': ['Launch an agent on the Issues selection ("Launch N")'],
  '#23 session control': ['Attach to a session', 'Stop a session', 'Remove a session'],
  '#26 skill panels': ['Run a skill with a JSON result', "Open a skill's last result"],
} as const;

describe('what the bar lists by design', () => {
  it('lists every command source in one pass, ids unique', () => {
    const ids = commandsFor(ctx(CAPITOL)).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a source added later shows up without the bar knowing it', () => {
    const extra = () => [
      { id: 'session:stop:x', label: 'Stop x', group: 'session' as const, run: () => {} },
    ];
    const ids = commandsFor(ctx(null), [extra]).map((c) => c.id);
    expect(ids).toEqual(['session:stop:x']);
  });
});

describe('PR focus (#79) is in the command bar', () => {
  const pr: PullRequest = {
    projectId: SIGNAL,
    n: 82,
    title: 'PR collector',
    url: 'https://github.com/chrischaps/dashboard/pull/82',
    state: 'open',
    isDraft: false,
    headRef: 'claude/issue-77-6d7c41',
    headSha: '1d51c4e',
    baseRef: 'main',
    mergeable: 'mergeable',
    mergeState: 'clean',
    checks: 'success',
    additions: 10,
    deletions: 1,
    changedFiles: 3,
    comments: 0,
    closes: [77],
    issueN: 77,
    presentation: null,
    createdAt: '2026-10-29T10:00:00Z',
    updatedAt: '2026-10-29T11:00:00Z',
    mergedAt: null,
  };
  const withPr = {
    ...ctx(null),
    state: { ...STATE, pulls: { [pullKey(SIGNAL, 82)]: pr } },
  };

  it("a PR opens in PR focus, on its project's Board", () => {
    const cmd = byId(withPr).get(`go:pr:${issueRef(SIGNAL, 82)}`);
    expect(cmd?.label).toBe('PR #82 PR collector');
    expect(lands(cmd, withPr)).toBe(prFocusPath(SIGNAL, 82));
    expect(prFocusPath(SIGNAL, 82)).toBe('/p/chrischaps/dashboard/board?pr=82');
  });

  it('and opens on GitHub', () => {
    byId(withPr)
      .get(`go:pr-github:${issueRef(SIGNAL, 82)}`)!
      .run(withPr);
    expect(opened.mock.calls.at(-1)![0]).toBe(pr.url);
  });
});
