import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Health } from '@signal/shared';
import { createApp } from '../app.js';
import { buildCollector } from '../collectors/build.js';
import { contextFor } from '../collectors/collector.js';
import { loadConfig } from '../config.js';
import { run } from '../run.js';
import { Store } from '../store/store.js';
import { missingNumbers, parseLeftRight, readServedBuild, readStartedOn } from './build.js';

describe('parseLeftRight', () => {
  it('reads rev-list --left-right --count as behind, then ahead', () => {
    expect(parseLeftRight('5\t0\n')).toEqual({ left: 5, right: 0 });
    expect(parseLeftRight('0\t3')).toEqual({ left: 0, right: 3 });
    expect(parseLeftRight('12 7')).toEqual({ left: 12, right: 7 });
  });

  it('is null for anything that is not two counts', () => {
    expect(parseLeftRight('')).toBeNull();
    expect(parseLeftRight('5')).toBeNull();
    expect(parseLeftRight("fatal: ambiguous argument 'origin/main...HEAD'")).toBeNull();
    expect(parseLeftRight('5\t0\t1')).toBeNull();
  });
});

describe('missingNumbers', () => {
  it("takes each subject's first closing (#n): the issue when a squash names issue and PR", () => {
    const log = [
      "Request resolution: hand a PR's conflicts with main back to its agent (#124)",
      'Proposal panel: review, edit and file a RequestProposal (#108) (#123)',
      'Request Work pane in the project shell (#107) (#121)',
      'Filing: an approved proposal becomes linked issues (#106) (#116)',
    ].join('\n');
    expect(missingNumbers(log)).toEqual([106, 107, 108, 124]);
  });

  it('skips subjects without one, and numbers that are not at the end', () => {
    const log = ['Fix the #12 typo in the README', 'chore: bump vitest', '', 'Same (#9)  '].join(
      '\n',
    );
    expect(missingNumbers(log)).toEqual([9]);
  });

  it('names each number once', () => {
    expect(missingNumbers('Part one (#7)\nPart two (#7)')).toEqual([7]);
  });
});

// A real repo in a temp folder, with `origin/main` as a plain ref: no network, no remote.
describe('readServedBuild', () => {
  let repo: string;
  const git = async (...args: string[]) => {
    const r = await run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string) => git('commit', '-q', '--allow-empty', '-m', message);

  beforeAll(async () => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'signal-build-')));
    await run('git', ['init', '-q', '-b', 'main', repo]);
    await commit('Scaffold (#1)');
    await commit('Git collector (#6)');
    // The feature branch is cut here, then main moves on by three and the branch by one.
    await git('branch', 'request-resolution');
    await commit('Filing (#106) (#116)');
    await commit('Request Work pane (#107) (#121)');
    await commit('Proposal panel (#108) (#123)');
    await git('update-ref', 'refs/remotes/origin/main', 'main');
    await git('checkout', '-q', 'request-resolution');
    await commit('Request resolution (#124)');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('says what the checkout runs and how far behind and ahead of origin/main it is', async () => {
    const started = await readStartedOn(repo);
    expect(started?.branch).toBe('request-resolution');
    expect(started?.subject).toBe('Request resolution (#124)');
    const build = await readServedBuild(started!);
    expect(build).toMatchObject({ base: 'main', behind: 3, ahead: 1, missing: [106, 107, 108] });
    expect(build.baseCommit).toBe(await git('rev-parse', 'main'));
  });

  it('measures the commit it started on, not where the branch has gone since', async () => {
    const started = (await readStartedOn(repo))!;
    await git('checkout', '-q', 'main');
    try {
      expect((await readServedBuild(started)).behind).toBe(3);
    } finally {
      await git('checkout', '-q', 'request-resolution');
    }
  });

  it('has no counts when there is no origin/<base>', async () => {
    const build = await readServedBuild((await readStartedOn(repo))!, 'trunk');
    expect(build).toMatchObject({ baseCommit: null, behind: null, ahead: null, missing: [] });
  });

  it('is published by the collector, kept in the snapshot and shown on /api/health', async () => {
    const store = Store.open({ path: ':memory:' });
    const stop = await buildCollector({ from: repo, log: () => {} }).start(
      contextFor(store, 'build'),
    );
    try {
      expect(store.snapshot().build).toMatchObject({ branch: 'request-resolution', behind: 3 });
      expect(store.snapshot().stream[0]!.summary).toMatch(
        /^serving request-resolution @ [0-9a-f]{7} · 3 behind, 1 ahead of main$/,
      );
      const app = createApp(loadConfig(['--dev']), { store });
      const res = await app.request('http://127.0.0.1:4317/api/health');
      const health = (await res.json()) as Health;
      expect(health.build).toMatchObject({
        branch: 'request-resolution',
        missing: [106, 107, 108],
      });
    } finally {
      await stop();
      store.close();
    }
  });
});
