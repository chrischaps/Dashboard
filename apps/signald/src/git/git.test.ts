import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptySnapshot, reduce, type GitState, type Patch } from '@signal/shared';
import { classify, gitCollector, remoteRef } from '../collectors/git.js';
import { contextFor } from '../collectors/collector.js';
import { run } from '../run.js';
import { Store } from '../store/store.js';
import { bucket, readGitState, weekBounds } from './read.js';

// Everything here happens in a temp folder: the user's ~/dev is never touched.
let root: string;
let repo: string;
const git = async (cwd: string, env: Record<string, string>, ...args: string[]) => {
  const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    env,
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
/** A commit dated `at`, author and committer both. */
const commitAt = (cwd: string, at: Date, message: string) => {
  const date = at.toISOString();
  return git(
    cwd,
    { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    message,
  );
};
const waitFor = async (check: () => boolean, ms = 5000) => {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

beforeAll(async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'signal-git-'))).replaceAll('\\', '/');
  repo = `${root}/Throwaway`;
  mkdirSync(repo);
  await git(repo, {}, 'init', '-q', '-b', 'main');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('weekBounds', () => {
  it('starts each week on Monday at local midnight, the last one ending next Monday', () => {
    const bounds = weekBounds(new Date(2026, 9, 28, 15, 30)); // a Wednesday
    expect(bounds).toHaveLength(9);
    expect(bounds.every((d) => d.getDay() === 1 && d.getHours() === 0)).toBe(true);
    expect(bounds[7]).toEqual(new Date(2026, 9, 26));
    expect(bounds[8]).toEqual(new Date(2026, 10, 2));
    expect(bounds[0]).toEqual(new Date(2026, 8, 7));
  });

  it('treats Monday 00:00 as the start of its own week, and Sunday as the end of the last', () => {
    expect(weekBounds(new Date(2026, 9, 26))[7]).toEqual(new Date(2026, 9, 26));
    expect(weekBounds(new Date(2026, 10, 1, 23, 59))[7]).toEqual(new Date(2026, 9, 26));
  });
});

describe('bucket', () => {
  it('counts commits into their week and drops the ones outside', () => {
    const bounds = [new Date(0), new Date(10_000), new Date(20_000)];
    // Seconds: 0 and 9.999 in week 0, 10 (on the boundary) in week 1, 20 is past the end.
    expect(bucket([0, 9.999, 10, 15, 20, -1], bounds)).toEqual([2, 2]);
  });
});

describe('classify', () => {
  it('maps a path inside .git to what it changes', () => {
    expect(classify('HEAD')).toBe('repo');
    expect(classify('refs\\heads\\main')).toBe('repo');
    expect(classify('packed-refs')).toBe('repo');
    expect(classify('index')).toBe('repo');
    expect(classify('refs/heads/main.lock')).toBeNull();
    expect(classify('objects\\ab\\cdef')).toBeNull();
    expect(classify('logs\\HEAD')).toBeNull();
    expect(classify('worktrees\\wt\\index')).toEqual({ worktree: 'wt', commit: false });
    expect(classify('worktrees/wt/logs/HEAD')).toEqual({ worktree: 'wt', commit: true });
    expect(classify(null)).toBe('repo');
  });

  it('knows a remote-tracking ref, which a push moves (#269)', () => {
    expect(remoteRef('refs\\remotes\\origin\\issue-269')).toBe(true);
    expect(remoteRef('refs/remotes/origin/claim/issue-269')).toBe(true);
    expect(remoteRef('refs/remotes/origin/main.lock')).toBe(false);
    expect(remoteRef('refs/heads/main')).toBe(false);
    expect(remoteRef('logs/refs/remotes/origin/main')).toBe(false);
    expect(remoteRef(null)).toBe(false);
  });
});

describe('readGitState', () => {
  it('reads the branch, the last commit, the dirty count and the weekly cadence', async () => {
    const now = new Date();
    const bounds = weekBounds(now);
    const empty = await readGitState('t', repo, now);
    expect(empty).toMatchObject({ lastCommitAt: null, weekly: [0, 0, 0, 0, 0, 0, 0, 0] });

    await commitAt(repo, new Date(bounds[0]!.getTime() - 1000), 'before the window');
    await commitAt(repo, bounds[0]!, 'first second of week 0');
    await commitAt(repo, new Date(bounds[3]!.getTime() + 3600_000), 'week 3');
    await git(repo, {}, 'switch', '-q', '-c', 'side');
    await commitAt(repo, new Date(bounds[3]!.getTime() + 7200_000), 'week 3, on a side branch');
    await git(repo, {}, 'switch', '-q', 'main');
    await commitAt(repo, new Date(now.getTime() - 60_000), 'just now');
    writeFileSync(`${repo}/untracked.txt`, 'x');

    const state = await readGitState('t', repo, now);
    expect(state).toEqual<GitState>({
      projectId: 't',
      branch: 'main',
      lastCommitAt: new Date(Math.floor((now.getTime() - 60_000) / 1000) * 1000).toISOString(),
      lastCommitSubject: 'just now',
      dirtyCount: 1,
      weekly: [1, 0, 0, 2, 0, 0, 0, 1],
      weeksFrom: bounds[0]!.toISOString(),
    });
    rmSync(`${repo}/untracked.txt`);
  });

  it('returns null for a folder git cannot read', async () => {
    mkdirSync(`${root}/not-a-repo`);
    expect(await readGitState('x', `${root}/not-a-repo`)).toBeNull();
  });
});

describe('the store and reduce()', () => {
  it('round-trips git.updated and git.removed, matching what a client reduces to', () => {
    const store = Store.open({ path: ':memory:' });
    const patches: Patch[] = [];
    store.subscribe((p) => patches.push(p));
    const git: GitState = {
      projectId: 'someone/thing',
      branch: null,
      lastCommitAt: '2026-10-28T10:00:00.000Z',
      lastCommitSubject: 'A subject',
      dirtyCount: 3,
      weekly: [1, 2, 3, 4, 5, 6, 7, 8],
      weeksFrom: '2026-09-07T07:00:00.000Z',
    };
    store.publish({ kind: 'git.updated', git });
    expect(store.snapshot().git).toEqual({ 'someone/thing': git });
    expect(patches.reduce(reduce, emptySnapshot()).git).toEqual(store.snapshot().git);
    store.publish({ kind: 'git.removed', projectId: 'someone/thing' });
    expect(store.snapshot().git).toEqual({});
    expect(patches.reduce(reduce, emptySnapshot()).git).toEqual({});
  });
});

describe('gitCollector', () => {
  it('publishes the repo, picks up a new commit from the watcher, and fills worktree dirt', async () => {
    const store = Store.open({ path: ':memory:' });
    const wt = `${root}/Throwaway-7`;
    await git(repo, {}, 'worktree', 'add', '-q', '-b', 'issue-7', wt);
    store.publishAll([
      {
        kind: 'project.upserted',
        project: {
          id: 't',
          name: 'T',
          path: repo,
          remote: null,
          aliases: [],
          hidden: false,
          links: [],
        },
      },
      ...[repo, wt].map((path) => ({
        kind: 'worktree.upserted' as const,
        worktree: {
          path,
          projectId: 't',
          branch: null,
          issueN: null,
          dirtyCount: 0,
          unmergedCount: 0,
          onDefault: false,
          sizeBytes: null,
          mtime: null,
        },
      })),
    ]);
    const stop = await gitCollector({ log: () => {}, debounceMs: 50 }).start(
      contextFor(store, 'git'),
    );
    try {
      await waitFor(() => store.snapshot().git.t?.lastCommitSubject === 'just now');

      await commitAt(repo, new Date(), 'from the watcher');
      await waitFor(() => store.snapshot().git.t?.lastCommitSubject === 'from the watcher');

      writeFileSync(`${wt}/a.txt`, 'a');
      await git(wt, {}, 'add', 'a.txt');
      await waitFor(() => store.snapshot().worktrees[wt]?.dirtyCount === 1);
    } finally {
      await stop();
    }
  });
});
