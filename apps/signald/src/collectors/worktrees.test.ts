import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Worktree } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { run } from '../run.js';
import { Store } from '../store/store.js';
import { contextFor } from './collector.js';
import { DiskSizer } from './disk/sizer.js';
import { walk } from './disk/walk.js';
import { nestedIn, unmerged, worktreesCollector } from './worktrees.js';

let root: string;
const git = (cwd: string, ...args: string[]) =>
  run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);

beforeAll(async () => {
  root = realpathSync
    .native(mkdtempSync(join(tmpdir(), 'signal-worktrees-')))
    .replaceAll('\\', '/');
  const repo = `${root}/Repo`;
  mkdirSync(repo);
  await git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(`${repo}/a.txt`, 'x'.repeat(1000));
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-q', '-m', 'first');
  // A linked worktree two commits ahead of main, nested inside the main checkout as
  // `.claude/worktrees/*` are.
  await git(repo, 'worktree', 'add', '-q', '-b', 'issue-7', `${repo}/.claude/worktrees/issue-7`);
  const wt = `${repo}/.claude/worktrees/issue-7`;
  writeFileSync(`${wt}/b.txt`, 'y'.repeat(5000));
  await git(wt, 'add', '.');
  await git(wt, 'commit', '-q', '-m', 'second');
  await git(wt, 'commit', '-q', '--allow-empty', '-m', 'third');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const worktree = (path: string, branch: string, onDefault: boolean): Worktree => ({
  path,
  projectId: 'me/repo',
  branch,
  issueN: null,
  dirtyCount: 0,
  unmergedCount: 0,
  onDefault,
  sizeBytes: null,
  mtime: null,
});

function seeded(): Store {
  const store = Store.open({ path: ':memory:' });
  const repo = `${root}/Repo`;
  store.publishAll([
    {
      kind: 'project.upserted',
      project: {
        id: 'me/repo',
        name: 'Repo',
        path: repo,
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
    { kind: 'worktree.upserted', worktree: worktree(repo, 'main', true) },
    {
      kind: 'worktree.upserted',
      worktree: worktree(`${repo}/.claude/worktrees/issue-7`, 'issue-7', false),
    },
  ]);
  return store;
}

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('walk', () => {
  it('adds up file sizes and leaves excluded folders out', () => {
    const dir = `${root}/walk`;
    mkdirSync(`${dir}/deep/er`, { recursive: true });
    mkdirSync(`${dir}/skip`);
    writeFileSync(`${dir}/one`, 'a'.repeat(100));
    writeFileSync(`${dir}/deep/er/two`, 'b'.repeat(250));
    writeFileSync(`${dir}/skip/three`, 'c'.repeat(10_000));
    let pauses = 0;
    const r = walk(dir, { exclude: [`${dir}/skip`], every: 2, pause: () => pauses++ });
    expect(r).toMatchObject({ bytes: 350, files: 2 });
    expect(r.newestMs).toBeGreaterThan(0);
    expect(pauses).toBeGreaterThan(0);
  });

  it('gives an empty total for a folder that is gone', () => {
    expect(walk(`${root}/nowhere`)).toEqual({ bytes: 0, files: 0, newestMs: null });
  });
});

describe('unmerged', () => {
  it('counts the commits the default branch lacks', async () => {
    const repo = `${root}/Repo`;
    expect(await unmerged(`${repo}/.claude/worktrees/issue-7`, ['refs/heads/main'])).toBe(2);
    expect(await unmerged(repo, ['refs/heads/main'])).toBe(0);
    expect(await unmerged(repo, [])).toBeNull();
  });

  it('finds worktrees nested in a main checkout', () => {
    const all = [worktree('C:/r', 'main', true), worktree('C:/r/.claude/worktrees/x', 'x', false)];
    expect(nestedIn('C:/r', all)).toEqual(['C:/r/.claude/worktrees/x']);
    expect(nestedIn('C:/r/.claude/worktrees/x', all)).toEqual([]);
  });
});

describe('worktreesCollector', () => {
  it('publishes unmerged counts, then sizes when asked, without touching the dirty count', async () => {
    const store = seeded();
    const repo = `${root}/Repo`;
    const wt = `${repo}/.claude/worktrees/issue-7`;
    // The git collector's count, which this one must keep.
    store.publish({
      kind: 'worktree.upserted',
      worktree: { ...store.snapshot().worktrees[wt]!, dirtyCount: 3 },
    });
    const collector = worktreesCollector({ log: () => {}, sizer: new DiskSizer({ pauseMs: 0 }) });
    const stop = await collector.start(contextFor(store, 'worktrees'));
    try {
      await until(() => store.snapshot().worktrees[wt]?.unmergedCount === 2);
      expect(store.snapshot().worktrees[repo]?.unmergedCount).toBe(0);

      expect(collector.requestSizes('me/repo')).toBe(2);
      // Asking again while the walks run queues nothing.
      expect(collector.requestSizes('me/repo')).toBe(0);
      await until(() =>
        Object.values(store.snapshot().worktrees).every((w) => w.sizeBytes !== null),
      );
      const after = store.snapshot().worktrees;
      expect(after[wt]).toMatchObject({ dirtyCount: 3, unmergedCount: 2 });
      // The main checkout's size leaves out the worktree nested inside it.
      expect(after[wt]!.sizeBytes).toBeGreaterThanOrEqual(6000);
      expect(after[repo]!.sizeBytes).toBeGreaterThan(1000);
      const both = walk(repo).bytes;
      expect(after[repo]!.sizeBytes! + after[wt]!.sizeBytes!).toBeLessThanOrEqual(both + 4096);
      expect(after[wt]!.mtime).not.toBeNull();
      // Fresh within the hour: nothing to walk.
      expect(collector.requestSizes('me/repo')).toBe(0);
    } finally {
      await stop();
      store.close();
    }
  });
});

describe('POST /api/worktrees/sizes', () => {
  const config = { ...loadConfig(), port: 4317, token: 't0ken' };
  const post = (app: ReturnType<typeof createApp>, body: unknown, token = 't0ken') =>
    app.request('/api/worktrees/sizes', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:4317',
        'content-type': 'application/json',
        'x-signal-token': token,
      },
      body: JSON.stringify(body),
    });

  it('asks the sizer for the project and needs the token', async () => {
    const asked: string[] = [];
    const app = createApp(config, {
      sizes: { requestSizes: (id) => (asked.push(id), 3) },
    });
    const ok = await post(app, { projectId: 'me/repo' });
    expect(ok.status).toBe(202);
    expect(await ok.json()).toEqual({ queued: 3 });
    expect(asked).toEqual(['me/repo']);
    expect((await post(app, {})).status).toBe(400);
    expect((await post(app, { projectId: 'me/repo' }, 'wrong')).status).toBe(403);
  });
});
