import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Project, SourceName } from '@signal/shared';
import { execaSync } from 'execa';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeCli } from './actions/claude.js';
import { claimsCollector } from './collectors/claims.js';
import { contextFor, type Collector, type Stop } from './collectors/collector.js';
import { gitCollector } from './collectors/git.js';
import { githubPoller } from './collectors/github.js';
import { registryCollector } from './collectors/registry.js';
import { sessionsCollector } from './collectors/sessions.js';
import { vaultCollector } from './collectors/vault.js';
import { LIMITS } from './limits.js';
import { BUILT_IN_CONFIG } from './registry/config.js';
import { inTime, run, within } from './run.js';
import { Store } from './store/store.js';
import { fakeCommands, isRunning, pathWith, type FakeCommands } from './testing/fake-commands.js';
import { VaultIndex } from './vault/index.js';

// #331: a command that never returns ends at its limit, its source says so, and the next poll
// runs. The commands are fakes on PATH, started by the real run() as the real ones are.

const KEPT = { ...LIMITS };
const PATH = process.env.PATH;
/** The hung read's limit. A read that answers gets the real one, however slow the machine. */
const SHORT = 700;
/** For a test whose other reads answer meanwhile: CI's runners take over a second for a git. */
const ROOMY = 6_000;
const WAIT = { timeout: 40_000, interval: 50 };

let dir: string;
let fakes: FakeCommands;
let store: Store;
let stops: Stop[];

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'signal-late-'))).replaceAll('\\', '/');
  fakes = fakeCommands(dir);
  process.env.PATH = pathWith(fakes.bin);
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
beforeEach(() => {
  store = Store.open({ path: ':memory:' });
  stops = [];
});
afterEach(async () => {
  for (const name of ['git', 'gh', 'claude'] as const) {
    fakes.release(name);
    fakes.slow(name, 0);
  }
  Object.assign(LIMITS, KEPT);
  await Promise.all(stops.map((stop) => stop()));
  store.close();
});

const health = (source: SourceName) => store.sourceHealth()[source];
/** Starts a collector without waiting for its first pass, as a hung one never makes it. */
function start(collector: Collector): void {
  const started = Promise.resolve(collector.start(contextFor(store, collector.name)));
  stops.push(async () => (await started)());
}
const hangs = (source: SourceName, command: string, after = `${SHORT} ms`) =>
  vi.waitFor(
    () =>
      expect(health(source)).toMatchObject({
        state: 'error',
        problem: {
          code: 'timeout',
          message: expect.stringContaining(`${command} timed out after ${after}`),
        },
      }),
    WAIT,
  );
const reads = (source: SourceName) =>
  vi.waitFor(() => expect(health(source)?.state).toBe('ok'), WAIT);
function answersAgain(name: 'git' | 'gh' | 'claude') {
  Object.assign(LIMITS, KEPT);
  fakes.release(name);
}

function repoAt(name: string, root = 'roots'): Project {
  const path = `${dir}/${root}/${name}`;
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execaSync('git', ['-C', path, ...args], { env: REAL });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', `https://github.com/t/${name}.git`);
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', name);
  return {
    id: `t/${name}`,
    name,
    path,
    remote: `https://github.com/t/${name}.git`,
    aliases: [name],
    hidden: false,
    links: [],
  };
}
const REAL = { ...process.env, PATH };

