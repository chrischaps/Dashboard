// The agent budget probe (#131 close-out, docs/probes/agent-budget-closeout.md): drives a signald
// through the budget, the queue, a reorder and a pause with real `claude --bg` sessions, and logs
// every step with the slots as `slotsOf` counts them. Run it against a throwaway signald, never
// 4317, from apps/signald (where tsx is):
//
//   SIGNAL_HOME=<tmp> node --import tsx src/main.ts --port 4387
//   SIGNAL_HOME=<tmp> node --import tsx ../../docs/probes/agent-budget-probe.mts state + budget 7 + launch
//
// Steps are joined with + : state [label], budget <n|null>, launch, move <run> <place>,
// pause <session> [now], resume <run> now|next|last, cancel <run>, note <words>. Ids take a prefix.
import { appendFileSync, readFileSync } from 'node:fs';
import {
  pausedOf,
  pausingOf,
  queuedText,
  slotsOf,
  type Snapshot,
} from '../../packages/shared/src/index.ts';

const HOME = process.env.SIGNAL_HOME ?? '';
if (!HOME) throw new Error("set SIGNAL_HOME to the throwaway signald's home");
const BASE = `http://127.0.0.1:${process.env.PROBE_PORT ?? 4387}`;
const LOG = `${HOME}/probe.log`;
const token = readFileSync(`${HOME}/token`, 'utf8').trim();
const PROJECT = process.env.PROBE_PROJECT ?? 'chrischaps/dashboard';
const BRIEF =
  'Close-out probe for Signal #131 (the agent budget). Run exactly this one Bash command in the ' +
  'foreground, not in the background: ping -n 240 127.0.0.1 . When it finishes, reply with the ' +
  'single word DONE and stop. Do not read, write or change any file, and run no other command.';

const log = (line: string) => {
  const at = new Date().toISOString().slice(11, 19);
  appendFileSync(LOG, `${at} ${line}\n`);
  console.log(`${at} ${line}`);
};

async function snapshot(): Promise<Snapshot> {
  const ctl = new AbortController();
  const res = await fetch(`${BASE}/events`, { headers: { 'x-signal-token': token }, signal: ctl.signal });
  const reader = res.body!.getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += new TextDecoder().decode(value);
    const m = /event: snapshot\ndata: (.*)\n/.exec(buf);
    if (m) {
      ctl.abort();
      return JSON.parse(m[1]!) as Snapshot;
    }
  }
  throw new Error('no snapshot');
}

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-signal-token': token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  // A probe reads whatever signald answers, and logs it; it doesn't need the routes' types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function state(label = 'state') {
  const s = await snapshot();
  const budget = (await call('GET', '/api/launch/budget')).json?.budget ?? null;
  const runs = Object.values(s.runs).filter((r) => r.kind === 'agent' && r.projectId === PROJECT);
  const live = Object.values(s.runs).filter((r) => ['queued', 'running', 'paused', 'blocked'].includes(r.status));
  const slots = slotsOf({ sessions: Object.values(s.sessions), runs: live }, budget, Date.now());
  const working = Object.values(s.sessions).filter((x) => x.status === 'working' || x.status === 'waiting');
  log(`[${label}] budget=${budget} used=${slots.used} (sessions working/waiting machine-wide: ${working.length}) queue=${slots.queue.length}`);
  for (const q of slots.queue)
    log(`   queue ${q.position}: ${q.run.id.slice(0, 8)} ${queuedText(q.position, slots.queue.length)}${q.place.resume ? ' (a paused session coming back)' : ''}`);
  for (const r of runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const sess = r.sessionId ? s.sessions[r.sessionId] : undefined;
    const extra = pausedOf(r) ? ` paused at ${pausedOf(r)!.at.slice(11, 19)}` : pausingOf(r) ? ' pausing' : '';
    log(`   run ${r.id.slice(0, 8)} ${r.status}${extra} session=${r.sessionId?.slice(0, 8) ?? '-'} ${sess ? `(${sess.status})` : ''}`);
  }
  return { s, slots, budget, runs };
}

let cmd = '';
let args: string[] = [];
const out = async () => {
  switch (cmd) {
    case 'state':
      await state(args[0]);
      break;
    case 'budget': {
      const b = args[0] === 'null' ? null : Number(args[0]);
      const r = await call('POST', '/api/launch/budget', { budget: b });
      log(`POST budget ${b} → ${r.status} ${JSON.stringify(r.json)}`);
      break;
    }
    case 'launch': {
      const r = await call('POST', '/api/launch', {
        projectId: PROJECT, issues: [], skillId: null, brief: BRIEF, model: 'haiku', mode: 'auto',
        target: 'worktree', perIssue: true, present: false,
      });
      for (const o of r.json?.outcomes ?? [])
        log(`POST launch → ${r.status} run ${o.run.id.slice(0, 8)} ${o.run.status} ok=${o.ok} queued=${JSON.stringify(o.queued ?? null)} ${o.error ?? ''}`);
      if (!r.json?.outcomes) log(`POST launch → ${r.status} ${JSON.stringify(r.json)}`);
      break;
    }
    case 'move': {
      const r = await call('POST', `/api/launch/queue/${await full(args[0]!)}/move`, { position: Number(args[1]) });
      log(`POST move ${args[0]} → ${args[1]}: ${r.status} ${JSON.stringify(r.json?.position ?? r.json)}`);
      break;
    }
    case 'pause': {
      const r = await call('POST', `/api/sessions/${await fullSession(args[0]!)}/pause`, { now: args[1] === 'now' });
      log(`POST pause ${args[0]}${args[1] === 'now' ? ' now' : ''}: ${r.status} pausing=${r.json?.pausing} run=${r.json?.run?.status} ${r.json?.error ?? ''}`);
      break;
    }
    case 'resume': {
      const r = await call('POST', `/api/launch/paused/${await full(args[0]!)}/resume`, { when: args[1] });
      log(`POST resume ${args[0]} ${args[1]}: ${r.status} run=${r.json?.run?.status} ${r.json?.error ?? ''}`);
      break;
    }
    case 'cancel': {
      const r = await call('POST', `/api/launch/queue/${await full(args[0]!)}/cancel`);
      log(`POST cancel ${args[0]}: ${r.status} ${r.json?.run?.status ?? JSON.stringify(r.json)}`);
      break;
    }
    case 'note':
      log(`-- ${args.join(' ')}`);
      break;
    default:
      throw new Error(`unknown ${cmd}`);
  }
};
async function full(prefix: string) {
  const s = await snapshot();
  return Object.keys(s.runs).find((id) => id.startsWith(prefix)) ?? prefix;
}
async function fullSession(prefix: string) {
  const s = await snapshot();
  return Object.keys(s.sessions).find((id) => id.startsWith(prefix)) ?? prefix;
}
const groups: string[][] = [[]];
for (const a of process.argv.slice(2)) {
  if (a === '+') groups.push([]);
  else groups.at(-1)!.push(a);
}
for (const g of groups) {
  [cmd = '', ...args] = g;
  await out();
}
// Exit on the next tick: the aborted /events fetch can trip libuv on Windows at a direct exit.
setTimeout(() => process.exit(0), 50);
