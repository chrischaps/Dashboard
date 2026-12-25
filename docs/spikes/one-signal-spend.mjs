#!/usr/bin/env node
// Spike #251: what two Signals spend of the account's GitHub hour.
//
//   node docs/spikes/one-signal-spend.mjs --minutes 60 --out spend.jsonl
//   node docs/spikes/one-signal-spend.mjs --report spend.jsonl
//
// Every minute it writes one line with three readings:
//   signal   this machine's Signal, from its own /events heartbeat: `signalUsed`, the sum of
//            its queries' rateLimit.cost in the window (exact, and only this machine's)
//   low      `gh api rate_limit` graphql.used: free, and one of GitHub's two counters (#186)
//   high     X-RateLimit-Used from two `{ rateLimit { cost } }` queries (1 point each), which
//            land on either counter; the higher is the other one
// The account's spend in a window is low + high. What isn't this Signal's is the other
// machine's Signal, every agent session's gh calls, and this script's own 2 points a minute.

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const arg = (name, d) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : d;
};

if (arg('--report')) {
  report(arg('--report'));
  process.exit(0);
}

const minutes = Number(arg('--minutes', '60'));
const out = arg('--out', 'spend.jsonl');
const base = arg('--base', 'http://127.0.0.1:4317');
const token = readFileSync(join(homedir(), '.signal', 'token'), 'utf8').trim();

// Keep the latest quota the daemon sent, from the snapshot and each heartbeat.
let quota = null;
(async () => {
  const res = await fetch(`${base}/events`, { headers: { 'x-signal-token': token } });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    let end;
    while ((end = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      const name = /^event: (\w+)/m.exec(block)?.[1];
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');
      if (!data) continue;
      try {
        const v = JSON.parse(data);
        if (name === 'snapshot' && v.github) quota = v.github;
        if (name === 'heartbeat' && v.github) quota = v.github;
        if (name === 'patch' && v.event?.kind === 'github.quota') quota = v.event.quota;
      } catch {}
    }
  }
})();

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

function headerUsed() {
  const raw = gh(['api', 'graphql', '-i', '-f', 'query={ rateLimit { cost used resetAt } }']);
  const used = /x-ratelimit-used:\s*(\d+)/i.exec(raw)?.[1];
  const reset = /x-ratelimit-reset:\s*(\d+)/i.exec(raw)?.[1];
  return { used: Number(used), reset: Number(reset) };
}

for (let m = 0; m < minutes; m++) {
  await new Promise((r) => setTimeout(r, m === 0 ? 5000 : 60000));
  const line = { at: new Date().toISOString() };
  try {
    const rl = JSON.parse(gh(['api', 'rate_limit'])).resources.graphql;
    line.low = { used: rl.used, reset: rl.reset };
  } catch (e) {
    line.lowError = String(e.message).slice(0, 120);
  }
  try {
    line.heads = [headerUsed(), headerUsed()];
  } catch (e) {
    line.headError = String(e.message).slice(0, 120);
  }
  if (quota) line.signal = { used: quota.signalUsed, graphql: quota.graphql, observedAt: quota.observedAt };
  appendFileSync(out, JSON.stringify(line) + '\n');
  console.log(JSON.stringify(line));
}
process.exit(0);

// The two counters and Signal's own sum each reset on their own clock, so each is summed as a
// series of increments: a drop means a new window, and the new reading is all new spend.
function rise(values) {
  let total = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    total += d >= 0 ? d : values[i];
  }
  return total;
}

function report(file) {
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const low = lines.map((l) => l.low?.used).filter((u) => u != null);
  // A header reading belongs to the counter whose reset it names: the low one shares its reset
  // with rate_limit, the high one has its own. Per sample, the later of the two readings.
  const high = lines
    .map((l) => (l.heads ?? []).filter((h) => h.reset !== l.low?.reset).map((h) => h.used))
    .filter((hs) => hs.length)
    .map((hs) => Math.max(...hs));
  const sig = lines.map((l) => l.signal?.used).filter((u) => u != null);
  const hours = (Date.parse(lines.at(-1).at) - Date.parse(lines[0].at)) / 3600e3;
  const own = 2 * (lines.length - 1);
  const rows = [
    ['this Signal, its own `rateLimit.cost`', rise(sig)],
    ['low counter (`gh api rate_limit`)', rise(low)],
    ['high counter (response headers)', rise(high)],
  ];
  const account = rows[1][1] + rows[2][1];
  rows.push(['**the account, both counters**', account]);
  rows.push(['this script, 2 a minute', own]);
  rows.push(['everything else: the other Signal, every agent, Chris', account - rows[0][1] - own]);
  console.log(`${lines[0].at} to ${lines.at(-1).at}, ${hours.toFixed(2)} h, ${lines.length} samples`);
  console.log('| | points | per hour |');
  console.log('| --- | --- | --- |');
  for (const [k, v] of rows) console.log(`| ${k} | ${v} | ${Math.round(v / hours)} |`);
}
