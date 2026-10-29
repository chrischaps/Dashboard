// Session control (#23), measured against a running daemon. It starts its own trivial
// `claude --bg` sessions ("reply OK and stop", haiku), one per verb, waits for each to show on
// /events, POSTs the verb, and times (a) the POST and (b) how long until the Sessions tab
// would show it: the row leaving (`session.ended`) or turning interactive (Open in desktop),
// or for Attach the run finishing with the session still listed. It only ever acts on the
// sessions it started, and `claude rm`s every one of them at the end.
// Run (from apps/signald): node --import tsx scripts/session-actions.ts --port 4350 --home <SIGNAL_HOME>
//        [--verbs attach,desktop,stop,remove,remove-worktree,remove-dirty] [--out file]
// `remove-dirty` leaves an untracked file in its --worktree, so rm keeps it (exit 1); the
// script deletes the file afterwards so the cleanup rm can take the worktree.
import { rmSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  TOKEN_HEADER,
  sessionActionPath,
  type Patch,
  type Session,
  type SessionActionResponse,
  type SessionVerb,
} from '@signal/shared';
import { run } from '../src/run.js';

const flag = (name: string, fallback: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1]! : fallback;
};
const port = Number(flag('--port', '4350'));
const home = flag('--home', join(homedir(), '.signal'));
const verbs = flag('--verbs', 'stop,remove,remove-worktree,attach,desktop').split(',');
const out = flag('--out', '');
const token = readFileSync(join(home, 'token'), 'utf8').trim();
const cwd = process.cwd();
const tag = Date.now().toString(36).slice(-4);
/** `--worktree` puts worktrees under the main checkout (spike §1), wherever it's run from. */
const mainRepo = dirname(
  (
    await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd })
  ).stdout.trim(),
);

const sessions = new Map<string, Session>();
const waiters: { test: (p: Patch) => boolean; resolve: (at: number) => void }[] = [];
const until = (test: (p: Patch) => boolean, ms = 30_000) =>
  new Promise<number>((resolve, reject) => {
    const w = { test, resolve };
    waiters.push(w);
    setTimeout(() => {
      const i = waiters.indexOf(w);
      if (i >= 0) waiters.splice(i, 1);
      reject(new Error('timed out'));
    }, ms);
  });

const res = await fetch(`http://127.0.0.1:${port}/events?token=${token}`);
const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
void (async () => {
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = frame
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
      if (!data) continue;
      const msg = JSON.parse(data) as Patch | { sessions?: Record<string, Session> };
      const at = Date.now();
      if ('event' in msg) {
        const e = msg.event;
        if (e.kind === 'session.status') sessions.set(e.session.sessionId, e.session);
        if (e.kind === 'session.ended') sessions.delete(e.sessionId);
        for (const w of [...waiters])
          if (w.test(msg)) {
            waiters.splice(waiters.indexOf(w), 1);
            w.resolve(at);
          }
      } else if (msg.sessions)
        for (const s of Object.values(msg.sessions)) sessions.set(s.sessionId, s);
    }
  }
})();

/** Starts one of ours. Returns the 8-hex id and the full uuid, once /events lists it. */
async function launch(label: string, worktree: string | null) {
  const name = `#23 probe ${label} ${tag}`;
  const args = ['--bg', '-n', name, '--model', 'haiku', '--permission-mode', 'dontAsk'];
  if (worktree) args.push('--worktree', worktree);
  args.push('Reply with the single word OK and stop.');
  const r = await run('claude', args, { cwd });
  const id = /^backgrounded · ([0-9a-f]{8}) ·/m.exec(r.stdout)?.[1];
  if (r.exitCode !== 0 || !id) throw new Error(`launch failed: ${r.stderr || r.stdout}`);
  mine.add(id);
  const listed = (s: Session) => s.sessionId.startsWith(id) && s.kind === 'background';
  const existing = [...sessions.values()].find(listed);
  if (!existing) await until((p) => p.event.kind === 'session.status' && listed(p.event.session));
  const s = [...sessions.values()].find(listed)!;
  return { id, uuid: s.sessionId, name };
}

const mine = new Set<string>();
const rows: Record<string, unknown>[] = [];

for (const v of verbs) {
  const verb = (v.startsWith('remove') ? 'remove' : v) as SessionVerb;
  const wt = v === 'remove-worktree' || v === 'remove-dirty' ? `s23-${v}-${tag}` : null;
  const s = await launch(v, wt);
  // Let it finish its one turn, so the action meets a settled session as it usually would.
  await new Promise((r) => setTimeout(r, 6000));
  const dirt =
    wt && v === 'remove-dirty' ? join(mainRepo, '.claude', 'worktrees', wt, 'probe.txt') : null;
  if (dirt) writeFileSync(dirt, 'uncommitted, so claude rm keeps this worktree\n');

  const reflected =
    verb === 'attach'
      ? until(
          (p) =>
            p.event.kind === 'run.updated' &&
            p.event.run.sessionId === s.uuid &&
            p.event.run.status !== 'running',
        )
      : verb === 'desktop'
        ? until(
            (p) =>
              (p.event.kind === 'session.ended' && p.event.sessionId === s.uuid) ||
              (p.event.kind === 'session.status' &&
                p.event.session.sessionId === s.uuid &&
                p.event.session.kind !== 'background'),
          )
        : until((p) => p.event.kind === 'session.ended' && p.event.sessionId === s.uuid);

  const t0 = Date.now();
  const resp = await fetch(`http://127.0.0.1:${port}${sessionActionPath(s.uuid, verb)}`, {
    method: 'POST',
    headers: { [TOKEN_HEADER]: token },
  });
  const tPost = Date.now();
  const body = (await resp.json()) as SessionActionResponse;
  const seenAt = await reflected.catch(() => NaN);
  const row = {
    verb: v,
    session: s.name,
    id: s.id,
    http: resp.status,
    ok: body.ok,
    kept: body.kept,
    message: body.message,
    worktree: body.worktree,
    postMs: tPost - t0,
    reflectedMs: seenAt - t0,
    stillListed: sessions.has(s.uuid) ? sessions.get(s.uuid)!.kind : null,
    run: { kind: body.run?.kind, status: body.run?.status, args: body.run?.args },
  };
  rows.push(row);
  if (dirt) rmSync(dirt, { force: true });
  console.log(
    `${v.padEnd(16)} POST ${String(row.postMs).padStart(5)} ms · in the tab after ` +
      `${String(row.reflectedMs).padStart(5)} ms · ${row.message.split('\n')[0]}`,
  );
}

// Clean up every session this script started, and nothing else.
const cleanup: Record<string, string> = {};
for (const id of mine) {
  const r = await run('claude', ['rm', id], { cwd });
  cleanup[id] = `${r.exitCode} ${r.stdout.split('\n')[0] ?? ''}`.trim();
}
console.log('cleanup', cleanup);
if (out)
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), rows, cleanup }, null, 2));
process.exit(0);
