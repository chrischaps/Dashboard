import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueKey, type Issue, type Project, type SignalEvent } from '@signal/shared';
import { run, type RunResult } from '../run.js';
import { Store } from '../store/store.js';
import {
  claimsCollector,
  claimStyle,
  diffClaims,
  holderFrom,
  holderFromComments,
  listClaims,
  localRemote,
  parseLsRemote,
  readHolder,
  type Runner,
} from './claims.js';
import { contextFor } from './collector.js';

const REPO = 'someone/capitol';
const SHA = 'a'.repeat(40);
const ok = (stdout: string): RunResult => ({ stdout, stderr: '', exitCode: 0 });
const fail = (stderr: string): RunResult => ({ stdout: '', stderr, exitCode: 1 });
const GONE = fail('gh: No commit found for SHA: claim/issue-7 (HTTP 422)');
const commit = (message: string, date: string) =>
  ok(JSON.stringify({ sha: SHA, commit: { message, committer: { date } } }));

const project = (over: Partial<Project> = {}): Project => ({
  id: REPO,
  name: 'Capitol',
  path: '/nowhere/capitol',
  remote: 'https://github.com/someone/capitol.git',
  aliases: [],
  hidden: false,
  links: [],
  ...over,
});
const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  projectId: REPO,
  n,
  title: `Issue ${n}`,
  state: 'open',
  labels: ['bug'],
  updatedAt: '2026-10-01T00:00:00.000Z',
  claimedBy: null,
  claimedAt: null,
  ...over,
});

