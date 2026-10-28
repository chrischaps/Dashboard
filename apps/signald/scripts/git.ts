// The git collector (#6), measured. Only reads the user's repos.
//   (no flag)        every shown repo from a real registry scan, with its sparkline and timing
//   --check <path>   one repo's weekly counts beside `git rev-list --count --since --until`
//   --latency        commit → git.updated in the store, on a throwaway repo in a temp folder
// Run: pnpm --filter @signal/signald git [--check ~/dev/TheCapitol | --latency] [--json]
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Project } from '@signal/shared';
import { gitCollector } from '../src/collectors/git.js';
import { contextFor } from '../src/collectors/collector.js';
import { readGitState, weekBounds } from '../src/git/read.js';
import {
  DEFAULT_LOCAL_CONFIG,
  DEFAULT_SHARED_CONFIG_PATH,
  mergeConfig,
  validateConfigLayer,
} from '../src/registry/config.js';
import { scanRegistry } from '../src/registry/scan.js';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const RUNS = 10;
const BLOCKS = ' ▁▂▃▄▅▆▇█';
const json = process.argv.includes('--json');
const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const check = flag('--check');
if (check) await compare(check.replace(/^~/, homedir()).replaceAll('\\', '/'));
else if (process.argv.includes('--latency')) await latency();
else await all();

function spark(weekly: number[]): string {
  const max = Math.max(1, ...weekly);
  return weekly.map((n) => BLOCKS[n === 0 ? 0 : Math.max(1, Math.round((n / max) * 8))]).join('');
}

async function compare(path: string) {
  const now = new Date();
  const state = await readGitState('check', path, now);
  if (!state) throw new Error(`${path}: git can't read it`);
  const bounds = weekBounds(now);
  const rows = [];
  for (let i = 0; i < state.weekly.length; i++) {
    // rev-list's --until is inclusive; the collector's week ends one second before next Monday.
    const since = bounds[i]!.toISOString();
    const until = new Date(bounds[i + 1]!.getTime() - 1000).toISOString();
    const r = await run('git', [
      '-C',
      path,
      'rev-list',
      '--count',
      '--branches',
      `--since=${since}`,
      `--until=${until}`,
    ]);
    rows.push({ since, until, collector: state.weekly[i]!, revList: Number(r.stdout.trim()) });
  }
  if (json) {
    console.log(JSON.stringify({ path, state, rows }, null, 2));
    return;
  }
  console.log(`${path}  ${spark(state.weekly)}  branch ${state.branch}, ${state.dirtyCount} dirty`);
  console.log(`last commit ${state.lastCommitAt}  ${state.lastCommitSubject}\n`);
  for (const row of rows)
    console.log(
      `${row.since.slice(0, 10)}  collector ${String(row.collector).padStart(4)}  ` +
        `rev-list ${String(row.revList).padStart(4)}  ${row.collector === row.revList ? 'match' : 'DIFF'}`,
    );
  const ok = rows.every((r) => r.collector === r.revList);
  console.log(`\n${ok ? 'all 8 weeks match' : 'MISMATCH'}`);
  if (!ok) process.exitCode = 1;
}

async function all() {
  const shared = validateConfigLayer(JSON.parse(readFileSync(DEFAULT_SHARED_CONFIG_PATH, 'utf8')));
  if (!shared.ok) throw new Error(shared.errors.join('\n'));
  const { config } = mergeConfig(shared.layer, DEFAULT_LOCAL_CONFIG);
  const scan = await scanRegistry(config);
  const shown = scan.projects.filter((p) => !p.hidden);
  const started = performance.now();
  const states = await Promise.all(
    shown.map(async (p: Project) => {
      const t = performance.now();
      const state = await readGitState(p.id, p.path);
      return { project: p, state, ms: performance.now() - t };
    }),
  );
  const total = performance.now() - started;
  if (json) {
    console.log(JSON.stringify({ total, states }, null, 2));
    return;
  }
  for (const { project, state, ms } of states.sort((a, b) =>
    (b.state?.lastCommitAt ?? '').localeCompare(a.state?.lastCommitAt ?? ''),
  ))
    console.log(
      `${project.name.padEnd(24)} ${state ? spark(state.weekly) : '????????'}  ` +
        `${(state?.lastCommitAt ?? '-').slice(0, 16).padEnd(16)}  ` +
        `${String(state?.dirtyCount ?? '-').padStart(4)} dirty  ${(state?.branch ?? '(detached)').padEnd(20)} ${ms.toFixed(0).padStart(5)} ms`,
    );
  console.log(`\n${shown.length} repos read in ${total.toFixed(0)} ms (all at once)`);
}

async function latency() {
  const root = realpathSync
    .native(mkdtempSync(join(tmpdir(), 'signal-git-latency-')))
    .replaceAll('\\', '/');
  const git = (cwd: string, ...args: string[]) =>
    run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  const repo = `${root}/Throwaway`;
  mkdirSync(repo);
  await git(repo, 'init', '-q', '-b', 'main');
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');

  const store = Store.open({ path: ':memory:' });
  store.publish({
    kind: 'project.upserted',
    project: {
      id: 'throwaway',
      name: 'Throwaway',
      path: repo,
      remote: null,
      aliases: [],
      hidden: false,
      links: [],
    },
  });
  const stop = await gitCollector({ log: () => {} }).start(contextFor(store, 'git'));
  const waitFor = async (check: () => boolean) => {
    while (!check()) await new Promise((r) => setTimeout(r, 5));
  };
  await waitFor(() => store.snapshot().git.throwaway?.lastCommitSubject === 'first');
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const subject = `commit ${i}`;
    // From the moment `git commit` starts, so the time git itself takes is counted too.
    const t = performance.now();
    await git(repo, 'commit', '-q', '--allow-empty', '-m', subject);
    await waitFor(() => store.snapshot().git.throwaway?.lastCommitSubject === subject);
    times.push(performance.now() - t);
  }
  await stop();
  store.close();
  rmSync(root, { recursive: true, force: true });
  const s = [...times].sort((a, b) => a - b);
  console.log(
    `commit → git.updated in the store: median ${s[Math.floor(s.length / 2)]!.toFixed(0)} ms, ` +
      `max ${s[s.length - 1]!.toFixed(0)} ms  [${times.map((x) => x.toFixed(0)).join(', ')}]`,
  );
  if (json) console.log(JSON.stringify({ times }));
}
