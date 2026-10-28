// Worktrees (#16): does the disk worker slow the daemon? Measures, on a throwaway repo, how
// long a commit takes to reach the store as `git.updated`, and how late the event loop runs,
// first with the disk worker idle, then while it walks real worktrees (read-only).
//   --walk <dir>   a folder to walk during the second pass; repeat it. Defaults to every
//                  ~/dev/TheCapitol* folder.
//   --runs N       commits per pass (default 20)
//   --unthrottled  also run a pass with the worker's naps turned off
// Run: pnpm --filter @signal/signald worktrees [--walk ~/dev/TheCapitol] [--json]
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { contextFor } from '../src/collectors/collector.js';
import { DiskSizer, type Size } from '../src/collectors/disk/sizer.js';
import { gitCollector } from '../src/collectors/git.js';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const json = process.argv.includes('--json');
const flags = (name: string) =>
  process.argv.flatMap((a, i) => (a === name && process.argv[i + 1] ? [process.argv[i + 1]!] : []));
const runs = Number(flags('--runs')[0] ?? 20);
const dev = join(homedir(), 'dev').replaceAll('\\', '/');
const walks = flags('--walk').map((p) => p.replace(/^~/, homedir()).replaceAll('\\', '/'));
if (walks.length === 0)
  for (const name of readdirSync(dev)) if (/^TheCapitol/.test(name)) walks.push(`${dev}/${name}`);

const root = realpathSync
  .native(mkdtempSync(join(tmpdir(), 'signal-worktrees-latency-')))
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
const stopGit = await gitCollector({ log: () => {} }).start(contextFor(store, 'git'));
const waitFor = async (check: () => boolean) => {
  while (!check()) await new Promise((r) => setTimeout(r, 5));
};
await waitFor(() => store.snapshot().git.throwaway?.lastCommitSubject === 'first');

interface Pass {
  name: string;
  times: number[];
  loopP50: number;
  loopP99: number;
  loopMax: number;
  walking: boolean;
}

let commit = 0;
async function pass(name: string, isWalking: () => boolean): Promise<Pass> {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const times: number[] = [];
  let walkingThroughout = true;
  for (let i = 0; i < runs; i++) {
    const subject = `commit ${commit++}`;
    const t = performance.now();
    await git(repo, 'commit', '-q', '--allow-empty', '-m', subject);
    await waitFor(() => store.snapshot().git.throwaway?.lastCommitSubject === subject);
    times.push(performance.now() - t);
    walkingThroughout &&= isWalking();
  }
  loop.disable();
  const ms = (ns: number) => ns / 1e6;
  return {
    name,
    times,
    loopP50: ms(loop.percentile(50)),
    loopP99: ms(loop.percentile(99)),
    loopMax: ms(loop.max),
    walking: walkingThroughout,
  };
}

async function walkingPass(name: string, pauseMs: number) {
  const sizer = new DiskSizer({ pauseMs, cacheMs: 0 });
  const sizes: Size[] = [];
  sizer.onSize((s) => sizes.push(s));
  for (const w of walks) sizer.measure(w);
  const result = await pass(name, () => sizer.pending > 0);
  const started = performance.now();
  await waitFor(() => sizer.pending === 0);
  const tail = performance.now() - started;
  await sizer.stop();
  return { result, sizes, tail };
}

const idle = await pass('disk worker idle', () => false);
const throttled = await walkingPass('walking, throttled (default)', 2);
const unthrottled = process.argv.includes('--unthrottled')
  ? await walkingPass('walking, no naps', 0)
  : null;
// Idle once more at the end, so warm-up in the first pass doesn't flatter the walking ones.
const idleAgain = await pass('disk worker idle, again', () => false);

await stopGit();
store.close();
rmSync(root, { recursive: true, force: true });

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return {
    median: s[Math.floor(s.length / 2)]!,
    p90: s[Math.floor(s.length * 0.9)]!,
    max: s.at(-1)!,
  };
};
const passes = [idle, throttled.result, unthrottled?.result, idleAgain].filter(
  (p): p is Pass => !!p,
);
for (const p of passes) {
  const t = stats(p.times);
  console.log(
    `${p.name.padEnd(30)} commit → git.updated median ${t.median.toFixed(0)} ms, p90 ${t.p90.toFixed(0)}, ` +
      `max ${t.max.toFixed(0)} · event loop delay p50 ${p.loopP50.toFixed(1)} ms, p99 ${p.loopP99.toFixed(1)}, ` +
      `max ${p.loopMax.toFixed(1)}${p.name.startsWith('walking') ? ` · walk ran throughout: ${p.walking}` : ''}`,
  );
}
const GB = 1024 ** 3;
for (const [label, w] of [
  ['throttled', throttled],
  ['no naps', unthrottled],
] as const) {
  if (!w) continue;
  const bytes = w.sizes.reduce((t, s) => t + s.bytes, 0);
  const files = w.sizes.reduce((t, s) => t + s.files, 0);
  const ms = w.sizes.reduce((t, s) => t + s.ms, 0);
  console.log(
    `walk (${label}): ${w.sizes.length} folders, ${(bytes / GB).toFixed(1)} GB, ${files} files in ${(ms / 1000).toFixed(1)} s`,
  );
  for (const s of w.sizes)
    console.log(
      `  ${s.path.padEnd(44)} ${(s.bytes / GB).toFixed(2).padStart(7)} GB ${String(s.files).padStart(8)} files ${(s.ms / 1000).toFixed(1).padStart(6)} s`,
    );
}
if (json)
  console.log(
    JSON.stringify({
      runs,
      walks,
      passes,
      throttled: throttled.sizes,
      unthrottled: unthrottled?.sizes ?? null,
    }),
  );