/** A store holding one project and its issues, plus a collector on a scripted `runner`. */
async function harness(issues: Issue[], runner: Runner) {
  const store = Store.open({ path: ':memory:' });
  store.publishAll([
    { kind: 'project.upserted', project: project() },
    ...issues.map((i): SignalEvent => ({ kind: 'issue.updated', issue: i })),
  ]);
  const seen: SignalEvent[] = [];
  const ctx = contextFor(store, 'claims');
  const stop = await claimsCollector({
    runner,
    intervalMs: 50,
    discoverMs: 50,
    log: () => {},
  }).start({
    ...ctx,
    publish: (...events) => {
      seen.push(...events);
      ctx.publish(...events);
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { store, seen, stop, settle };
}

describe('parsing', () => {
  it('reads claim refs and ignores everything else', () => {
    const out = [
      `${SHA}\trefs/heads/claim/issue-12`,
      `${'b'.repeat(40)}\trefs/heads/claim/issue-3\r`,
      `${'c'.repeat(40)}\trefs/heads/claim/not-an-issue`,
      `${'d'.repeat(40)}\trefs/heads/main`,
    ].join('\n');
    expect(parseLsRemote(out)).toEqual([
      { n: 12, sha: SHA },
      { n: 3, sha: 'b'.repeat(40) },
    ]);
  });

  it('an empty ls-remote is no claims, not an error', () => {
    expect(parseLsRemote('')).toEqual([]);
    expect(parseLsRemote('\n')).toEqual([]);
  });

  it('takes the holder from the claim message', () => {
    expect(holderFrom('agent: desk-20261028T1200-x7f\n')).toBe('desk-20261028T1200-x7f');
    // What `scripts/issue.sh claim` writes on The Capitol today.
    const capitol =
      'claim #411\n\nagent: MSI-1793206140-2215\nhost: MSI\nat: 2026-10-28T16:49:01Z\n';
    expect(holderFrom(capitol)).toBe('MSI-1793206140-2215');
    expect(holderFrom('claim #411\r\n\r\nagent: MSI-1\r\n')).toBe('MSI-1');
    expect(holderFrom('renew\n\nmore')).toBe('renew');
    expect(holderFrom('')).toBe('unknown');
  });

  it('knows a folder remote from a network one', () => {
    expect(localRemote('C:/tmp/origin.git')).toBe('C:/tmp/origin.git');
    expect(localRemote('/tmp/origin.git')).toBe('/tmp/origin.git');
    expect(localRemote('file:///C:/tmp/origin.git')).toBe('C:/tmp/origin.git');
    expect(localRemote('git@github.com:someone/capitol.git')).toBeNull();
    expect(localRemote('https://github.com/someone/capitol.git')).toBeNull();
  });
});

describe('readHolder', () => {
  it('a 422 means the claim was released', async () => {
    const runner: Runner = async () => GONE;
    expect(await readHolder(project(), { n: 7, sha: SHA }, runner)).toBe('released');
  });

  it('any other failure is "unknown for now", not a release', async () => {
    const runner: Runner = async () => fail('error connecting to api.github.com');
    expect(await readHolder(project(), { n: 7, sha: SHA }, runner)).toBeNull();
  });

  it('reads holder and committer time from gh api', async () => {
    const calls: string[][] = [];
    const runner: Runner = async (file, args) => {
      calls.push([file, ...args]);
      return commit('agent: lap-1-abc', '2026-10-28T09:00:00Z');
    };
    expect(await readHolder(project(), { n: 7, sha: SHA }, runner)).toEqual({
      by: 'lap-1-abc',
      at: '2026-10-28T09:00:00.000Z',
    });
    expect(calls).toEqual([['gh', 'api', `repos/${REPO}/commits/claim/issue-7`]]);
  });
});

describe("Soba's claims: the work branch itself (tools/claim.py)", () => {
  // Soba's real wording, from #496's claim commit and comment.
  const claimCommit = 'Claim #496 from LEGION at 2026-10-28T20:38:12-04:00';
  const claimComment =
    'Claimed on 2026-10-28 by an agent on `LEGION`, on branch `issue-496`. Deleting the branch from origin releases the claim.';

  it('lists issue-<n> branches, and only those', () => {
    const out = [
      `${SHA}\trefs/heads/issue-496`,
      `${'b'.repeat(40)}\trefs/heads/claim/issue-3`,
      `${'c'.repeat(40)}\trefs/heads/issue-notes`,
      `${'d'.repeat(40)}\trefs/heads/master`,
    ].join('\n');
    expect(parseLsRemote(out, 'issue-branch')).toEqual([{ n: 496, sha: SHA }]);
    expect(parseLsRemote(out)).toEqual([{ n: 3, sha: 'b'.repeat(40) }]);
  });

  it('names the machine from the claim commit', () => {
    expect(holderFrom(claimCommit)).toBe('LEGION');
  });

  it('asks origin for issue-* and reads the claim commit on issue-<n>', async () => {
    const calls: string[][] = [];
    const runner: Runner = async (file, args) => {
      calls.push([file, ...args]);
      return file === 'git'
        ? ok(`${SHA}\trefs/heads/issue-496\n`)
        : commit(claimCommit, '2026-10-29T00:38:12Z');
    };
    const claims = await listClaims(project(), runner, 'issue-branch');
    expect(claims).toEqual([{ n: 496, sha: SHA }]);
    expect(await readHolder(project(), claims![0]!, runner, 'issue-branch')).toEqual({
      by: 'LEGION',
      at: '2026-10-29T00:38:12.000Z',
    });
    expect(calls).toEqual([
      ['git', '-C', '/nowhere/capitol', 'ls-remote', 'origin', 'refs/heads/issue-*'],
      ['gh', 'api', `repos/${REPO}/commits/issue-496`],
    ]);
  });

  it('once work is pushed over the claim, takes the holder from the claim comment', async () => {
    const runner: Runner = async (_file, args) =>
      args[1]!.includes('/comments')
        ? ok(
            JSON.stringify([
              { body: 'Looks good', created_at: '2026-10-28T23:00:00Z' },
              { body: claimComment, created_at: '2026-10-29T00:38:20Z' },
            ]),
          )
        : commit('[Polish] A cable dropped on a jack says why', '2026-10-29T00:51:00Z');
    expect(await readHolder(project(), { n: 496, sha: SHA }, runner, 'issue-branch')).toEqual({
      by: 'LEGION',
      at: '2026-10-29T00:38:20.000Z',
    });
    expect(holderFromComments([{ body: 'no claim here', created_at: 'x' }])).toBeNull();
  });

  it("the repo's claim tool picks the style", () => {
    const root = mkdtempSync(join(tmpdir(), 'signal-style-'));
    try {
      expect(claimStyle({ path: root })).toBe('claim-branch');
      mkdirSync(join(root, 'tools'));
      writeFileSync(join(root, 'tools', 'claim.py'), '');
      expect(claimStyle({ path: root })).toBe('issue-branch');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('diffClaims', () => {
  const state = (issues: Issue[]) => {
    const store = Store.open({ path: ':memory:' });
    store.publishAll([
      { kind: 'project.upserted', project: project() },
      ...issues.map((i): SignalEvent => ({ kind: 'issue.updated', issue: i })),
    ]);
    return store.snapshot();
  };
  const at = '2026-10-28T10:00:00.000Z';

  it('takes, keeps and releases', () => {
    const held = { claimedBy: 'old', claimedAt: '2026-10-27T00:00:00.000Z' };
    const s = state([issue(1), issue(2, held), issue(3, held)]);
    const claims = new Map([
      [1, { by: 'new', at }],
      [2, { by: 'old', at: held.claimedAt }],
    ]);
    expect(diffClaims(s, REPO, claims, at)).toEqual([
      { kind: 'claim.taken', projectId: REPO, n: 1, by: 'new', at },
      { kind: 'claim.released', projectId: REPO, n: 3 },
    ]);
  });

  it('a renewed claim moves its time', () => {
    const s = state([issue(1, { claimedBy: 'a', claimedAt: '2026-10-27T00:00:00.000Z' })]);
    expect(diffClaims(s, REPO, new Map([[1, { by: 'a', at }]]), at)).toEqual([
      { kind: 'claim.taken', projectId: REPO, n: 1, by: 'a', at },
    ]);
  });

  it('stubs an issue the store has not seen, so the claim has a row to land on', () => {
    const events = diffClaims(state([]), REPO, new Map([[9, { by: 'a', at }]]), at);
    expect(events.map((e) => e.kind)).toEqual(['issue.updated', 'claim.taken']);
  });

  it("leaves other projects' claims alone", () => {
    const s = state([issue(1, { projectId: 'other/repo', claimedBy: 'x', claimedAt: at })]);
    expect(diffClaims(s, REPO, new Map(), at)).toEqual([]);
  });
});

describe('the collector', () => {
  it('an empty ls-remote releases every claim and never errors', async () => {
    const runner: Runner = async () => ok('');
    const held = issue(4, { claimedBy: 'a', claimedAt: '2026-10-27T00:00:00.000Z' });
    const { store, seen, stop, settle } = await harness([held], runner);
    await settle();
    await stop();
    expect(seen).toEqual([{ kind: 'claim.released', projectId: REPO, n: 4 }]);
    expect(store.snapshot().issues[issueKey(REPO, 4)]).toMatchObject({
      title: 'Issue 4',
      labels: ['bug'],
      claimedBy: null,
      claimedAt: null,
    });
  });

  it('a claim that vanishes between ls-remote and gh api (422) is a release', async () => {
    const runner: Runner = async (file) =>
      file === 'git' ? ok(`${SHA}\trefs/heads/claim/issue-7`) : GONE;
    const held = issue(7, { claimedBy: 'a', claimedAt: '2026-10-27T00:00:00.000Z' });
    const { store, seen, stop, settle } = await harness([held], runner);
    await settle();
    await stop();
    expect(seen).toEqual([{ kind: 'claim.released', projectId: REPO, n: 7 }]);
    expect(store.snapshot().issues[issueKey(REPO, 7)]?.claimedBy).toBeNull();
  });

  it('an unreachable origin changes nothing', async () => {
    const runner: Runner = async () => fail('fatal: unable to access');
    const held = issue(5, { claimedBy: 'a', claimedAt: '2026-10-27T00:00:00.000Z' });
    const { seen, stop, settle } = await harness([held], runner);
    await settle();
    await stop();
    expect(seen).toEqual([]);
  });

  it('reads a claim commit once, then only asks ls-remote', async () => {
    const calls: string[] = [];
    const runner: Runner = async (file) => {
      calls.push(file);
      return file === 'git'
        ? ok(`${SHA}\trefs/heads/claim/issue-2`)
        : commit('agent: desk-1', '2026-10-28T08:00:00Z');
    };
    const { store, stop } = await harness([issue(2)], runner);
    await new Promise((r) => setTimeout(r, 200));
    await stop();
    expect(calls.filter((c) => c === 'gh')).toHaveLength(1);
    expect(calls.filter((c) => c === 'git').length).toBeGreaterThan(1);
    expect(store.snapshot().issues[issueKey(REPO, 2)]).toMatchObject({
      title: 'Issue 2',
      claimedBy: 'desk-1',
      claimedAt: '2026-10-28T08:00:00.000Z',
    });
  });
});

// A throwaway origin: a bare repo in a temp folder and two clones that push and delete claims.
// Nothing here talks to GitHub.
describe('against a real origin', () => {
  let root: string;
  const git = async (cwd: string, ...args: string[]) => {
    const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };

  beforeAll(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'signal-claims-'))).replaceAll('\\', '/');
    await run('git', ['init', '-q', '--bare', '-b', 'main', `${root}/origin.git`]);
    for (const clone of ['watcher', 'agent']) {
      await run('git', ['clone', '-q', `${root}/origin.git`, `${root}/${clone}`]);
    }
    // The Capitol's claim script is how a repo that hasn't had a claim yet is known to use them.
    mkdirSync(`${root}/watcher/scripts`);
    writeFileSync(`${root}/watcher/scripts/issue.sh`, '#!/bin/sh\n');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('sees a claim taken and released in another clone', async () => {
    const store = Store.open({ path: ':memory:' });
    store.publishAll([
      {
        kind: 'project.upserted',
        project: project({ id: 'capitol', path: `${root}/watcher`, remote: `${root}/origin.git` }),
      },
    ]);
    const stop = await claimsCollector({ intervalMs: 100, log: () => {} }).start(
      contextFor(store, 'claims'),
    );
    const claim = () => store.snapshot().issues[issueKey('capitol', 41)];
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
      return done();
    };

    // What `scripts/issue.sh claim 41` does: an orphan commit with an empty tree, pushed.
    const agent = `${root}/agent`;
    const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    const sha = await git(agent, 'commit-tree', emptyTree, '-m', 'agent: lap-20261028-q1');
    await git(agent, 'push', '-q', 'origin', `${sha}:refs/heads/claim/issue-41`);
    expect(await until(() => claim()?.claimedBy === 'lap-20261028-q1')).toBe(true);
    expect(claim()?.claimedAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    await git(agent, 'push', '-q', 'origin', ':refs/heads/claim/issue-41');
    expect(await until(() => claim()?.claimedBy === null)).toBe(true);
    await stop();
  }, 30_000);
});
