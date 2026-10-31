import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RELEASE_CLAIM_PATH,
  TOKEN_HEADER,
  claimCheckPath,
  issueKey,
  type ClaimCheck,
  type Project,
  type ReleaseClaimAnswer,
  type ReleaseClaimRefusal,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { run, type RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { releaseComment } from './claims.js';

const ID = 'chrischaps/Dashboard';
const NOW = Date.parse('2026-10-31T12:00:00Z');
const STALE_AT = '2026-10-29T10:00:00Z'; // 50 hours before NOW
const FRESH_AT = '2026-10-31T11:00:00Z'; // 1 hour before NOW
const CLAIM_SHA = 'a'.repeat(40);
const WORK_SHA = 'b'.repeat(40);
const HOLDER = 'MSI-1793000000-4242';

const ok = (stdout = ''): RunResult => ({ stdout, stderr: '', exitCode: 0 });
const fail = (stderr: string, exitCode = 1): RunResult => ({ stdout: '', stderr, exitCode });

const project = (over: Partial<Project> = {}): Project => ({
  id: ID,
  name: 'Signal',
  path: 'C:/dev/Dashboard',
  remote: `https://github.com/${ID}.git`,
  aliases: [],
  hidden: false,
  links: [],
  ...over,
});

interface Origin {
  /** The claim's committer time; null: no claim/issue-<n> on origin. */
  at: string | null;
  /** origin has issue-<n>, three commits ahead of its HEAD. */
  work?: boolean;
  /** What `git push` answers. */
  push?: RunResult;
  issueState?: 'open' | 'closed';
  projectOver?: Partial<Project>;
}

/**
 * A daemon over an in-memory store holding #50, claimed by HOLDER, and a fake runner standing
 * in for git and gh on origin.
 */
function setup(origin: Origin) {
  const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
  const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
  const store = Store.open({ path: ':memory:' });
  store.publishAll([
    { kind: 'project.upserted', project: project(origin.projectOver) },
    {
      kind: 'issue.updated',
      issue: {
        projectId: ID,
        n: 50,
        title: 'A claim nobody is on',
        state: origin.issueState ?? 'open',
        labels: [],
        updatedAt: '2026-10-29T10:00:00Z',
        claimedBy: null,
        claimedAt: null,
      },
    },
    { kind: 'claim.taken', projectId: ID, n: 50, by: HOLDER, at: origin.at ?? STALE_AT },
  ]);
  const calls: { file: string; args: string[] }[] = [];
  const runner = (file: string, args: readonly string[]): Promise<RunResult> => {
    calls.push({ file, args: [...args] });
    const a = args.join(' ');
    if (file === 'git' && a.includes('ls-remote'))
      return Promise.resolve(
        ok(
          [
            origin.at && `${CLAIM_SHA}\trefs/heads/claim/issue-50`,
            origin.work && `${WORK_SHA}\trefs/heads/issue-50`,
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      );
    if (file === 'gh' && a.startsWith(`api repos/${ID}/commits/claim/issue-50`))
      return Promise.resolve(
        origin.at
          ? ok(
              JSON.stringify({
                commit: {
                  message: `claim #50\n\nagent: ${HOLDER}\nhost: MSI\n`,
                  committer: { date: origin.at },
                },
              }),
            )
          : fail('gh: No commit found for SHA: claim/issue-50 (HTTP 422)'),
      );
    if (file === 'gh' && a.startsWith(`api repos/${ID}/compare/HEAD...issue-50`))
      return Promise.resolve(ok('3\n'));
    if (file === 'git' && a.includes(' push ')) return Promise.resolve(origin.push ?? ok());
    return Promise.resolve(ok());
  };
  const app = createApp(config, { store, claims: { runner, now: () => NOW } });
  const url = (path: string) => `http://127.0.0.1:${config.port}${path}`;
  const release = (body: unknown, token = config.token) =>
    app.request(url(RELEASE_CLAIM_PATH), {
      method: 'POST',
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const check = (n: number | string = 50, token = config.token) =>
    app.request(url(claimCheckPath(ID, n as number)), { headers: { [TOKEN_HEADER]: token } });
  const pushes = () => calls.filter((c) => c.file === 'git' && c.args.includes('push'));
  const claimedBy = () => store.snapshot().issues[issueKey(ID, 50)]?.claimedBy ?? null;
  const runs = () => Object.values(store.snapshot().runs);
  return { release, check, calls, pushes, claimedBy, runs };
}

describe('POST /api/claims/release (#209)', () => {
  it('releases a stale claim: leased on the tip it read, recorded, and gone from the Board', async () => {
    const t = setup({ at: STALE_AT, work: true });
    const res = await t.release({ projectId: ID, n: 50 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReleaseClaimAnswer;
    expect(body.released).toBe(true);
    expect(body.already).toBe(false);
    expect(body.check).toMatchObject({ by: HOLDER, stale: true, sha: CLAIM_SHA });
    expect(body.message).toBe(`Released #50's claim, held by ${HOLDER} for 2d 2h.`);

    // The delete is one push, refused by origin if the claim moved since it was read.
    expect(t.pushes().map((c) => c.args)).toEqual([
      [
        '-C',
        'C:/dev/Dashboard',
        'push',
        `--force-with-lease=refs/heads/claim/issue-50:${CLAIM_SHA}`,
        'origin',
        ':refs/heads/claim/issue-50',
      ],
    ]);
    // The card leaves now, not at the next poll.
    expect(t.claimedBy()).toBeNull();
    // One action run, done, in the Stream.
    expect(t.runs()).toMatchObject([{ kind: 'action', status: 'done', issueN: 50 }]);
    // The trail: the claimed label dropped, and a comment naming the work on issue-50.
    const gh = t.calls.filter((c) => c.file === 'gh').map((c) => c.args.slice(0, 3).join(' '));
    expect(gh).toContain(`api -X DELETE`);
    const comment = t.calls.find((c) => c.args[0] === 'issue' && c.args[1] === 'comment');
    expect(comment?.args.at(-1)).toContain('`issue-50` (3 commits not on the default branch)');
  });

  it('refuses a fresh claim on an open issue (409) and pushes nothing', async () => {
    const t = setup({ at: FRESH_AT });
    const res = await t.release({ projectId: ID, n: 50 });
    expect(res.status).toBe(409);
    const body = (await res.json()) as ReleaseClaimRefusal;
    expect(body.error).toMatch(/1h old, under the 24h/);
    expect(body.error).toMatch(/--steal --override/);
    expect(t.pushes()).toEqual([]);
    expect(t.claimedBy()).toBe(HOLDER);
    expect(t.runs()).toEqual([]);
  });

  it('releases a fresh claim whose issue is closed: it guards nothing', async () => {
    const t = setup({ at: FRESH_AT, issueState: 'closed' });
    const res = await t.release({ projectId: ID, n: 50 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as ReleaseClaimAnswer).check?.closed).toBe(true);
    expect(t.pushes()).toHaveLength(1);
  });

  it('answers a claim already gone from origin as released, and clears the card', async () => {
    const t = setup({ at: null });
    const res = await t.release({ projectId: ID, n: 50 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReleaseClaimAnswer;
    expect(body).toMatchObject({ released: false, already: true, check: null });
    expect(t.pushes()).toEqual([]);
    expect(t.claimedBy()).toBeNull();
  });

  it('refuses when the tip moved since the confirm read it (a renew or steal)', async () => {
    const t = setup({ at: STALE_AT });
    const res = await t.release({ projectId: ID, n: 50, sha: 'c'.repeat(40) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ReleaseClaimRefusal).error).toMatch(/since you looked/);
    expect(t.pushes()).toEqual([]);
  });

  it('refuses when origin rejects the lease, and keeps the card', async () => {
    const t = setup({
      at: STALE_AT,
      push: fail(' ! [rejected]        claim/issue-50 (stale info)\nerror: failed to push'),
    });
    const res = await t.release({ projectId: ID, n: 50, sha: CLAIM_SHA });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ReleaseClaimRefusal).error).toMatch(/changed on origin/);
    expect(t.claimedBy()).toBe(HOLDER);
    expect(t.runs()).toMatchObject([{ kind: 'action', status: 'failed' }]);
  });

  it('refuses a wrong token (403)', async () => {
    const t = setup({ at: STALE_AT });
    const res = await t.release({ projectId: ID, n: 50 }, 'not-the-token');
    expect(res.status).toBe(403);
    expect(t.calls).toEqual([]);
  });

  it('refuses a bad issue number (400)', async () => {
    const t = setup({ at: STALE_AT });
    for (const n of ['50', 'abc', 0, -3, 1.5, null])
      expect((await t.release({ projectId: ID, n })).status).toBe(400);
    expect((await t.release({ n: 50 })).status).toBe(400);
    expect((await t.release({ projectId: ID, n: 50, sha: '--all' })).status).toBe(400);
    expect(t.calls).toEqual([]);
  });

  it('refuses an issue-branch repo: its claim is its work branch (409)', async () => {
    const t = setup({ at: STALE_AT, projectOver: { claimStyle: 'issue-branch' } });
    const res = await t.release({ projectId: ID, n: 50 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ReleaseClaimRefusal).error).toMatch(/work branch issue-50/);
    expect(t.calls).toEqual([]);
  });

  it('404s a project Signal does not know', async () => {
    const t = setup({ at: STALE_AT });
    expect((await t.release({ projectId: 'someone/else', n: 50 })).status).toBe(404);
  });
});

describe('GET /api/claims/check (#209)', () => {
  it('reads the holder, age and the work to continue from', async () => {
    const t = setup({ at: STALE_AT, work: true });
    const res = await t.check();
    expect(res.status).toBe(200);
    const body = (await res.json()) as ClaimCheck;
    expect(body).toMatchObject({
      projectId: ID,
      n: 50,
      sha: CLAIM_SHA,
      by: HOLDER,
      at: new Date(STALE_AT).toISOString(),
      stale: true,
      closed: false,
      releasable: true,
      reason: null,
      work: [{ branch: 'issue-50', ahead: 3, pr: null }],
    });
    // Reading changes nothing.
    expect(t.pushes()).toEqual([]);
    expect(t.claimedBy()).toBe(HOLDER);
  });

  it('says why a fresh claim is not releasable', async () => {
    const t = setup({ at: FRESH_AT });
    const body = (await (await t.check()).json()) as ClaimCheck;
    expect(body).toMatchObject({ stale: false, releasable: false, work: [] });
    expect(body.reason).toMatch(/under the 24h/);
  });

  it('needs the token, and a number', async () => {
    const t = setup({ at: STALE_AT });
    expect((await t.check(50, 'nope')).status).toBe(403);
    expect((await t.check('x')).status).toBe(400);
  });

  it('404s a claim that is gone', async () => {
    const t = setup({ at: null });
    expect((await t.check()).status).toBe(404);
  });
});

describe('releaseComment', () => {
  const base: ClaimCheck = {
    projectId: ID,
    n: 50,
    sha: CLAIM_SHA,
    by: HOLDER,
    at: STALE_AT,
    ageMs: 50 * 3_600_000,
    stale: true,
    closed: false,
    releasable: true,
    reason: null,
    work: [],
  };

  it('says whose claim, why, and that there was no work', () => {
    expect(releaseComment(base)).toBe(
      `Released \`${HOLDER}\`'s claim from Signal: it was 2d 2h old. No \`issue-50\` branch or open PR was on origin.`,
    );
  });

  it('points the next agent at the work', () => {
    expect(
      releaseComment({
        ...base,
        closed: true,
        work: [
          { branch: 'issue-50', ahead: 1, pr: null },
          { branch: 'worktree-x', ahead: null, pr: 77 },
        ],
      }),
    ).toBe(
      `Released \`${HOLDER}\`'s claim from Signal: its issue is closed. Its work is still on origin: \`issue-50\` (1 commit not on the default branch); \`worktree-x\`, PR #77. Whoever claims #50 next should continue from it.`,
    );
  });
});

describe('a release against a real origin (#209)', () => {
  /**
   * A bare origin on disk and a clone of it, holding `claim/issue-50` as `scripts/issue.sh`
   * makes it (an empty, parentless commit with an `agent:` trailer) and `issue-50` one commit
   * ahead of main. The release runs real git: the lease, the delete, and what origin has after.
   */
  async function realOrigin(claimedAt: string) {
    const root = mkdtempSync(join(tmpdir(), 'signal-claims-'));
    const origin = join(root, 'origin.git');
    const clone = join(root, 'clone');
    const git = async (args: string[], env: Record<string, string> = {}) => {
      const r = await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        env,
        input: '',
      });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    await git(['init', '-q', '--bare', '-b', 'main', origin]);
    await git(['clone', '-q', origin, clone]);
    await git(['-C', clone, 'commit', '-q', '--allow-empty', '-m', 'base']);
    await git(['-C', clone, 'push', '-q', 'origin', 'HEAD:refs/heads/main']);
    await git(['-C', clone, 'commit', '-q', '--allow-empty', '-m', 'work on #50']);
    await git(['-C', clone, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-50']);
    const tree = await git(['-C', clone, 'hash-object', '-t', 'tree', '-w', '--stdin']);
    const date = { GIT_COMMITTER_DATE: claimedAt, GIT_AUTHOR_DATE: claimedAt };
    const sha = await git(
      ['-C', clone, 'commit-tree', tree, '-m', `claim #50\n\nagent: ${HOLDER}\nhost: MSI`],
      date,
    );
    await git(['-C', clone, 'push', '-q', 'origin', `${sha}:refs/heads/claim/issue-50`]);

    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
    const store = Store.open({ path: ':memory:' });
    store.publishAll([
      { kind: 'project.upserted', project: project({ path: clone, remote: origin }) },
      { kind: 'claim.taken', projectId: ID, n: 50, by: HOLDER, at: claimedAt },
    ]);
    const app = createApp(config, { store, claims: { runner: run, now: Date.now } });
    const release = () =>
      app.request(`http://127.0.0.1:${config.port}${RELEASE_CLAIM_PATH}`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: config.token, 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: ID, n: 50, sha }),
      });
    const heads = async () =>
      (await git(['--git-dir', origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads']))
        .split('\n')
        .sort();
    return { release, heads, store };
  }

  it('deletes a stale claim/issue-50 and leaves issue-50 and main alone', async () => {
    const o = await realOrigin(new Date(Date.now() - 30 * 3_600_000).toISOString());
    const res = await o.release();
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReleaseClaimAnswer;
    expect(body.released).toBe(true);
    expect(body.check?.work).toEqual([{ branch: 'issue-50', ahead: 1, pr: null }]);
    expect(await o.heads()).toEqual(['issue-50', 'main']);
    expect(o.store.snapshot().issues[issueKey(ID, 50)]?.claimedBy ?? null).toBeNull();
  });

  it('leaves a fresh one on origin', async () => {
    const o = await realOrigin(new Date(Date.now() - 2 * 3_600_000).toISOString());
    expect((await o.release()).status).toBe(409);
    expect(await o.heads()).toEqual(['claim/issue-50', 'issue-50', 'main']);
  });
});
