import { matchPath } from 'react-router';
import { TAB_LABEL } from '../command/goCommands';
import {
  ISSUE_PARAM,
  PR_PARAM,
  PROJECT_ROOT,
  parseIssueParam,
  parseProjectPath,
  type ProjectTabKey,
} from '../routes/project/route';

// The keyboard map (#30, DESIGN.md §3): every binding in Signal, in one list. The help
// overlay (`?`) draws it and lights the groups that work where you are. The handlers stay
// where they act (the Field, the shell, each tab); a binding added there gets its line here.

export type KeyScope =
  | 'anywhere'
  | 'field'
  | 'project'
  | 'issues'
  | 'tables'
  | 'vault'
  | 'issue-focus'
  | 'pr'
  | 'command'
  | 'forms';

export interface Binding {
  /** Alternatives; each chord is the keys pressed together. */
  chords: string[][];
  does: string;
}

export interface KeyGroup {
  scope: KeyScope;
  title: string;
  /** Where the group works, in a few words. */
  where: string;
  bindings: Binding[];
}

const one = (...keys: string[]): string[][] => keys.map((k) => [k]);

export const KEYMAP: KeyGroup[] = [
  {
    scope: 'anywhere',
    title: 'Anywhere',
    where: 'every screen',
    bindings: [
      { chords: [['ctrl', 'k']], does: 'the command bar: go anywhere, do anything' },
      { chords: one('?'), does: 'show or hide these keys' },
      { chords: one('esc'), does: 'step back one layer' },
      { chords: [['tab'], ['shift', 'tab']], does: 'move between panes, links and buttons' },
      { chords: one('enter'), does: 'open the focused pane, link or button' },
    ],
  },
  {
    scope: 'field',
    title: 'Field',
    where: 'every project at once',
    bindings: [
      { chords: one('l'), does: 'swap the Field for a ranked list, and back' },
      { chords: one('↓', '↑'), does: 'next or previous project, in the list' },
      { chords: [['alt', '← → ↑ ↓']], does: 'nudge the focused pane' },
    ],
  },
  {
    scope: 'project',
    title: 'Project',
    where: 'a project pulled forward',
    bindings: [
      { chords: one('→', '←'), does: 'next or previous tab, on the tab bar' },
      { chords: one('home', 'end'), does: 'first or last tab' },
      { chords: one('r'), does: 'request work: say what should change' },
      { chords: one('esc'), does: 'back to the Field' },
    ],
  },
  {
    scope: 'issues',
    title: 'Issues',
    where: 'the Issues tab',
    bindings: [
      { chords: one('j', 'k'), does: 'move the cursor down or up' },
      { chords: one('x'), does: 'pick the issue under the cursor, for a launch' },
      { chords: one('enter'), does: 'open it in Issue focus' },
      { chords: one('/'), does: 'search' },
      { chords: one('esc'), does: 'clear the search, back to the table' },
    ],
  },
  {
    scope: 'tables',
    title: 'Tables',
    where: 'Sessions, Worktrees and CI',
    bindings: [
      { chords: one('j', 'k'), does: 'move the cursor down or up' },
      { chords: one('enter'), does: "follow the row's first link: its issue, or its run" },
      { chords: one('tab'), does: "from the cursor into the row's actions" },
    ],
  },
  {
    scope: 'vault',
    title: 'Vault',
    where: 'the Vault tab',
    bindings: [
      { chords: one('/'), does: 'search the notes' },
      { chords: one('→', '←'), does: 'walk the river a day at a time' },
      { chords: one('home', 'end'), does: 'first or last day' },
      { chords: one('enter'), does: "open that day's note" },
    ],
  },
  {
    scope: 'issue-focus',
    title: 'Issue focus',
    where: 'one issue, over the tab',
    bindings: [
      { chords: one('tab'), does: 'reach its actions: send an agent, memo' },
      { chords: one('esc'), does: 'close it' },
    ],
  },
  {
    scope: 'pr',
    title: 'PR focus',
    where: 'one pull request',
    bindings: [
      { chords: one('j', 'k'), does: 'next or previous file in the diff' },
      { chords: one('o'), does: 'open the PR on GitHub' },
      { chords: one('esc'), does: 'close it' },
    ],
  },
  {
    scope: 'command',
    title: 'Command bar',
    where: 'while it is open',
    bindings: [
      { chords: [['↓'], ['tab'], ['ctrl', 'n']], does: 'next row' },
      { chords: [['↑'], ['shift', 'tab'], ['ctrl', 'p']], does: 'previous row' },
      { chords: one('pgdn', 'pgup'), does: 'a page down or up' },
      {
        chords: [
          ['ctrl', 'home'],
          ['ctrl', 'end'],
        ],
        does: 'first or last row',
      },
      { chords: one('enter'), does: 'run it' },
      { chords: one('esc'), does: 'clear the box, then close' },
    ],
  },
  {
    scope: 'forms',
    title: 'Forms',
    where: 'launch, request work, request changes, a note on a diff',
    bindings: [
      { chords: [['ctrl', 'enter']], does: 'send' },
      { chords: one('esc'), does: 'cancel' },
    ],
  },
];

const TAB_SCOPE: Partial<Record<ProjectTabKey, KeyScope>> = {
  issues: 'issues',
  sessions: 'tables',
  worktrees: 'tables',
  ci: 'tables',
  vault: 'vault',
};

/** Where you are, for the overlay: the groups that work here and a name for the place. */
export interface Here {
  scopes: KeyScope[];
  /** 'the Field', 'the Issues tab', 'PR #82'. */
  label: string;
}

/** The groups whose keys work at this URL, outermost first. */
export function keysHere(pathname: string, search: string): Here {
  const m = matchPath(`/${PROJECT_ROOT}/*`, pathname);
  const route = m ? parseProjectPath(m.params['*']) : null;
  if (!route) {
    return pathname === '/'
      ? { scopes: ['anywhere', 'field'], label: 'the Field' }
      : { scopes: ['anywhere'], label: pathname };
  }
  const params = new URLSearchParams(search);
  const pr = parseIssueParam(params.get(PR_PARAM));
  if (pr !== null) return { scopes: ['anywhere', 'project', 'pr'], label: `PR #${pr}` };
  const issue = parseIssueParam(params.get(ISSUE_PARAM));
  if (issue !== null)
    return { scopes: ['anywhere', 'project', 'issue-focus'], label: `issue #${issue}` };
  const tab = TAB_SCOPE[route.tab];
  return {
    scopes: tab ? ['anywhere', 'project', tab] : ['anywhere', 'project'],
    label: `the ${TAB_LABEL[route.tab]} tab`,
  };
}
