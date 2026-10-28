import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Patch } from '@signal/shared';
import { diffRegistry, registryCollector } from '../collectors/registry.js';
import { contextFor } from '../collectors/collector.js';
import { run } from '../run.js';
import { Store } from '../store/store.js';
import {
  DEFAULT_REGISTRY_CONFIG,
  loadRegistryConfig,
  validateRegistryConfig,
  type RegistryConfig,
} from './config.js';
import { issueNumber, parsePorcelain, repoName, scanRegistry } from './scan.js';

// Everything here happens in a temp folder: the user's ~/dev is never touched.
let root: string;
const git = async (cwd: string, ...args: string[]) => {
  const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const newRepo = async (name: string, remote?: string) => {
  const dir = `${root}/${name}`;
  mkdirSync(dir);
  await git(dir, 'init', '-q', '-b', 'main');
  await git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  if (remote) await git(dir, 'remote', 'add', 'origin', remote);
  return dir;
};
const config = (overrides: Partial<RegistryConfig> = {}): RegistryConfig => ({
  roots: [root],
  hidden: [],
  links: [],
  projects: {},
  ...overrides,
});

beforeAll(async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'signal-registry-'))).replaceAll('\\', '/');
  const modular = await newRepo('Modular', 'https://github.com/someone/Soba.git');
  await git(modular, 'worktree', 'add', '-q', '-b', 'issue-325', `${root}/Modular-325`);
  await git(
    modular,
    'worktree',
    'add',
    '-q',
    '-b',
    'claude/m0-3-store',
    `${modular}/.claude/worktrees/m0-3`,
  );
  await newRepo('Seoul', 'git@github.com:someone/Seoul.git');
  const capitol = await newRepo('TheCapitol');
  // Named like a Modular worktree, but git says it's TheCapitol's.
  await git(capitol, 'worktree', 'add', '-q', '-b', 'feature', `${root}/Modular-999`);
  mkdirSync(`${root}/not-a-repo`);
}, 60_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('scanRegistry', () => {
  it('groups worktrees by what git says, not by folder name', async () => {
    const scan = await scanRegistry(config());
    expect(scan.projects.map((p) => p.id).sort()).toEqual(['seoul', 'soba', 'thecapitol']);
    const owner = Object.fromEntries(scan.worktrees.map((w) => [w.path, w.projectId]));
    expect(owner).toEqual({
      [`${root}/Modular`]: 'soba',
      [`${root}/Modular-325`]: 'soba',
      [`${root}/Modular/.claude/worktrees/m0-3`]: 'soba',
      [`${root}/Seoul`]: 'seoul',
      [`${root}/TheCapitol`]: 'thecapitol',
      [`${root}/Modular-999`]: 'thecapitol',
    });
    const w325 = scan.worktrees.find((w) => w.path.endsWith('Modular-325'))!;
    expect(w325).toMatchObject({ branch: 'issue-325', issueN: 325, onDefault: false });
    expect(scan.worktrees.find((w) => w.path === `${root}/Modular`)).toMatchObject({
      branch: 'main',
      onDefault: true,
      issueN: null,
    });
  });

  it('applies names, Vault prefixes, hidden repos and two-way links', async () => {
    const scan = await scanRegistry(
      config({
        projects: { Modular: { name: 'Soba', vaultPrefixes: ['Soba ', 'Modular '] } },
        hidden: ['TheCapitol', 'Nowhere'],
        links: [['Modular', 'Seoul']],
      }),
    );
    const soba = scan.projects.find((p) => p.id === 'soba')!;
    expect(soba).toMatchObject({
      name: 'Soba',
      path: `${root}/Modular`,
      remote: 'https://github.com/someone/Soba.git',
      aliases: ['Soba ', 'Modular '],
      hidden: false,
      links: ['seoul'],
    });
    expect(scan.projects.find((p) => p.id === 'seoul')!.links).toEqual(['soba']);
    expect(scan.projects.find((p) => p.id === 'thecapitol')!.hidden).toBe(true);
    expect(scan.notes).toContain('hidden: "Nowhere" matches no repo');
  });
});

describe('registryCollector', () => {
  it('publishes the scan, then shows a new worktree within 5 s and drops a removed one', async () => {
    const store = Store.open({ path: ':memory:' });
    const patches: Patch[] = [];
    store.subscribe((p) => patches.push(p));
    const stop = await registryCollector({ home: root, config: config(), log: () => {} }).start(
      contextFor(store, 'registry'),
    );
    try {
      expect(Object.keys(store.snapshot().worktrees)).toHaveLength(6);

      const path = `${root}/Seoul-77`;
      const started = performance.now();
      await git(`${root}/Seoul`, 'worktree', 'add', '-q', '-b', 'issue-77', path);
      await waitFor(() => store.snapshot().worktrees[path] !== undefined);
      const latency = performance.now() - started;
      console.log(`new worktree reached the store in ${latency.toFixed(0)} ms`);
      expect(latency).toBeLessThan(5000);
      expect(store.snapshot().worktrees[path]).toMatchObject({ projectId: 'seoul', issueN: 77 });

      await git(`${root}/Seoul`, 'worktree', 'remove', path);
      await waitFor(() => store.snapshot().worktrees[path] === undefined);
      expect(patches.some((p) => p.event.kind === 'worktree.removed')).toBe(true);
    } finally {
      await stop();
      store.close();
    }
  }, 30_000);
});

