import { describe, expect, it } from 'vitest';
import type { Patch, Project } from '@signal/shared';
import { contextFor } from './collectors/collector.js';
import { githubPoller } from './collectors/github.js';
import { claudeProblem, ghProblem, remoteProblem } from './collectors/problems.js';
import { sessionsCollector } from './collectors/sessions.js';
import type { RunResult } from './run.js';
import { Store } from './store/store.js';

// #31: each collector says how its last read went; the store keeps it, and publishes only news.

const T0 = Date.parse('2026-10-29T12:00:00Z');

function storeAt() {
  let t = T0;
  const store = Store.open({ path: ':memory:', now: () => new Date(t) });
  const patches: Patch[] = [];
  store.subscribe((p) => patches.push(p));
  return { store, patches, advance: (ms: number) => (t += ms) };
}

const SIGNED_OUT: RunResult = {
  stdout: '',
  stderr: 'To get started with GitHub CLI, please run:  gh auth login',
  exitCode: 4,
};
const OFFLINE: RunResult = {
  stdout: '',
  stderr:
    'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com',
  exitCode: 1,
};

describe('source health in the store', () => {
  it('keeps a good read quiet, publishes a failure and the recovery, and ages okAt', () => {
    const { store, patches, advance } = storeAt();
    const github = contextFor(store, 'github').health('github', 60_000);

    github.ok();
    expect(patches).toHaveLength(0);
    expect(store.snapshot().sources.github).toMatchObject({
      state: 'ok',
      okAt: '2026-10-29T12:00:00.000Z',
    });

    advance(60_000);
    github.ok();
    expect(patches).toHaveLength(0);
    expect(store.sourceHealth().github?.okAt).toBe('2026-10-29T12:01:00.000Z');

    advance(60_000);
    github.fail(ghProblem(SIGNED_OUT));
    github.fail(ghProblem(SIGNED_OUT));
    expect(patches.map((p) => p.entry.summary)).toEqual(["GitHub: gh isn't signed in"]);
    // The data on screen is still the 12:01 read.
    expect(store.snapshot().sources.github).toMatchObject({
      state: 'error',
      okAt: '2026-10-29T12:01:00.000Z',
      checkedAt: '2026-10-29T12:02:00.000Z',
      problem: { code: 'signed-out' },
    });

    github.fail(ghProblem(OFFLINE));
    github.ok();
    expect(patches.map((p) => p.entry.summary)).toEqual([
      "GitHub: gh isn't signed in",
      "GitHub: GitHub can't be reached",
      'GitHub reads again',
    ]);
    store.close();
  });
});

describe('problems', () => {
  it('names the fix for gh signed out, offline and missing', () => {
    expect(ghProblem(SIGNED_OUT)).toMatchObject({
      code: 'signed-out',
      hint: expect.stringContaining('gh auth login'),
    });
    expect(ghProblem(OFFLINE)).toMatchObject({ code: 'offline' });
    expect(ghProblem({ stdout: '', stderr: '', exitCode: -1, missing: true })).toMatchObject({
      code: 'missing',
    });
    expect(ghProblem({ stdout: '', stderr: 'something odd\nmore', exitCode: 2 })).toMatchObject({
      code: 'failed',
      message: 'something odd',
    });
  });

  it('tells an unreachable origin from other git failures', () => {
    const r = {
      stdout: '',
      stderr: 'fatal: unable to access ...: Could not resolve host: github.com',
      exitCode: 128,
    };
    expect(remoteProblem(r).code).toBe('offline');
  });

  it("says when claude isn't on the PATH", () => {
    expect(claudeProblem(null).code).toBe('missing');
    expect(claudeProblem({ stdout: '', stderr: '', exitCode: -1, missing: true }).code).toBe(
      'missing',
    );
    expect(claudeProblem({ stdout: 'not json', stderr: '', exitCode: 0 }).code).toBe('unreadable');
  });
});

const project: Project = {
  id: 'chrischaps/dashboard',
  name: 'Dashboard',
  path: 'C:/dev/Dashboard',
  remote: 'https://github.com/chrischaps/Dashboard.git',
  aliases: [],
  hidden: false,
  links: [],
};

describe('GitHub collector health', () => {
  it('fails with the fix when gh is signed out, and recovers when it reads', async () => {
    const { store } = storeAt();
    store.publish({ kind: 'project.upserted', project });
    let answer: RunResult = SIGNED_OUT;
    const poller = githubPoller(contextFor(store, 'github'), {
      gh: async () => answer,
      now: () => new Date(T0),
    });
    await poller.tick();
    expect(store.sourceHealth().github).toMatchObject({
      state: 'error',
      okAt: null,
      problem: { code: 'signed-out', message: "gh isn't signed in" },
    });
    expect(store.snapshot().stream[0]?.summary).toBe("GitHub: gh isn't signed in");

    // Unplugged: still an error, now saying so.
    answer = OFFLINE;
    for (const s of poller.schedule().values()) (s as { nextAt: number }).nextAt = 0;
    await poller.tick();
    expect(store.sourceHealth().github?.problem?.code).toBe('offline');
    store.close();
  });

  it('reads as current when there is no GitHub project to ask about', async () => {
    const { store } = storeAt();
    const poller = githubPoller(contextFor(store, 'github'), { gh: async () => SIGNED_OUT });
    await poller.tick();
    expect(store.sourceHealth().github?.state).toBe('ok');
    store.close();
  });
});

describe('sessions collector health', () => {
  it("fails with the fix when claude can't be run", async () => {
    const { store } = storeAt();
    const stop = await sessionsCollector({
      list: async () => claudeProblem(null),
      memory: async () => new Map(),
      watchDir: 'C:/no/such/dir',
      intervalMs: 60_000,
      log: () => {},
    }).start(contextFor(store, 'sessions'));
    expect(store.sourceHealth().sessions).toMatchObject({
      state: 'error',
      problem: { code: 'missing', hint: expect.stringContaining('PATH') },
    });
    await stop();
    store.close();
  });
});
