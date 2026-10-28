// The claims collector (#8), measured. With no flag it lists the claims on the real repos' origins:
// `git ls-remote` and `gh api` only, nothing is pushed, deleted or written. With --latency it runs
// the real daemon on port 4323 against a throwaway origin (a bare repo in a temp folder, never one
// of yours) and times a claim pushed and deleted from a second clone until its patch arrives on
// /events. Run: pnpm --filter @signal/signald claims [--latency] [--json]
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import type { Patch } from '@signal/shared';
import { listClaims, readHolder } from '../src/collectors/claims.js';
import {
  DEFAULT_LOCAL_CONFIG,
  DEFAULT_SHARED_CONFIG_PATH,
  mergeConfig,
  validateConfigLayer,
} from '../src/registry/config.js';
import { scanRegistry } from '../src/registry/scan.js';
import { run } from '../src/run.js';

const RUNS = 10;
const PORT = 4323;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

if (process.argv.includes('--latency')) await latency();
else await today();

async function today() {
  const shared = validateConfigLayer(JSON.parse(readFileSync(DEFAULT_SHARED_CONFIG_PATH, 'utf8')));
  if (!shared.ok) throw new Error(shared.errors.join('\n'));
  const { config } = mergeConfig(shared.layer, DEFAULT_LOCAL_CONFIG);
  const { projects } = await scanRegistry(config);
  const rows = [];
  for (const project of projects.filter((p) => !p.hidden && p.remote)) {
    const claims = await listClaims(project, run);
    for (const claim of claims ?? []) {
      const holder = await readHolder(project, claim, run);
      rows.push({ project: project.id, n: claim.n, sha: claim.sha.slice(0, 7), holder });
    }
    if (claims === null) rows.push({ project: project.id, n: null, holder: 'ls-remote failed' });
  }
  if (process.argv.includes('--json')) return console.log(JSON.stringify(rows, null, 2));
  for (const r of rows) console.log(JSON.stringify(r));
  console.log(`${rows.length} claims across ${projects.length} repos`);
}

async function latency() {
  const root = realpathSync
    .native(mkdtempSync(join(tmpdir(), 'signal-claims-')))
    .replaceAll('\\', '/');
  const home = `${root}/home`;
  const dev = `${root}/dev`;
  mkdirSync(home);
  mkdirSync(dev);
  writeFileSync(`${home}/config.local.json`, JSON.stringify({ roots: [dev] }));
  const git = async (cwd: string, ...args: string[]) => {
    const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  await run('git', ['init', '-q', '--bare', '-b', 'main', `${root}/origin.git`]);
  await run('git', ['clone', '-q', `${root}/origin.git`, `${dev}/watcher`]);
  await run('git', ['clone', '-q', `${root}/origin.git`, `${root}/agent`]);
  mkdirSync(`${dev}/watcher/scripts`);
  writeFileSync(`${dev}/watcher/scripts/issue.sh`, '#!/bin/sh\n');

  const daemon = execa(process.execPath, ['--import', 'tsx', 'src/main.ts', '--port', `${PORT}`], {
    env: { SIGNAL_HOME: home },
    shell: false,
    reject: false,
  });
  const log: string[] = [];
  daemon.stdout.on('data', (d: Buffer) => log.push(d.toString()));
  daemon.stderr.on('data', (d: Buffer) => log.push(d.toString()));
  const results: { n: number; takenMs: number; releasedMs: number }[] = [];
  try {
    for (let i = 0; i < 100 && !log.join('').includes('Open Signal'); i++) await sleep(100);
    const token = readFileSync(`${home}/token`, 'utf8').trim();
    const patches = await subscribe(`http://127.0.0.1:${PORT}/events?token=${token}`);
    await sleep(2000); // let the registry find the watcher clone and claims ask it once

    for (let i = 0; i < RUNS; i++) {
      const n = 100 + i;
      // Jitter so the pushes don't line up with the 30 s poll.
      await sleep(Math.random() * 30_000);
      const sha = await git(`${root}/agent`, 'commit-tree', EMPTY_TREE, '-m', `agent: lab-${i}`);
      let t = performance.now();
      await git(`${root}/agent`, 'push', '-q', 'origin', `${sha}:refs/heads/claim/issue-${n}`);
      await patches.next((e) => e.kind === 'claim.taken' && e.n === n);
      const takenMs = performance.now() - t;
      await sleep(Math.random() * 30_000);
      t = performance.now();
      await git(`${root}/agent`, 'push', '-q', 'origin', `:refs/heads/claim/issue-${n}`);
      await patches.next((e) => e.kind === 'claim.released' && e.n === n);
      const releasedMs = performance.now() - t;
      results.push({ n, takenMs, releasedMs });
      console.log(
        `#${n}: taken in ${(takenMs / 1000).toFixed(1)} s, released in ${(releasedMs / 1000).toFixed(1)} s`,
      );
    }
    patches.close();
  } finally {
    daemon.kill();
    await sleep(500);
    rmSync(root, { recursive: true, force: true });
  }
  const all = results.flatMap((r) => [r.takenMs, r.releasedMs]).sort((a, b) => a - b);
  const median = all[Math.floor(all.length / 2)]!;
  console.log(
    JSON.stringify({ runs: results, medianMs: median, maxMs: all.at(-1), port: PORT }, null, 2),
  );
}

/** Reads `/events` and resolves `next(match)` when a matching patch arrives. */
async function subscribe(url: string) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal });
  if (!res.ok || !res.body) throw new Error(`/events: ${res.status}`);
  const seen: Patch['event'][] = [];
  const waiters: { match: (e: Patch['event']) => boolean; done: () => void }[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of res.body!) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (!block.includes('event: patch')) continue;
          const data = block.split('\n').find((l) => l.startsWith('data:'));
          const patch = JSON.parse(data!.slice(5)) as Patch;
          seen.push(patch.event);
          for (const w of [...waiters]) if (w.match(patch.event)) w.done();
        }
      }
    } catch {
      // aborted
    }
  })();
  return {
    next: (match: (e: Patch['event']) => boolean) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no patch within 60 s')), 60_000);
        const w = {
          match,
          done: () => {
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(w), 1);
            resolve();
          },
        };
        waiters.push(w);
      }),
    close: () => controller.abort(),
  };
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
