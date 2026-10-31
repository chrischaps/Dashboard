import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CLAIMS_KIT_INSTALL_PATH,
  claimsKitPath,
  installSubject,
  TOKEN_HEADER,
  type ClaimsKitInstallAnswer,
  type ClaimsKitInstallRefusal,
  type ClaimsKitStatus,
  type PullRequest,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { run, type RunResult } from '../run.js';
import type { KitIO } from './claims-kit.js';

// #225: the Board's Install… runs install.sh on a branch and opens a PR. These build a real
// throwaway repo at an old kit, with a folder for origin, and run the route against it for real:
// fetch, worktree, install.sh, commit and push. Only `gh pr create` is stubbed.

const SKILLS = fileURLToPath(new URL('../../../../skills', import.meta.url));
const KIT = join(SKILLS, 'setup-claims', 'kit');

const IDENTITY = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run('git', args, { cwd, env: IDENTITY });
  expect(r.exitCode, `git ${args.join(' ')}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
}

/** origin (a bare folder) whose main has the kit from before #175/#176, and a checkout of it. */
async function oldKitRepo() {
  const home = mkdtempSync(join(tmpdir(), 'signal-kit-install-'));
  const origin = join(home, 'origin.git');
  const main = join(home, 'flint');
  await git(home, 'init', '-q', '--bare', '-b', 'main', origin);
  // Cloned while empty, so the checkout has no origin/HEAD: the route has to find main itself.
  await git(home, 'clone', '-q', origin, main);
  mkdirSync(join(main, 'scripts'), { recursive: true });
  const old = readFileSync(join(KIT, 'scripts', 'issue.sh'), 'utf8').replace(
    /^ {2}(reap|merged)\).*\n/gm,
    '',
  );
  writeFileSync(join(main, 'scripts', 'issue.sh'), old);
  copyFileSync(join(KIT, 'scripts', 'issue-guard.sh'), join(main, 'scripts', 'issue-guard.sh'));
  // The repo's own settings, which the install must keep.
  writeFileSync(join(main, 'scripts', 'issue.conf'), 'base=main\nland=push\nverify=make\n');
  writeFileSync(join(main, 'CLAUDE.md'), '# Flint\n\nOur own words.\n');
  writeFileSync(join(main, 'README.md'), 'flint\n');
  await git(main, 'add', '-A');
  await git(main, 'commit', '-q', '-m', 'Claim issues before working on them');
  await git(main, 'push', '-q', 'origin', 'HEAD:main');
  // Chris's checkout, mid-work: a file he hasn't committed, on his own branch.
  await git(main, 'switch', '-q', '-c', 'my-work');
  writeFileSync(join(main, 'scratch.txt'), 'not committed\n');
  return { home, origin, main };
}

interface Called {
  file: string;
  args: readonly string[];
}

function setup(
  repo: { path: string; remote: string | null },
  {
    gh = () => ({ stdout: 'https://github.com/chris/flint/pull/7\n', stderr: '', exitCode: 0 }),
  }: { gh?: (args: string[]) => RunResult } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'signal-kit-home-'));
  const config = loadConfig(['node', 'signald'], { SIGNAL_HOME: home });
  const store = Store.open({ path: ':memory:' });
  store.publish({
    kind: 'project.upserted',
    project: {
      id: 'chris/flint',
      name: 'flint',
      path: repo.path,
      remote: repo.remote,
      aliases: [],
      hidden: false,
      links: [],
    },
  });
  const calls: Called[] = [];
  const claimsKit: Partial<KitIO> = {
    git: (args, env) => {
      calls.push({ file: 'git', args });
      return run('git', args, { env: { ...IDENTITY, ...env } });
    },
    gh: (args) => {
      calls.push({ file: 'gh', args });
      return Promise.resolve(gh(args));
    },
    now: () => Date.parse('2026-10-31T17:45:02Z'),
  };
  const app = createApp(config, {
    store,
    carried: { source: SKILLS, skillsDir: join(home, 'claude', 'skills') },
    claimsKit,
  });
  const url = (path: string) => `http://127.0.0.1:${config.port}${path}`;
  const post = (body: unknown, token = true) =>
    app.request(url(CLAIMS_KIT_INSTALL_PATH), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { [TOKEN_HEADER]: config.token } : {}),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const status = async (fetch = false) => {
    const res = await app.request(url(claimsKitPath('chris/flint', fetch)), {
      headers: { [TOKEN_HEADER]: config.token },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as ClaimsKitStatus;
  };
  return { post, status, calls, store, home };
}

describe('POST /api/claims-kit/install (#225)', () => {
  it('installs on a branch off origin’s main, pushes it, opens a PR, and leaves the checkout be', async () => {
    const repo = await oldKitRepo();
    const before = {
      head: await git(repo.main, 'rev-parse', 'HEAD'),
      branch: await git(repo.main, 'branch', '--show-current'),
      status: await git(repo.main, 'status', '--porcelain'),
      claude: readFileSync(join(repo.main, 'CLAUDE.md'), 'utf8'),
    };
    const t = setup({ path: repo.main, remote: repo.origin });
    const was = await t.status();
    expect(was.kit).toBe('behind');

    const res = await t.post({ projectId: 'chris/flint' });
    const answer = (await res.json()) as ClaimsKitInstallAnswer;
    expect(res.status, JSON.stringify(answer)).toBe(200);
    expect(answer.branch).toBe('claims-kit/20261031-174502');
    expect(answer.base).toBe('main');
    expect(answer.pr).toEqual({ n: 7, url: 'https://github.com/chris/flint/pull/7' });
    expect(answer.changed).toEqual(
      expect.arrayContaining(['.github/workflows/release-claim.yml', 'scripts/issue.sh']),
    );
    expect(answer.run).toMatchObject({ kind: 'action', status: 'done', projectId: 'chris/flint' });

    // The branch on origin carries the kit, under a subject that names what it brings.
    const ref = `refs/heads/${answer.branch}`;
    expect(await git(repo.origin, 'log', '-1', '--format=%s', ref)).toBe(installSubject(was.gaps));
    expect(await git(repo.origin, 'log', '-1', '--format=%s', ref)).toContain(
      'scripts/issue.sh gains reap, merged; adds .github/workflows/release-claim.yml',
    );
    await git(repo.origin, 'cat-file', '-e', `${ref}:.github/workflows/release-claim.yml`);
    // install.sh ran with no options: the repo's own issue.conf is kept.
    expect(await git(repo.origin, 'show', `${ref}:scripts/issue.conf`)).toBe(
      'base=main\nland=push\nverify=make',
    );
    expect(await git(repo.origin, 'show', `${ref}:CLAUDE.md`)).toContain('Our own words.');
    // Never onto the default branch.
    expect(await git(repo.origin, 'rev-parse', 'refs/heads/main')).not.toBe(
      await git(repo.origin, 'rev-parse', ref),
    );

    // The PR: to main, from the branch, in this repo.
    const pr = t.calls.find((c) => c.file === 'gh')!.args;
    expect(pr.slice(0, 8)).toEqual([
      'pr',
      'create',
      '--repo',
      'chris/flint',
      '--base',
      'main',
      '--head',
      answer.branch,
    ]);

    // Chris's checkout: same branch, same commit, same uncommitted file, no worktree or branch left.
    expect(await git(repo.main, 'rev-parse', 'HEAD')).toBe(before.head);
    expect(await git(repo.main, 'branch', '--show-current')).toBe(before.branch);
    expect(await git(repo.main, 'status', '--porcelain')).toBe(before.status);
    expect(readFileSync(join(repo.main, 'CLAUDE.md'), 'utf8')).toBe(before.claude);
    expect(await git(repo.main, 'worktree', 'list', '--porcelain')).not.toContain('claims-kit');
    expect(await git(repo.main, 'branch', '--list', 'claims-kit/*')).toBe('');

    // While its PR is open, the note points at it, and a second install is refused.
    t.store.publish({ kind: 'pr.opened', pr: pull(answer.branch) });
    expect((await t.status()).pending).toEqual({
      n: 7,
      url: 'https://github.com/chris/flint/pull/7',
      branch: answer.branch,
    });
    const again = await t.post({ projectId: 'chris/flint' });
    expect(again.status).toBe(409);
    expect(((await again.json()) as ClaimsKitInstallRefusal).pending?.n).toBe(7);

    // The PR merges on origin. Until Signal fetches, it can't know; once it does, the note goes.
    await git(repo.origin, 'update-ref', 'refs/heads/main', ref);
    t.store.publish({ kind: 'pr.merged', pr: { ...pull(answer.branch), state: 'merged' } });
    expect((await t.status()).kit).toBe('behind');
    expect(await t.status(true)).toMatchObject({
      kit: 'current',
      from: 'origin/main',
      pending: null,
    });
    // Fetching moved remote-tracking refs only.
    expect(await git(repo.main, 'rev-parse', 'HEAD')).toBe(before.head);
    expect(await git(repo.main, 'status', '--porcelain')).toBe(before.status);
  }, 60_000);

  it('says so when the branch went up but gh couldn’t open the PR', async () => {
    const repo = await oldKitRepo();
    const t = setup(
      { path: repo.main, remote: repo.origin },
      { gh: () => ({ stdout: '', stderr: 'gh: not signed in', exitCode: 1 }) },
    );
    const res = await t.post({ projectId: 'chris/flint' });
    const answer = (await res.json()) as ClaimsKitInstallAnswer;
    expect(res.status).toBe(200);
    expect(answer.pr).toBeNull();
    expect(answer.message).toMatch(
      /Pushed claims-kit\/\S+, but couldn't open its PR \(gh: not signed in\)/,
    );
    await git(repo.origin, 'rev-parse', `refs/heads/${answer.branch}`);
  }, 60_000);

  it('refuses a kit that’s current, and runs no install for it', async () => {
    const repo = await oldKitRepo();
    const t = setup({ path: repo.main, remote: repo.origin });
    const first = (await (
      await t.post({ projectId: 'chris/flint' })
    ).json()) as ClaimsKitInstallAnswer;
    await git(repo.origin, 'update-ref', 'refs/heads/main', `refs/heads/${first.branch}`);
    t.calls.length = 0;
    const res = await t.post({ projectId: 'chris/flint' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ClaimsKitInstallRefusal).error).toMatch(
      /current on origin\/main/,
    );
    expect(t.calls.some((c) => c.args.includes('worktree') || c.file === 'gh')).toBe(false);
  }, 60_000);

  it('refuses a path, an unknown project, a bad body or no token, and runs nothing', async () => {
    const t = setup({
      path: join(tmpdir(), 'never-touched'),
      remote: 'git@github.com:chris/flint',
    });
    const cases: [unknown, number, boolean?][] = [
      [{ projectId: 'chris/flint', path: 'C:/Users/chris/dev/Flint' }, 400],
      [{ path: 'C:/Users/chris/dev/Flint' }, 400],
      [{ projectId: 'chris/flint', repo: '/tmp/x' }, 400],
      [['chris/flint'], 400],
      ['not json', 400],
      [{ projectId: 42 }, 400],
      [{ projectId: 'nobody/here' }, 404],
      [{ projectId: 'chris/flint' }, 403, false],
    ];
    for (const [body, want, token] of cases) {
      const res = await t.post(body, token ?? true);
      expect(res.status, JSON.stringify(body)).toBe(want);
    }
    expect(t.calls).toEqual([]);
  });

  it('refuses a project with no origin to open a PR on', async () => {
    const t = setup({ path: join(tmpdir(), 'never-touched'), remote: null });
    expect((await t.post({ projectId: 'chris/flint' })).status).toBe(409);
    expect(t.calls).toEqual([]);
  });
});

/** The install's PR as the poller would store it. */
function pull(branch: string): PullRequest {
  return {
    projectId: 'chris/flint',
    n: 7,
    title: 'Bring the claims kit up to Signal’s',
    url: 'https://github.com/chris/flint/pull/7',
    state: 'open',
    isDraft: false,
    headRef: branch,
    headSha: 'abc1234',
    baseRef: 'main',
    mergeable: 'unknown',
    mergeState: 'unknown',
    checks: null,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    comments: 0,
    closes: [],
    issueN: null,
    presentation: null,
    createdAt: '2026-10-31T17:45:10Z',
    updatedAt: '2026-10-31T17:45:10Z',
    mergedAt: null,
  };
}