describe('diffRegistry', () => {
  it('changes nothing when nothing changed, and keeps fields other collectors own', async () => {
    const store = Store.open({ path: ':memory:' });
    const scan = await scanRegistry(config());
    store.publishAll(diffRegistry(store.snapshot(), scan, [root]));
    expect(diffRegistry(store.snapshot(), scan, [root])).toEqual([]);

    const path = `${root}/Seoul`;
    store.publish({
      kind: 'worktree.upserted',
      worktree: { ...store.snapshot().worktrees[path]!, dirtyCount: 4 },
    });
    expect(diffRegistry(store.snapshot(), scan, [root])).toEqual([]);
    store.close();
  });

  it('removes only what lives under a root', () => {
    const store = Store.open({ path: ':memory:' });
    const project = { name: 'x', remote: null, aliases: [], hidden: false, links: [] };
    store.publishAll([
      { kind: 'project.upserted', project: { ...project, id: 'gone', path: `${root}/Gone` } },
      { kind: 'project.upserted', project: { ...project, id: 'demo', path: '~/dev/demo' } },
    ]);
    const events = diffRegistry(store.snapshot(), { projects: [], worktrees: [], notes: [] }, [
      root,
    ]);
    expect(events).toEqual([{ kind: 'project.removed', id: 'gone' }]);
    store.close();
  });
});

describe('signal.config.json', () => {
  it('accepts the default', () => {
    expect(validateRegistryConfig(DEFAULT_REGISTRY_CONFIG)).toEqual({
      ok: true,
      config: DEFAULT_REGISTRY_CONFIG,
    });
  });

  it('names every problem with its path', () => {
    const result = validateRegistryConfig({
      roots: [],
      hidden: 'ardour',
      links: [['Modular'], ['a', 'a']],
      projects: { Modular: { name: '', color: 'red' } },
      extra: 1,
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors).toEqual([
        'unknown key "extra"',
        'roots must name at least one folder',
        'hidden must be an array of strings',
        'links[0] must be a pair of repo names, like ["Modular", "Seoul"]',
        'links[1] links "a" to itself',
        'projects.Modular: unknown key "color"',
        'projects.Modular.name must be a non-empty string',
      ]);
  });

  it('writes the default on first run and falls back to it when the file is broken', () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    try {
      expect(loadRegistryConfig(home)).toMatchObject({
        config: DEFAULT_REGISTRY_CONFIG,
        errors: [],
      });
      expect(loadRegistryConfig(home).errors).toEqual([]);
      writeFileSync(join(home, 'signal.config.json'), '{ "roots": [1] }');
      expect(loadRegistryConfig(home)).toMatchObject({
        config: DEFAULT_REGISTRY_CONFIG,
        errors: ['roots[0] must be a non-empty string'],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('parsing', () => {
  it('reads porcelain, including detached and prunable entries', () => {
    const out = [
      'worktree C:/dev/Modular',
      'HEAD bb33',
      'branch refs/heads/master',
      '',
      'worktree C:/dev/Modular-nightly',
      'HEAD 95269db',
      'detached',
      '',
      'worktree C:/dev/Modular-old',
      'HEAD 1234',
      'branch refs/heads/issue-1',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\r\n');
    expect(parsePorcelain(out)).toEqual([
      { path: 'C:/dev/Modular', head: 'bb33', branch: 'master', bare: false, prunable: false },
      {
        path: 'C:/dev/Modular-nightly',
        head: '95269db',
        branch: null,
        bare: false,
        prunable: false,
      },
      { path: 'C:/dev/Modular-old', head: '1234', branch: 'issue-1', bare: false, prunable: true },
    ]);
  });

  it('finds issue numbers in branches and folder names, not in milestone names', () => {
    expect(issueNumber({ path: '/x/Modular-325', branch: 'issue-325' })).toBe(325);
    expect(issueNumber({ path: '/x/TheCapitol-410', branch: 'feature' })).toBe(410);
    expect(
      issueNumber({ path: '/x/wt/m0-4-registry-e01b4a', branch: 'claude/m0-4-registry-e01b4a' }),
    ).toBe(null);
    expect(
      issueNumber({ path: '/x/wt/m0-3-store-253489', branch: 'claude/m0-3-store-253489' }),
    ).toBe(null);
    expect(issueNumber({ path: '/x/Modular-nightly', branch: null })).toBe(null);
  });

  it('takes the repo name from https and ssh remotes', () => {
    expect(repoName('https://github.com/chrischaps/Soba.git')).toBe('Soba');
    expect(repoName('git@github.com:chrischaps/docs.chaps.dev.git')).toBe('docs.chaps.dev');
    expect(repoName(null)).toBe(null);
  });
});

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
