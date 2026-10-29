// Spike #21: does a claim taken on another machine show as "held elsewhere"?
//
// A remote agent (the laptop over SSH, or a cloud session) takes an issue the same way a local one
// does: it pushes `claim/issue-<n>` to origin. This builds a throwaway origin in a temp folder,
// a "watcher" clone Signal scans and an "away" clone that stands for the other machine, then runs
// the real daemon on port 4347 with a temp SIGNAL_HOME. The away clone pushes a claim whose commit
// carries an `agent:` trailer from another host, and the probe checks what the Board would do
// with it: a claimed issue with no live local session is `elsewhere` (board/lanes.ts).
//
// Nothing outside the temp folder is touched. Run from the repo root:
//   node docs/spikes/claim-elsewhere.mjs
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Signal's own subprocess rule (DESIGN §5): execa with argument arrays, never a shell.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execa } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);

const PORT = 4347;
const N = 7;
const AWAY = 'LAPTOP-1793236000-ab12';
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'signal-elsewhere-'))).replaceAll('\\', '/');
const home = `${root}/home`;
const dev = `${root}/dev`;
mkdirSync(home);
mkdirSync(dev);
writeFileSync(`${home}/config.local.json`, JSON.stringify({ roots: [dev] }));
const git = async (cwd, ...args) =>
  (await execa('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])).stdout.trim();
await execa('git', ['init', '-q', '--bare', '-b', 'main', `${root}/origin.git`]);
await execa('git', ['clone', '-q', `${root}/origin.git`, `${dev}/watcher`]);
await execa('git', ['clone', '-q', `${root}/origin.git`, `${root}/away`]);
// scripts/issue.sh marks the repo as one that uses claims, so it is asked every 25 s.
mkdirSync(`${dev}/watcher/scripts`);
writeFileSync(`${dev}/watcher/scripts/issue.sh`, '#!/bin/sh\n');

const daemon = execa(process.execPath, ['--import', 'tsx', 'src/main.ts', '--port', `${PORT}`], {
  cwd: signald,
  env: { SIGNAL_HOME: home },
  reject: false,
});
let log = '';
daemon.stdout.on('data', (d) => (log += d));
daemon.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The first `snapshot` frame of /events. */
async function snapshot(token) {
  const res = await fetch(`http://127.0.0.1:${PORT}/events?token=${token}`);
  const reader = res.body.getReader();
  let buffer = '';
  for (;;) {
    const { value } = await reader.read();
    buffer += new TextDecoder().decode(value);
    const end = buffer.indexOf('\n\n');
    if (end < 0) continue;
    await reader.cancel();
    const data = buffer.slice(0, end).split('\n').find((l) => l.startsWith('data:'));
    return JSON.parse(data.slice(5));
  }
}

try {
  for (let i = 0; i < 150 && !log.includes('Open Signal'); i++) await sleep(100);
  const token = readFileSync(`${home}/token`, 'utf8').trim();
  await sleep(2000);

  const sha = await git(`${root}/away`, 'commit-tree', EMPTY_TREE, '-m', `claim #${N}\n\nagent: ${AWAY}`);
  const t0 = performance.now();
  await git(`${root}/away`, 'push', '-q', 'origin', `${sha}:refs/heads/claim/issue-${N}`);

  let issue;
  let state;
  while (performance.now() - t0 < 60_000 && !issue?.claimedBy) {
    await sleep(1000);
    state = await snapshot(token);
    issue = Object.values(state.issues).find((i) => i.n === N);
  }
  const ms = Math.round(performance.now() - t0);
  const live = Object.values(state.sessions).filter(
    (s) => s.projectId === issue?.projectId && s.issueN === N && s.status !== 'done' && s.status !== 'failed',
  );
  console.log(
    JSON.stringify(
      {
        pushedFrom: 'away clone (stands for the laptop or a cloud session)',
        seenAfterMs: ms,
        issue: issue && { projectId: issue.projectId, n: issue.n, claimedBy: issue.claimedBy, claimedAt: issue.claimedAt },
        liveLocalSessionsForIssue: live.length,
        boardSays: issue?.claimedBy ? (live.length ? 'claimed here' : 'held elsewhere') : 'not seen',
        port: PORT,
      },
      null,
      2,
    ),
  );
  await git(`${root}/away`, 'push', '-q', 'origin', `:refs/heads/claim/issue-${N}`);
} finally {
  daemon.kill();
  await sleep(500);
  rmSync(root, { recursive: true, force: true });
}
