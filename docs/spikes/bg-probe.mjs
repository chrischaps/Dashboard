// Spike #21: one trivial `claude --bg` session, start to `rm`, timed. For #22 and #23 to check
// the CLI still behaves as docs/spikes/claude-bg.md says (the output formats are not a contract).
//
// It launches with an argument array (no shell), reads the short id from stdout, polls
// `claude agents --json --all` until the session is listed and again until it is `done`, then
// stops and removes it. With --worktree it also checks that `rm` deleted the worktree and branch.
// It only ever stops or removes the session it started.
//
//   node docs/spikes/bg-probe.mjs [--worktree] [--runs 3]
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Signal's own subprocess rule (DESIGN §5): execa with argument arrays, never a shell.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execa } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);

const withWorktree = process.argv.includes('--worktree');
const runsAt = process.argv.indexOf('--runs');
const runs = runsAt > 0 ? Number(process.argv[runsAt + 1]) : 1;

// `backgrounded · 84ee74f4 · #21 spike probe A` (U+00B7 around the id).
const BACKGROUNDED = /^backgrounded · ([0-9a-f]{8}) · (.*)$/m;

const claude = (args) => execa('claude', args, { reject: false, windowsHide: true });
const agents = async () => JSON.parse((await execa('claude', ['agents', '--json', '--all'])).stdout);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
for (let i = 0; i < runs; i++) {
  const name = `#21 bg-probe ${Date.now().toString(36)}`;
  const worktree = `bg-probe-${Date.now().toString(36)}`;
  const args = ['--bg', '-n', name, '--model', 'haiku', '--permission-mode', 'dontAsk'];
  if (withWorktree) args.push('--worktree', worktree);
  args.push('Reply with the single word OK and stop.');

  const t0 = performance.now();
  const launch = await claude(args);
  const launchMs = performance.now() - t0;
  const id = launch.stdout.match(BACKGROUNDED)?.[1];
  if (launch.exitCode !== 0 || !id) {
    console.error(`launch failed (exit ${launch.exitCode}):\n${launch.stdout}${launch.stderr}`);
    process.exit(1);
  }

  let row;
  let listedMs;
  while (!row || row.state !== 'done') {
    row = (await agents()).find((a) => a.id === id);
    if (row && listedMs === undefined) listedMs = performance.now() - t0;
    if (performance.now() - t0 > 120_000) break;
    if (!row || row.state !== 'done') await sleep(250);
  }
  const doneMs = performance.now() - t0;
  const cwd = row?.cwd;

  const stop = await claude(['stop', id]);
  const rm = await claude(['rm', id]);
  results.push({
    id,
    sessionId: row?.sessionId,
    stderr: launch.stderr.trim(),
    launchMs: Math.round(launchMs),
    listedMs: Math.round(listedMs),
    doneMs: Math.round(doneMs),
    cwd,
    stop: { exit: stop.exitCode, out: stop.stdout.trim() },
    rm: { exit: rm.exitCode, out: rm.stdout.trim() },
    worktreeGone: withWorktree ? !existsSync(cwd) : undefined,
    stillListed: (await agents()).some((a) => a.id === id),
  });
}
console.log(JSON.stringify(results, null, 2));
