// The sessions collector (#9), measured against a running daemon. It listens to /events, and
// every 30 s it asks `claude agents --json` itself and prints the two lists side by side. For
// each busy/idle flip it reads the session's own `~/.claude/sessions/<pid>.json` (statusUpdatedAt,
// when Claude Code wrote the flip) and reports how long the flip took to reach /events. It only
// reads: it never starts, stops or messages a session.
// Run: pnpm --filter @signal/signald sessions --port 4324 --home <SIGNAL_HOME> [--minutes 10]
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Patch, Session, Snapshot } from '@signal/shared';
import { listAgents, statusOf } from '../src/collectors/sessions.js';

const flag = (name: string, fallback: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1]! : fallback;
};
const port = Number(flag('--port', '4324'));
const home = flag('--home', join(homedir(), '.signal'));
const minutes = Number(flag('--minutes', '10'));
const out = flag('--out', '');
const token = readFileSync(join(home, 'token'), 'utf8').trim();

const sessions = new Map<string, Session>();
const flips: {
  name: string;
  from: string;
  to: string;
  rssMB: number;
  wroteAt: number;
  seenAt: number;
}[] = [];
const comparisons: {
  at: string;
  cli: { sessionId: string; pid: number; status: string; name: string }[];
  signal: {
    sessionId: string;
    pid: number | null;
    status: string;
    rssMB: number;
    projectId: string | null;
    issueN: number | null;
  }[];
  matches: boolean;
}[] = [];

const mb = (b: number) => Math.round(b / 1024 / 1024);

function onPatch(patch: Patch, receivedAt: number) {
  const e = patch.event;
  if (e.kind === 'session.ended') {
    sessions.delete(e.sessionId);
    return;
  }
  if (e.kind !== 'session.status') return;
  const before = sessions.get(e.session.sessionId);
  sessions.set(e.session.sessionId, e.session);
  if (!before || before.status === e.session.status) return;
  let wroteAt = NaN;
  try {
    const file = JSON.parse(
      readFileSync(join(homedir(), '.claude', 'sessions', `${e.session.pid}.json`), 'utf8'),
    );
    if (statusOf(file.status) === e.session.status) wroteAt = Number(file.statusUpdatedAt);
  } catch {
    // The session ended in between; its flip can't be timed.
  }
  const flip = {
    name: e.session.name,
    from: before.status,
    to: e.session.status,
    rssMB: mb(e.session.rssBytes),
    wroteAt,
    seenAt: receivedAt,
  };
  flips.push(flip);
  console.log(
    `${new Date(receivedAt).toISOString().slice(11, 19)}  ${flip.from} → ${flip.to}  ` +
      `${Number.isNaN(wroteAt) ? '   ?  ' : `${((receivedAt - wroteAt) / 1000).toFixed(2)} s`}  ` +
      `${String(flip.rssMB).padStart(4)} MB  ${flip.name}`,
  );
}

async function compare() {
  const cli = await listAgents();
  if (!cli) return;
  const signal = [...sessions.values()];
  const ids = (xs: { sessionId: string }[]) =>
    xs
      .map((x) => x.sessionId)
      .sort()
      .join();
  const statusMatch = cli.every((c) => sessions.get(c.sessionId)?.status === statusOf(c.status));
  const row = {
    at: new Date().toISOString(),
    cli: cli.map((c) => ({
      sessionId: c.sessionId,
      pid: c.pid,
      status: c.status ?? '',
      name: c.name,
    })),
    signal: signal.map((s) => ({
      sessionId: s.sessionId,
      pid: s.pid,
      status: s.status,
      rssMB: mb(s.rssBytes),
      projectId: s.projectId,
      issueN: s.issueN,
    })),
    matches: ids(cli) === ids(signal) && statusMatch,
  };
  comparisons.push(row);
  const total = signal.reduce((sum, s) => sum + s.rssBytes, 0);
  console.log(
    `-- ${row.at.slice(11, 19)} CLI ${cli.length} · Signal ${signal.length} · ` +
      `${row.matches ? 'same sessions and statuses' : 'DIFFERENT'} · ${(total / 1024 ** 3).toFixed(2)} GB`,
  );
}

const res = await fetch(`http://127.0.0.1:${port}/events?token=${token}`);
const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
let buffer = '';
const deadline = Date.now() + minutes * 60_000;
setTimeout(() => void compare(), 3_000);
const timer = setInterval(() => void compare(), 30_000);

while (Date.now() < deadline) {
  const next = await Promise.race([
    reader.read(),
    new Promise<null>((r) => setTimeout(() => r(null), deadline - Date.now())),
  ]);
  if (!next || next.done) break;
  buffer += next.value;
  let end;
  while ((end = buffer.indexOf('\n\n')) >= 0) {
    const block = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = block
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6))
      .join('\n');
    if (event === 'snapshot') {
      const snapshot = JSON.parse(data) as Snapshot;
      for (const s of Object.values(snapshot.sessions)) sessions.set(s.sessionId, s);
    } else if (event === 'patch') onPatch(JSON.parse(data) as Patch, Date.now());
  }
}
clearInterval(timer);
await compare();

const timed = flips
  .filter((f) => !Number.isNaN(f.wroteAt))
  .map((f) => (f.seenAt - f.wroteAt) / 1000)
  .sort((a, b) => a - b);
const pct = (p: number) => timed[Math.min(timed.length - 1, Math.floor(p * timed.length))];
console.log(
  `\n${flips.length} flips, ${timed.length} timed: median ${pct(0.5)?.toFixed(2)} s, ` +
    `p90 ${pct(0.9)?.toFixed(2)} s, max ${timed.at(-1)?.toFixed(2)} s`,
);
if (out) writeFileSync(out, JSON.stringify({ flips, comparisons }, null, 2));
process.exit(0);
