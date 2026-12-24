// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANCEL_EPIC_PATH,
  DEFAULT_MERGE_POLICY,
  emptySnapshot,
  prActionPath,
  pullDetailPath,
  pullKey,
  type Issue,
  type PullDetail,
  type PullFile,
  type PullRequest,
  type Run,
  type Snapshot,
} from '@signal/shared';
import { useSignal } from '../../store/signal';
import { ProjectShell } from './ProjectShell';
import { draftKey } from './pr/drafts';

// #329: the focus panes stay mounted while the URL goes from one PR (or issue) to the next, so
// what was typed, opened or answered on the first one must not be there on the second.
const P = 'chrischaps/Dashboard';
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

const file = (path: string, patch: string): PullFile => ({
  path,
  previousPath: null,
  change: 'modified',
  additions: 1,
  deletions: 0,
  patch,
  collapse: null,
});
const A_TS = file('src/a.ts', '@@ -1,2 +1,3 @@\n one\n+two\n three');
/** The same change after a push put two lines above it: row 2 is another line now. */
const A_TS_PUSHED = file('src/a.ts', '@@ -1,2 +1,5 @@\n+zero\n+half\n one\n+two\n three');
const B_TS = file('src/b.ts', '@@ -1 +1,2 @@\n x\n+y');
const B_TS_PUSHED = file('src/b.ts', '@@ -1 +1,3 @@\n x\n+y\n+z');

const pull = (n: number, over: Partial<PullDetail> = {}): PullDetail => ({
  projectId: P,
  n,
  title: `pull ${n}`,
  state: 'open',
  isDraft: false,
  body: '',
  author: 'chrischaps',
  url: `https://github.com/${P}/pull/${n}`,
  headRef: `issue-${n}`,
  headSha: OLD,
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  policy: DEFAULT_MERGE_POLICY,
  mergeHint: null,
  closes: [],
  additions: 1,
  deletions: 0,
  files: [A_TS, B_TS],
  filesTruncated: false,
  diffError: null,
  checks: [],
  conversation: [],
  createdAt: '2026-12-24T10:00:00Z',
  updatedAt: '2026-12-24T10:00:00Z',
  mergedAt: null,
  fetchedAt: '2026-12-24T10:00:00Z',
  ...over,
});

const headline = (d: PullDetail): PullRequest =>
  ({
    projectId: d.projectId,
    n: d.n,
    title: d.title,
    state: d.state,
    isDraft: d.isDraft,
    url: d.url,
    headRef: d.headRef,
    headSha: d.headSha,
    baseRef: d.baseRef,
    mergeable: d.mergeable,
    checks: 'none',
    closes: [],
    additions: d.additions,
    deletions: d.deletions,
    changedFiles: d.files.length,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    mergedAt: null,
    review: null,
  }) as unknown as PullRequest;

const epic = (n: number): Issue => ({
  projectId: P,
  n,
  title: `epic ${n}`,
  state: 'open',
  labels: ['epic'],
  updatedAt: '2026-12-24T10:00:00Z',
  claimedBy: null,
  claimedAt: null,
  subIssues: { total: 1, completed: 0 },
  subIssueLinks: [
    { n: n + 1, title: `sub-issue ${n + 1}`, state: 'open', blockedBy: [], dependsOn: [] },
  ],
});
const waiting = (n: number): Run => ({
  id: `run-${n}`,
  kind: 'agent',
  args: [],
  status: 'blocked',
  startedAt: '2026-12-24T10:00:00Z',
  endedAt: null,
  sessionId: null,
  result: {
    epic: n,
    blockedBy: [99],
    name: `#${n + 1}`,
    cwd: null,
    worktree: null,
    closeOut: false,
  },
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: n + 1,
  skillId: null,
});

/** What signald holds: each PR in full, and how it answers a press on one. */
let pulls: Record<number, PullDetail>;
let answer: (url: string) => Promise<Response>;