describe('run() past its limit', { timeout: 60_000 }, () => {
  it('ends the command and what it started, and says so', async () => {
    fakes.hang('git');
    const before = fakes.hung().length;
    // Long enough for the fake to have started its child, on a busy machine too.
    const result = await run('git', ['ls-remote', 'origin'], { timeoutMs: 6_000 });
    expect(result).toEqual({
      stdout: '',
      stderr: 'git ls-remote timed out after 6 s',
      exitCode: -1,
      timedOut: true,
    });
    const pids = fakes.hung().slice(before);
    expect(pids).toHaveLength(2);
    await vi.waitFor(() => expect(pids.filter(isRunning)).toEqual([]), WAIT);
  });

  it('comes back even when something keeps the pipes open', async () => {
    const child = {
      then: () => new Promise<never>(() => {}),
      kill: vi.fn(() => true),
      stdout: { destroy: vi.fn() },
      stderr: null,
    };
    expect(await within(child as never, { ms: 20, ends: 'tree' })).toBeNull();
    expect(child.kill).toHaveBeenCalled();
    expect(child.stdout.destroy).toHaveBeenCalled();
  });

  it('leaves a window alone, and only stops waiting', async () => {
    const child = { then: () => new Promise<never>(() => {}), kill: vi.fn(), stdout: null };
    expect(await within(child as never, { ms: 20, ends: 'nothing' })).toBeNull();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('ends a claude that hands off too', async () => {
    LIMITS.change = SHORT;
    fakes.hang('claude');
    const result = await claudeCli({ bin: 'claude' })(['--bg', 'x'], { handsOff: true });
    expect(result).toMatchObject({
      timedOut: true,
      stderr: `claude --bg timed out after ${SHORT} ms`,
    });
  });

  it('tells git never to ask for a password', async () => {
    const r = await run('git', ['-c', 'alias.ask=!echo "[$GIT_TERMINAL_PROMPT]"', 'ask']);
    expect(r.stdout).toBe('[0]');
  });
});

describe('slow but healthy work', { timeout: 60_000 }, () => {
  it("isn't cut off when it's a push", async () => {
    const { path } = repoAt('pushed');
    execaSync('git', ['init', '-q', '--bare', `${dir}/origin.git`], { env: REAL });
    LIMITS.read = 100;
    fakes.slow('git', 1_500);
    const r = await run('git', ['-C', path, 'push', '-q', `${dir}/origin.git`, 'main']);
    expect(r).toMatchObject({ exitCode: 0 });
    expect(r.timedOut).toBeUndefined();
  });

  it("isn't cut off when it's a skill run", async () => {
    LIMITS.read = LIMITS.change = 100;
    fakes.slow('claude', 1_500);
    fakes.prints('claude', '{"result":"done"}');
    const r = await claudeCli({ bin: 'claude' })(['-p', '/sweep']);
    expect(r).toMatchObject({ exitCode: 0, stdout: '{"result":"done"}' });
  });

  it.runIf(process.platform === 'win32')("isn't cut off when it's a sweep", async () => {
    LIMITS.read = LIMITS.change = 100;
    const script = join(dir, 'execute.ps1');
    writeFileSync(script, "Start-Sleep -Milliseconds 1500; 'swept'");
    const r = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { input: '' },
    );
    expect(r).toMatchObject({ exitCode: 0, stdout: 'swept' });
  });
});

describe('a source whose command hangs', { timeout: 90_000 }, () => {
  it('sessions: says so, and the next poll reads', async () => {
    LIMITS.read = SHORT;
    fakes.prints('claude', '[]');
    fakes.hang('claude');
    start(
      sessionsCollector({
        intervalMs: 200,
        watchDir: `${dir}/none`,
        memory: async () => new Map(),
        log: () => {},
      }),
    );
    await hangs('sessions', 'claude agents');
    answersAgain('claude');
    await reads('sessions');
  });

  it('claims: says so, and the next poll reads', async () => {
    const project = repoAt('claimed');
    const bare = `${dir}/claimed.git`;
    execaSync('git', ['init', '-q', '--bare', bare], { env: REAL });
    execaSync('git', ['-C', project.path, 'remote', 'set-url', 'origin', bare], { env: REAL });
    store.publish({ kind: 'project.upserted', project: { ...project, remote: bare } });
    LIMITS.read = SHORT;
    fakes.hang('git', 'ls-remote');
    start(claimsCollector({ intervalMs: 1_200, discoverMs: 1_200, log: () => {} }));
    await hangs('claims', 'git ls-remote');
    answersAgain('git');
    await reads('claims');
  });

  it('claims: names the one project that hung', async () => {
    const [a, b] = [repoAt('answers'), repoAt('hangs')];
    for (const project of [a, b]) store.publish({ kind: 'project.upserted', project });
    start(
      claimsCollector({
        log: () => {},
        runner: async (_file, args) =>
          args.includes(b.path)
            ? {
                stdout: '',
                stderr: 'git ls-remote timed out after 60 s',
                exitCode: -1,
                timedOut: true,
              }
            : { stdout: '', stderr: '', exitCode: 0 },
      }),
    );
    await vi.waitFor(
      () =>
        expect(health('claims')?.problem?.message).toBe(
          't/hangs: git ls-remote timed out after 60 s',
        ),
      WAIT,
    );
  });

  it('GitHub: says so after one batch, without a full read behind each probe', async () => {
    for (let i = 0; i < 6; i++)
      store.publish({
        kind: 'project.upserted',
        project: { ...repoAt(`hub${i}`), path: `${dir}/none` },
      });
    LIMITS.read = SHORT;
    fakes.hang('gh');
    const asked: string[][] = [];
    const poller = githubPoller(contextFor(store, 'github'), {
      gh: (args) => {
        asked.push(args);
        return run('gh', args);
      },
      concurrency: 2,
    });
    await poller.tick();
    expect(health('github')).toMatchObject({ state: 'error', problem: { code: 'timeout' } });
    expect(health('github')?.problem?.message).toBe(`gh api timed out after ${SHORT} ms`);
    // Two repos, two probes each: the other four repos wait for the next tick.
    expect(asked).toHaveLength(4);
    expect([...poller.schedule().values()].filter((s) => s.nextAt === 0)).toHaveLength(4);
  });

  it('projects: says so, and removes nothing it could not read', async () => {
    const project = repoAt('kept', 'alone');
    const config = { home: dir, userHome: dir, log: () => {}, rescanMs: 300 };
    const collector = registryCollector({
      ...config,
      config: { ...BUILT_IN_CONFIG, roots: [`${dir}/alone`] },
    });
    start(collector);
    await vi.waitFor(() => expect(store.snapshot().projects[project.id]).toBeDefined(), WAIT);
    const before = store.snapshot();
    LIMITS.read = ROOMY;
    fakes.hang('git', 'alone/kept');
    await hangs('registry', 'git worktree list', '6 s');
    expect(health('registry')?.problem?.message).toContain('alone/kept: ');
    expect(store.snapshot().projects).toEqual(before.projects);
    expect(store.snapshot().worktrees).toEqual(before.worktrees);
    // The remote alone hanging mustn't turn `t/kept` into a project named by its folder.
    fakes.hang('git', 'alone/kept config');
    await hangs('registry', 'git config', '6 s');
    expect(Object.keys(store.snapshot().projects)).toEqual(Object.keys(before.projects));
    answersAgain('git');
    await reads('registry');
  });

  it('git: names the repo, keeps what it had, and reads it again', async () => {
    const project = repoAt('watched');
    store.publish({ kind: 'project.upserted', project });
    LIMITS.read = ROOMY;
    fakes.hang('git', 'status --porcelain');
    start(gitCollector({ debounceMs: 20, syncMs: 200, retryMs: 300, log: () => {} }));
    await hangs('git', 't/watched: git status', '6 s');
    answersAgain('git');
    await reads('git');
    expect(store.snapshot().git[project.id]?.lastCommitSubject).toBe('watched');
  });

  it('Vault: says so rather than reading what it cannot vouch for', async () => {
    mkdirSync(`${dir}/vault`, { recursive: true });
    start(
      vaultCollector({
        home: dir,
        index: new VaultIndex(store.db),
        config: { ...BUILT_IN_CONFIG, vault: `${dir}/vault` },
        prefixCheckMs: 100,
        log: () => {},
        attributes: async () => {
          inTime({
            stdout: '',
            stderr: 'powershell timed out after 60 s',
            exitCode: -1,
            timedOut: true,
          });
          return null;
        },
      }),
    );
    await vi.waitFor(
      () => expect(health('vault')?.problem?.message).toContain('powershell timed out after 60 s'),
      WAIT,
    );
  });
});
