import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Patch } from '@signal/shared';
import { diffRegistry, registryCollector } from '../collectors/registry.js';
import { contextFor } from '../collectors/collector.js';
import { run } from '../run.js';
import { Store } from '../store/store.js';
import {
  BUILT_IN_CONFIG,
  DEFAULT_LOCAL_CONFIG,
  FORMER_SHARED_CONFIG_PATH,
  adoptSharedConfig,
  describeSources,
  guessRoots,
  loadRegistryConfig,
  mergeConfig,
  mergePolicyFor,
  projectConfigFor,
  validateConfigLayer,
  writeAgentBudget,
  writeHidden,
  type RegistryConfig,
} from './config.js';
import { issueNumber, parsePorcelain, repoId, scanRegistry } from './scan.js';

// Everything here happens in a temp folder: the user's ~/dev is never touched.
let root: string;
let elsewhere: string;
const git = async (cwd: string, ...args: string[]) => {
  const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const newRepo = async (name: string, remote?: string, under = root) => {
  const dir = `${under}/${name}`;
  mkdirSync(dir);
  await git(dir, 'init', '-q', '-b', 'main');
  await git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  if (remote) await git(dir, 'remote', 'add', 'origin', remote);
  return dir;
};
const config = (overrides: Partial<RegistryConfig> = {}): RegistryConfig => ({
  ...BUILT_IN_CONFIG,
  roots: [root],
  ...overrides,
});
const SOBA = 'someone/soba';
const SEOUL = 'someone/seoul';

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
    `${modular}/.claude/worktrees/store`,
  );
  await newRepo('Seoul', 'git@github.com:someone/Seoul.git');
  const capitol = await newRepo('TheCapitol');
  // Named like a Modular worktree, but git says it's TheCapitol's.
  await git(capitol, 'worktree', 'add', '-q', '-b', 'feature', `${root}/Modular-999`);
  mkdirSync(`${root}/not-a-repo`);

  // Another machine's ~/dev: the same Soba repo, cloned under a different name and URL form.
  elsewhere = realpathSync
    .native(mkdtempSync(join(tmpdir(), 'signal-laptop-')))
    .replaceAll('\\', '/');
  const laptop = await newRepo('soba-laptop', 'ssh://git@github.com/Someone/Soba', elsewhere);
  await git(laptop, 'worktree', 'add', '-q', '-b', 'issue-400', `${elsewhere}/soba-400`);
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