const snapshot = (): Snapshot => {
  const s = emptySnapshot();
  s.projects[P] = {
    id: P,
    name: 'Dashboard',
    path: '/dev/Dashboard',
    remote: null,
    aliases: [],
    hidden: false,
    links: [],
  };
  for (const d of Object.values(pulls)) s.pulls[pullKey(P, d.n)] = headline(d);
  for (const n of [10, 20]) {
    s.issues[`${P}#${n}`] = epic(n);
    s.runs[`run-${n}`] = waiting(n);
  }
  return s;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const acted = (over: object) =>
  json({
    ok: true,
    headMoved: false,
    output: '',
    exitCode: 0,
    argv: [],
    claim: null,
    ms: 1,
    ...over,
  });

let host: HTMLDivElement;
let root: Root;
let navigate: NavigateFunction;

function Shell() {
  const go = useNavigate();
  useEffect(() => {
    navigate = go;
  }, [go]);
  return <ProjectShell projectId={P} tab="ci" onClose={() => {}} closing={false} />;
}

/** Lets the fetches a render started answer, and their answers render. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });
const show = async (search: string) => {
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[`/p/${P}/ci${search}`]}>
        <Shell />
      </MemoryRouter>,
    ),
  );
  await settle();
};
const goTo = async (to: string | number) => {
  await act(async () => {
    await (typeof to === 'number' ? navigate(to) : navigate(to));
  });
  await settle();
};

const title = () => host.querySelector('.ifocus-title')?.textContent;
const button = (name: RegExp, within: ParentNode = host) => {
  const b = [...within.querySelectorAll('button')].find((x) => name.test(x.textContent ?? ''));
  if (!b) throw new Error(`no button ${name}`);
  return b;
};
const press = async (b: HTMLElement) => {
  act(() => b.click());
  await settle();
};
const step = () => host.querySelector('[role="alertdialog"]');
const field = (within: ParentNode | null) => {
  const t = within?.querySelector('textarea');
  if (!t) throw new Error('no text field');
  return t;
};
const type = (within: ParentNode | null, text: string) =>
  act(() => {
    const t = field(within);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, text);
    t.dispatchEvent(new Event('input', { bubbles: true }));
  });

const composer = () => host.querySelector('.prnote-new');
const numberOf = (path: string, line: number) => {
  const b = host.querySelector<HTMLElement>(
    `.prdiff-row[data-path="${path}"][data-side="new"][data-line="${line}"] .prdiff-pick`,
  );
  if (!b) throw new Error(`no row ${path}:${line}`);
  return b;
};
const saved = (n: number, sha: string) =>
  (
    JSON.parse(localStorage.getItem(draftKey(P, n, sha)) ?? '{"drafts":[]}') as {
      drafts: { path: string; line: number; body: string }[];
    }
  ).drafts.map(({ path, line, body }) => ({ path, line, body }));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  // jsdom has no layout: every chunk of the diff counts as near the screen.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private seen: (e: { target: Element; isIntersecting: boolean }[]) => void) {}
      observe(target: Element) {
        this.seen([{ target, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  pulls = { 1: pull(1), 2: pull(2) };
  answer = () => Promise.resolve(json({ error: 'not in this test' }, 500));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return answer(url);
    const d = Object.values(pulls).find((p) => pullDetailPath(P, p.n) === url);
    return Promise.resolve(d ? json(d) : json({ error: 'not in this test' }, 404));
  });
  useSignal.setState({ state: snapshot(), link: 'live' });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('from one PR straight to another (#329)', () => {
  it('leaves the merge note and its open step behind, by Back too', async () => {
    await show('?pr=1');
    await press(button(/^Approve & merge/));
    type(step(), 'for PR 1 only');

    await goTo('?pr=2');
    expect(title()).toBe('pull 2');
    expect(step()).toBeNull();
    await press(button(/^Approve & merge/));
    expect(field(step()).value).toBe('');
    type(step(), 'for PR 2 only');

    await goTo(-1);
    expect(title()).toBe('pull 1');
    expect(step()).toBeNull();
    await press(button(/^Approve & merge/));
    expect(field(step()).value).toBe('');
  });

  it('leaves the reason for closing behind', async () => {
    await show('?pr=1');
    await press(button(/^Close/, host.querySelector('.prfocus-scroll')!));
    type(step(), 'superseded by #3');
    await goTo('?pr=2');
    expect(step()).toBeNull();
    await press(button(/^Close/, host.querySelector('.prfocus-scroll')!));
    expect(field(step()).value).toBe('');
  });

  it("doesn't show the first one's outcome under the second's number", async () => {
    answer = () => Promise.resolve(acted({ verb: 'close', message: 'Closed #1.' }));
    await show('?pr=1');
    await press(button(/^Close/, host.querySelector('.prfocus-scroll')!));
    await press(button(/^Close PR/));
    expect(host.querySelector('.proutcome')?.textContent).toContain('Closed #1.');
    await goTo('?pr=2');
    expect(host.querySelector('.proutcome')).toBeNull();
  });

  it("doesn't show an outcome that lands after the move", async () => {
    let land!: (r: Response) => void;
    answer = () => new Promise((r) => (land = r));
    await show('?pr=1');
    await press(button(/^Close/, host.querySelector('.prfocus-scroll')!));
    await press(button(/^Close PR/));
    await goTo('?pr=2');
    land(acted({ verb: 'close', message: 'Closed #1.' }));
    await settle();
    expect(host.textContent).not.toContain('Closed #1.');
  });

  it("keeps each PR's own review drafts", async () => {
    await show('?pr=1');
    await press(numberOf('src/a.ts', 2));
    type(composer(), 'rename this');
    await press(button(/^Add to review/));
    await goTo('?pr=2');
    expect(host.querySelector('[data-draft]')).toBeNull();
    await goTo('?pr=1');
    expect(host.querySelector('[data-draft]')?.textContent).toContain('rename this');
  });

  it('still clears the drafts of a review that posts after the move', async () => {
    let land!: (r: Response) => void;
    const review = { id: 7, url: 'https://github.com/r', commitId: OLD, comments: [] };
    answer = (url) =>
      url === prActionPath(P, 1, 'review')
        ? new Promise((r) => (land = r))
        : Promise.resolve(json({ error: 'no session' }, 500));
    await show('?pr=1');
    await press(numberOf('src/a.ts', 2));
    type(composer(), 'rename this');
    await press(button(/^Add to review/));
    await press(button(/^Request changes/));
    type(step(), 'one ');
    type(step(), 'one thing');
    await press(button(/^Send review/));
    await goTo('?pr=2');
    land(acted({ verb: 'review', message: 'Posted.', review }));
    await settle();
    // Kept, they'd be sent a second time with the next review.
    expect(saved(1, OLD)).toEqual([]);
  });
});

describe('from one issue straight to another (#329)', () => {
  it("doesn't show the first one's failed cancel under the second", async () => {
    answer = (url) =>
      Promise.resolve(
        url === CANCEL_EPIC_PATH ? json({ error: 'epic 10 said no' }, 409) : json({}, 500),
      );
    await show('?issue=10');
    await press(button(/^Cancel epic run/));
    expect(host.querySelector('.cancel-epic-error')?.textContent).toBe('epic 10 said no');
    await goTo('?issue=20');
    expect(title()).toBe('epic 20');
    // The same control is there, for the other epic, with nothing said yet.
    expect(button(/^Cancel epic run/).disabled).toBe(false);
    expect(host.querySelector('.cancel-epic-error')).toBeNull();
  });

  it("doesn't leave the second one's control busy with the first one's press", async () => {
    answer = () => new Promise(() => {});
    await show('?issue=10');
    await press(button(/^Cancel epic run/));
    expect(button(/^cancelling/).disabled).toBe(true);
    await goTo('?issue=20');
    expect(button(/^Cancel epic run/).disabled).toBe(false);
  });
});

describe('a push while a line comment is open (#329)', () => {
  const push = async (files: PullFile[]) => {
    // A later time each push, which is what makes PR focus read the PR again.
    const updatedAt = new Date(Date.parse(pulls[1]!.updatedAt) + 60_000).toISOString();
    pulls[1] = pull(1, { headSha: NEW, files, updatedAt });
    act(() => useSignal.setState({ state: snapshot() }));
    await settle();
    expect(host.querySelector('.prfocus-scroll')?.getAttribute('data-head-sha')).toBe(NEW);
  };

  it("closes it when that file's diff changed, so it can't save on another line", async () => {
    await show('?pr=1');
    await press(numberOf('src/a.ts', 2));
    type(composer(), 'about "two"');
    await push([A_TS_PUSHED, B_TS]);
    expect(composer()).toBeNull();
    expect(host.querySelector('[data-picked]')).toBeNull();

    // A shift-click after the push starts a new pick; it doesn't stretch from the old row.
    act(() => {
      numberOf('src/a.ts', 4).dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
      );
    });
    expect(host.querySelectorAll('[data-picked]')).toHaveLength(1);
    type(composer(), 'about "two", again');
    await press(button(/^Add to review/));
    expect(saved(1, NEW)).toEqual([{ path: 'src/a.ts', line: 4, body: 'about "two", again' }]);
    expect(saved(1, OLD)).toEqual([]);
  });

  it("keeps it, words and all, when the push didn't touch that file's diff", async () => {
    await show('?pr=1');
    await press(numberOf('src/a.ts', 2));
    type(composer(), 'about "two"');
    await push([A_TS, B_TS_PUSHED]);
    expect(field(composer()).value).toBe('about "two"');
    await press(button(/^Add to review/));
    expect(saved(1, NEW)).toEqual([{ path: 'src/a.ts', line: 2, body: 'about "two"' }]);
  });

  it('closes it when the file left the diff', async () => {
    await show('?pr=1');
    await press(numberOf('src/a.ts', 2));
    await push([B_TS]);
    expect(composer()).toBeNull();
    // Back in the diff after another push, nothing is open on it.
    await push([A_TS, B_TS]);
    expect(composer()).toBeNull();
  });
});
