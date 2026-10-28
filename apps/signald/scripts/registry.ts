// The project registry (#4), measured. With no flag it scans the real roots with the repo's
// signal.config.json and the default local layer, and prints what it found; it only reads
// (git worktree list, git config) and writes nothing, not even ~/.signal/config.local.json.
// With --latency it times `git worktree add` → the worktree in the store, on a throwaway repo in
// a temp folder, never one of yours. Run: pnpm --filter @signal/signald registry [--latency] [--json]
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryCollector } from '../src/collectors/registry.js';
import { contextFor } from '../src/collectors/collector.js';
import {
  BUILT_IN_CONFIG,
  DEFAULT_LOCAL_CONFIG,
  DEFAULT_SHARED_CONFIG_PATH,
  mergeConfig,
  validateConfigLayer,
} from '../src/registry/config.js';
import { scanRegistry } from '../src/registry/scan.js';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const RUNS = 10;

if (process.argv.includes('--latency')) await latency();
else await scan();

async function scan() {
  const shared = validateConfigLayer(JSON.parse(readFileSync(DEFAULT_SHARED_CONFIG_PATH, 'utf8')));
  if (!shared.ok) throw new Error(shared.errors.join('\n'));
  const { config } = mergeConfig(shared.layer, DEFAULT_LOCAL_CONFIG);
  const started = performance.now();
  const result = await scanRegistry(config);
  const ms = performance.now() - started;
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ms, ...result }, null, 2));
    return;
  }
  for (const project of result.projects) {
    const worktrees = result.worktrees.filter((w) => w.projectId === project.id);
    const flags = [
      project.hidden && 'hidden',
      project.links.length && `↔ ${project.links.join(', ')}`,
    ]
      .filter(Boolean)
      .join(' · ');
    console.log(
      `${project.name.padEnd(28)} ${project.id.padEnd(46)} ${String(worktrees.length).padStart(2)} wt  ${flags}`,
    );
    for (const w of worktrees.slice(1)) console.log(`    ${w.branch ?? '(detached)'}  ${w.path}`);
  }
  const shown = result.projects.filter((p) => !p.hidden);
  console.log(
    `\n${result.projects.length} repos (${shown.length} shown), ${result.worktrees.length} worktrees ` +
      `(${result.worktrees.length - result.projects.length} linked), scanned in ${ms.toFixed(0)} ms`,
  );
  for (const note of result.notes) console.log(`note: ${note}`);
}

async function latency() {
  const root = realpathSync
    .native(mkdtempSync(join(tmpdir(), 'signal-latency-')))
    .replaceAll('\\', '/');
  const git = (cwd: string, ...args: string[]) =>
    run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  const repo = `${root}/Throwaway`;
  mkdirSync(repo);
  await git(repo, 'init', '-q', '-b', 'main');
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');

  const store = Store.open({ path: ':memory:' });
  const config = { ...BUILT_IN_CONFIG, roots: [root] };
  const stop = await registryCollector({ home: root, config, log: () => {} }).start(
    contextFor(store, 'registry'),
  );
  const added: number[] = [];
  const removed: number[] = [];
  const waitFor = async (check: () => boolean) => {
    while (!check()) await new Promise((r) => setTimeout(r, 5));
  };
  for (let i = 0; i < RUNS; i++) {
    // Alternate a sibling folder (seen by the root watch) and a nested .claude/worktrees one
    // (seen only through .git/worktrees).
    const path = i % 2 ? `${repo}/.claude/worktrees/w${i}` : `${root}/Throwaway-${i}`;
    let t = performance.now();
    await git(repo, 'worktree', 'add', '-q', '-b', `issue-${i}`, path);
    await waitFor(() => store.snapshot().worktrees[path] !== undefined);
    added.push(performance.now() - t);
    t = performance.now();
    await git(repo, 'worktree', 'remove', path);
    await waitFor(() => store.snapshot().worktrees[path] === undefined);
    removed.push(performance.now() - t);
  }
  await stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
  const fmt = (xs: number[]) => xs.map((x) => x.toFixed(0)).join(', ');
  const stats = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return `median ${s[Math.floor(s.length / 2)]!.toFixed(0)} ms, max ${s[s.length - 1]!.toFixed(0)} ms`;
  };
  console.log(`worktree add → in the store:      ${stats(added)}  [${fmt(added)}]`);
  console.log(`worktree remove → out of the store: ${stats(removed)}  [${fmt(removed)}]`);
  if (process.argv.includes('--json')) console.log(JSON.stringify({ added, removed }));
}