describe('scanRegistry', () => {
  it('groups worktrees by what git says, not by folder name', async () => {
    const scan = await scanRegistry(config());
    expect(scan.projects.map((p) => p.id).sort()).toEqual([SEOUL, SOBA, 'thecapitol']);
    const owner = Object.fromEntries(scan.worktrees.map((w) => [w.path, w.projectId]));
    expect(owner).toEqual({
      [`${root}/Modular`]: SOBA,
      [`${root}/Modular-325`]: SOBA,
      [`${root}/Modular/.claude/worktrees/store`]: SOBA,
      [`${root}/Seoul`]: SEOUL,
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

  it('gives the same remote in two differently named folders one project id', async () => {
    const desktop = await scanRegistry(config());
    const laptop = await scanRegistry(config({ roots: [elsewhere] }));
    expect(laptop.projects.map((p) => p.id)).toEqual([SOBA]);
    expect(desktop.projects.find((p) => p.path.endsWith('/Modular'))!.id).toBe(SOBA);

    // Both clones on one machine are still one project, holding both clones' worktrees.
    const both = await scanRegistry(config({ roots: [root, elsewhere] }));
    expect(both.projects.filter((p) => p.id === SOBA)).toHaveLength(1);
    const issues = both.worktrees.filter((w) => w.projectId === SOBA).map((w) => w.issueN);
    expect(issues.sort()).toEqual([325, 400, null, null, null]);
    expect(both.notes.some((n) => n.startsWith(`${SOBA} is cloned 2 times`))).toBe(true);
  });

  it('falls back to the folder name for a repo with no remote', async () => {
    const scan = await scanRegistry(config());
    expect(scan.projects.find((p) => p.path === `${root}/TheCapitol`)).toMatchObject({
      id: 'thecapitol',
      name: 'TheCapitol',
      remote: null,
    });
  });

  it('keys config on the repo id or a folder name, the id winning', async () => {
    const scan = await scanRegistry(
      config({
        projects: {
          Modular: { name: 'Modular', vaultPrefixes: ['Modular '] },
          [SOBA]: { name: 'Soba' },
        },
        hidden: ['TheCapitol'],
        links: [[SOBA, 'Seoul']],
      }),
    );
    expect(scan.projects.find((p) => p.id === SOBA)).toMatchObject({
      name: 'Soba',
      aliases: ['Modular '],
      links: [SEOUL],
    });
    expect(scan.projects.find((p) => p.id === 'thecapitol')!.hidden).toBe(true);
  });

  it('applies names, Vault prefixes, hidden repos and two-way links', async () => {
    const scan = await scanRegistry(
      config({
        projects: { Modular: { name: 'Soba', vaultPrefixes: ['Soba ', 'Modular '] } },
        hidden: ['TheCapitol', 'Nowhere'],
        links: [['Modular', 'Seoul']],
      }),
    );
    const soba = scan.projects.find((p) => p.id === SOBA)!;
    expect(soba).toMatchObject({
      name: 'Soba',
      path: `${root}/Modular`,
      remote: 'https://github.com/someone/Soba.git',
      aliases: ['Soba ', 'Modular '],
      hidden: false,
      links: [SEOUL],
    });
    expect(scan.projects.find((p) => p.id === SEOUL)!.links).toEqual([SOBA]);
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
      expect(store.snapshot().worktrees[path]).toMatchObject({ projectId: SEOUL, issueN: 77 });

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

    // The default branch is the GitHub collector's (#200): a scan neither drops nor re-sends it.
    const id = scan.projects[0]!.id;
    store.publish({
      kind: 'project.upserted',
      project: { ...store.snapshot().projects[id]!, defaultBranch: 'master' },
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

describe('signal.config.json and config.local.json', () => {
  it('accepts the shipped shared file and the default local file', () => {
    const shipped = JSON.parse(readFileSync(FORMER_SHARED_CONFIG_PATH, 'utf8'));
    expect(validateConfigLayer(shipped).ok).toBe(true);
    expect(validateConfigLayer(DEFAULT_LOCAL_CONFIG)).toEqual({
      ok: true,
      layer: DEFAULT_LOCAL_CONFIG,
    });
  });

  it('names every problem with its path', () => {
    const result = validateConfigLayer({
      roots: [],
      vault: 3,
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
        'vault must be a folder path, or null',
        'hidden must be an array of strings',
        'links[0] must be a pair of repos, like ["you/app", "you/library"]',
        'links[1] links "a" to itself',
        'projects["Modular"]: unknown key "color"',
        'projects["Modular"].name must be a non-empty string',
      ]);
  });

  it("checks a project's merge method and branch deletion (#80)", () => {
    expect(
      validateConfigLayer({
        projects: {
          a: { mergeMethod: 'rebase', deleteBranch: true },
          b: { mergeMethod: 'squash' },
        },
      }),
    ).toEqual({
      ok: true,
      layer: {
        projects: {
          a: { mergeMethod: 'rebase', deleteBranch: true },
          b: { mergeMethod: 'squash' },
        },
      },
    });
    const bad = validateConfigLayer({
      projects: { a: { mergeMethod: 'squash --admin', deleteBranch: 'yes' } },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(bad.errors).toEqual([
        'projects["a"].mergeMethod must be one of squash, merge, rebase',
        'projects["a"].deleteBranch must be true or false',
      ]);
  });

  it('leaves 1,500 GitHub points for agents unless githubReserve says otherwise (#179)', () => {
    expect(BUILT_IN_CONFIG.githubReserve).toBe(1_500);
    expect(mergeConfig({}, { githubReserve: 800 }).config.githubReserve).toBe(800);
    expect(validateConfigLayer({ githubReserve: 0 })).toEqual({
      ok: true,
      layer: { githubReserve: 0 },
    });
    for (const bad of [-1, 2.5, '1500', null])
      expect(validateConfigLayer({ githubReserve: bad })).toEqual({
        ok: false,
        errors: ['githubReserve must be a whole number of GitHub points, 0 or more'],
      });
  });

  it('keeps 60 GB free, and makes room until 150 GB is, unless keepFree says otherwise (#351)', () => {
    expect(BUILT_IN_CONFIG.keepFree).toEqual({ belowGb: 60, untilGb: 150 });
    const layer = (keepFree: unknown) => validateConfigLayer({ keepFree });
    for (const ok of ['off', { belowGb: 20.5, untilGb: 40 }])
      expect(layer(ok)).toEqual({ ok: true, layer: { keepFree: ok } });
    for (const bad of [
      null,
      60,
      'on',
      { belowGb: 60 },
      { belowGb: 150, untilGb: 60 },
      { belowGb: 60, untilGb: 60 },
      { belowGb: 0, untilGb: 60 },
      { belowGb: '60', untilGb: 150 },
      { belowGb: 60, untilGb: 150, drive: 'C:' },
    ])
      expect(layer(bad).ok).toBe(false);
    // One layer's pair wins whole: a trigger from one file never meets a goal from the other.
    expect(
      mergeConfig({ keepFree: { belowGb: 10, untilGb: 20 } }, { keepFree: 'off' }).config.keepFree,
    ).toBe('off');
  });

  it('defaults a merge to squash, keeping the branch, and finds a project by id or folder', () => {
    const config = {
      projects: {
        'chrischaps/soba': { mergeMethod: 'merge' as const },
        Modular: { deleteBranch: true },
      },
    };
    expect(mergePolicyFor(projectConfigFor(config, 'chrischaps/dashboard'))).toEqual({
      method: 'squash',
      deleteBranch: false,
    });
    expect(mergePolicyFor(projectConfigFor(config, 'chrischaps/Soba', 'Modular'))).toEqual({
      method: 'merge',
      deleteBranch: true,
    });
  });

  it('lets a local value override the shared one, field by field', () => {
    const { config, sources } = mergeConfig(
      {
        roots: ['D:/code'],
        hidden: ['ardour/ardour'],
        projects: { [SOBA]: { name: 'Soba', vaultPrefixes: ['Soba '] } },
      },
      { roots: ['~/dev'], projects: { [SOBA]: { name: 'Soba (laptop)' } } },
    );
    expect(config).toEqual({
      roots: ['~/dev'],
      vault: BUILT_IN_CONFIG.vault,
      presentations: null,
      hidden: ['ardour/ardour'],
      links: [],
      projects: { [SOBA]: { name: 'Soba (laptop)', vaultPrefixes: ['Soba '] } },
      hydrateVault: false,
      laptop: null,
      agentBudget: null,
      githubReserve: BUILT_IN_CONFIG.githubReserve,
      keepFree: BUILT_IN_CONFIG.keepFree,
      remoteHosts: [],
      peers: [],
    });
    expect(sources).toEqual({
      roots: 'local',
      vault: 'built-in',
      presentations: 'built-in',
      hidden: 'shared',
      links: 'built-in',
      projects: 'shared+local',
      hydrateVault: 'built-in',
      laptop: 'built-in',
      agentBudget: 'built-in',
      githubReserve: 'built-in',
      keepFree: 'built-in',
      remoteHosts: 'built-in',
      peers: 'built-in',
    });
  });

  it('writes the local file on first run, skips a broken file and says where values came from', () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    const shared = join(home, 'shared.json');
    try {
      writeFileSync(shared, JSON.stringify({ roots: ['D:/code'], hidden: ['x/y'] }));
      const first = loadRegistryConfig(home, shared, home);
      expect(JSON.parse(readFileSync(join(home, 'config.local.json'), 'utf8'))).toEqual(
        DEFAULT_LOCAL_CONFIG,
      );
      expect(first.problems).toEqual([]);
      expect(first.config.roots).toEqual(DEFAULT_LOCAL_CONFIG.roots);
      expect(first.config.hidden).toEqual(['x/y']);
      expect(describeSources(first).split('\n')).toEqual([
        `roots    ← ${join(home, 'config.local.json')}`,
        'vault    ← built-in default',
        'presentations ← built-in default',
        `hidden   ← ${shared}`,
        'links    ← built-in default',
        'projects ← built-in default',
        'hydrateVault ← built-in default',
        'laptop   ← built-in default',
        'agentBudget ← built-in default',
        'githubReserve ← built-in default',
        'keepFree ← built-in default',
        'remoteHosts ← built-in default',
        'peers    ← built-in default',
      ]);

      writeFileSync(join(home, 'config.local.json'), '{ "roots": [1] }');
      const broken = loadRegistryConfig(home, shared);
      expect(broken.config.roots).toEqual(['D:/code']);
      expect(broken.problems).toHaveLength(1);
      expect(broken.problems[0]).toContain('roots[0] must be a non-empty string');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('a machine that is nobody in particular', () => {
  const homes: string[] = [];
  const temp = () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    homes.push(home);
    return home;
  };
  const repo = (home: string, path: string) =>
    mkdirSync(join(home, path, '.git'), { recursive: true });
  afterAll(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));

  it('has no Vault and no presentations until one is chosen', () => {
    const home = temp();
    const { config, problems } = loadRegistryConfig(join(home, '.signal'), undefined, home);
    expect(config).toMatchObject({ vault: null, presentations: null, hidden: [], projects: {} });
    expect(problems).toEqual([]);
  });

  it('scans the usual folders that hold repos, and only those', () => {
    const home = temp();
    expect(guessRoots(home)).toEqual(['~/dev']);
    repo(home, 'code/app');
    repo(home, 'Documents/GitHub/site');
    mkdirSync(join(home, 'projects', 'not-a-repo'), { recursive: true });
    expect(guessRoots(home)).toEqual(['~/code', '~/Documents/GitHub']);
    const { config } = loadRegistryConfig(join(home, '.signal'), undefined, home);
    expect(config.roots).toEqual(['~/code', '~/Documents/GitHub']);
  });

  it('takes null for a folder nobody keeps, and presentations only in a Presentations folder', () => {
    expect(validateConfigLayer({ vault: null, presentations: null }).ok).toBe(true);
    expect(validateConfigLayer({ presentations: '~/x/Presentations/' }).ok).toBe(true);
    expect(validateConfigLayer({ presentations: '~/x/Slides' })).toEqual({
      ok: false,
      errors: ['presentations must be a path to a folder called Presentations, or null'],
    });
  });

  it('says so when a shared file named by hand is missing, but not the one it might have', () => {
    const home = temp();
    expect(loadRegistryConfig(home, undefined, home).problems).toEqual([]);
    expect(loadRegistryConfig(home, join(home, 'synced.json'), home).problems).toHaveLength(1);
  });
});

describe('moving the shared config out of the repo', () => {
  const setup = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'signal-adopt-'));
    const home = join(dir, 'home');
    mkdirSync(home);
    writeFileSync(join(dir, 'signal.config.json'), '{ "hidden": ["x/y"] }');
    for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
    return { home, from: join(dir, 'signal.config.json'), to: join(home, 'signal.config.json') };
  };

  it('copies it once for an install that ran before, which then reads the same settings', () => {
    const { home, from, to } = setup({ 'config.local.json': '{ "roots": ["~/dev"] }' });
    expect(adoptSharedConfig(home, from)).toBe(to);
    expect(loadRegistryConfig(home).config.hidden).toEqual(['x/y']);
    writeFileSync(to, '{ "hidden": [] }');
    expect(adoptSharedConfig(home, from)).toBeNull();
    expect(loadRegistryConfig(home).config.hidden).toEqual([]);
  });

  it("never gives a fresh clone the settings that came with it, nor fails when they're gone", () => {
    const fresh = setup({});
    expect(adoptSharedConfig(fresh.home, fresh.from)).toBeNull();
    // Nor on its second start, when it has run before.
    loadRegistryConfig(fresh.home);
    expect(adoptSharedConfig(fresh.home, fresh.from)).toBeNull();
    expect(loadRegistryConfig(fresh.home).config.hidden).toEqual([]);
    const later = setup({ 'config.local.json': '{}' });
    expect(adoptSharedConfig(later.home, join(later.home, 'nope.json'))).toBeNull();
  });
});

describe('hiding a project from the UI (#154)', () => {
  // A machine's Signal home and a shared file, in a temp folder of their own.
  const homes: string[] = [];
  const setup = (local: unknown, shared: unknown = { hidden: ['ardour/ardour'] }) => {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    homes.push(home);
    const sharedPath = join(home, 'signal.config.json');
    writeFileSync(sharedPath, JSON.stringify(shared));
    const localPath = join(home, 'config.local.json');
    if (local !== undefined)
      writeFileSync(localPath, typeof local === 'string' ? local : JSON.stringify(local));
    const read = () => JSON.parse(readFileSync(localPath, 'utf8')) as Record<string, unknown>;
    return { home, sharedPath, localPath, read };
  };
  afterAll(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));
  const soba = { id: SOBA, labels: ['Soba', 'Modular'] };

  it('adds the id, keeping the other fields and the shared list on the first write', () => {
    const { home, sharedPath, read } = setup({ roots: ['D:/code'], agentBudget: 3 });
    const written = writeHidden(home, soba, true, sharedPath);
    expect(written).toMatchObject({ ok: true, hidden: ['ardour/ardour', SOBA] });
    expect(read()).toEqual({ roots: ['D:/code'], agentBudget: 3, hidden: ['ardour/ardour', SOBA] });
    // The merged list is what scan applies: the shared repo is still hidden.
    expect(loadRegistryConfig(home, sharedPath).config.hidden).toEqual(['ardour/ardour', SOBA]);
  });

  it('writes nothing twice, and starts a missing file from the defaults', () => {
    const { home, sharedPath, read } = setup(undefined);
    writeHidden(home, soba, true, sharedPath);
    writeHidden(home, soba, true, sharedPath);
    expect(read()).toEqual({ ...DEFAULT_LOCAL_CONFIG, hidden: ['ardour/ardour', SOBA] });
  });

  it('removes every entry that names the project, by id, name or folder, any case', () => {
    const { home, sharedPath, read } = setup({
      hidden: ['x/y', 'someone/SOBA', 'modular', 'Soba'],
    });
    const written = writeHidden(home, soba, false, sharedPath);
    expect(written).toMatchObject({ ok: true, hidden: ['x/y'] });
    expect(read().hidden).toEqual(['x/y']);
  });

  it('brings back a repo the shared file hides, on this machine only', () => {
    const { home, sharedPath, read } = setup(
      { roots: ['~/dev'] },
      { hidden: ['ardour/ardour', SOBA] },
    );
    writeHidden(home, soba, false, sharedPath);
    expect(read().hidden).toEqual(['ardour/ardour']);
    expect(JSON.parse(readFileSync(sharedPath, 'utf8'))).toEqual({
      hidden: ['ardour/ardour', SOBA],
    });
  });

  it("leaves a file that doesn't parse or validate alone, and says so", () => {
    for (const bad of ['{ "roots": ', '[1, 2]', JSON.stringify({ hidden: 'soba' })]) {
      const { home, sharedPath, localPath } = setup(bad);
      const written = writeHidden(home, soba, true, sharedPath);
      expect(written.ok).toBe(false);
      if (!written.ok) expect(written.error).toContain('so it was left alone');
      expect(readFileSync(localPath, 'utf8')).toBe(bad);
    }
  });

  it('keeps writing the budget the same way (#133)', () => {
    const { home, read } = setup({ roots: ['D:/code'], hidden: ['x/y'] });
    expect(writeAgentBudget(home, 4)).toMatchObject({ ok: true });
    expect(read()).toEqual({ roots: ['D:/code'], hidden: ['x/y'], agentBudget: 4 });
    expect(writeAgentBudget(home, 0).ok).toBe(false);
  });

  it('the registry applies it on reload, and again after a restart', async () => {
    const { home, sharedPath } = setup({ roots: [root] });
    const store = Store.open({ path: ':memory:' });
    const start = () => {
      const registry = registryCollector({ home, sharedConfigPath: sharedPath, log: () => {} });
      return { registry, stop: registry.start(contextFor(store, 'registry')) };
    };
    const first = start();
    const stop = await first.stop;
    try {
      expect(store.snapshot().projects[SOBA]?.hidden).toBe(false);
      writeHidden(home, soba, true, sharedPath);
      first.registry.reload();
      await vi.waitFor(() => expect(store.snapshot().projects[SOBA]?.hidden).toBe(true), {
        timeout: 5_000,
      });
    } finally {
      await stop();
    }
    // A restart reads the file: still hidden. Then brought back.
    const second = start();
    const stopAgain = await second.stop;
    try {
      expect(store.snapshot().projects[SOBA]?.hidden).toBe(true);
      writeHidden(home, soba, false, sharedPath);
      second.registry.reload();
      await vi.waitFor(() => expect(store.snapshot().projects[SOBA]?.hidden).toBe(false), {
        timeout: 5_000,
      });
    } finally {
      await stopAgain();
      store.close();
    }
  }, 30_000);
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

  it('reads the issue in a worktree Signal launched, never its random suffix (#310)', () => {
    const launched = (name: string, branch: string | null = `worktree-${name}`) =>
      issueNumber({ path: `/x/Flint/.claude/worktrees/${name}`, branch });
    // An all-digit suffix was read as the issue: #6951 for a worktree launched for #804.
    expect(launched('signal-804-6951')).toBe(804);
    expect(launched('signal-504-c70e')).toBe(504);
    expect(launched('signal-53-6596', null)).toBe(53);
    // Several issues, or a skill's worktree: no one issue.
    expect(launched('signal-12-13-ab12')).toBe(null);
    expect(launched('signal-sweep-ab12')).toBe(null);
    // A claim renamed the branch: that wins.
    expect(launched('signal-470-76aa', 'issue-470')).toBe(470);
    // A folder renamed by hand still reads by its branch.
    expect(issueNumber({ path: '/x/wt/mine', branch: 'worktree-signal-88-0f0f' })).toBe(88);
  });

  it('normalizes every remote form to owner/repo, and a local path to nothing', () => {
    expect(repoId('https://github.com/chrischaps/Soba.git')).toBe(
      SOBA.replace('someone', 'chrischaps'),
    );
    expect(repoId('https://github.com/chrischaps/Soba/')).toBe('chrischaps/soba');
    expect(repoId('git@github.com:chrischaps/docs.chaps.dev.git')).toBe(
      'chrischaps/docs.chaps.dev',
    );
    expect(repoId('ssh://git@github.com:22/ChrisChaps/Flint')).toBe('chrischaps/flint');
    expect(repoId('C:/Users/chris/dev/Soba')).toBe(null);
    expect(repoId('../Soba')).toBe(null);
    expect(repoId(null)).toBe(null);
  });
});

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
