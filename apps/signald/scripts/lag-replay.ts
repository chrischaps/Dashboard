// The lag meter (#275), checked against spike #267's script over the same hour of a real log.
// It replays a copy of signal.db's event table, in order and each at the time it was logged,
// through a fresh in-memory Store (whose meter is the one signald runs), then prints the meter's
// hour beside the same hour of `docs/spikes/github-lag.mjs --json`, per source:
//
//   cp ~/.signal/signal.db* <dir>/
//   node docs/spikes/github-lag.mjs --db <dir>/signal.db --json <dir>/spike.json
//   pnpm --filter @signal/signald lag-replay --db <dir>/signal.db --spike <dir>/spike.json \
//     --until 2026-11-05T20:00:00Z [--host MSI]
import Database from 'better-sqlite3';
import { hostname } from 'node:os';
import { readFileSync } from 'node:fs';
import {
  LAG_SOURCES,
  lagStats,
  lagText,
  type LagSource,
  type LagStats,
  type SignalEvent,
} from '@signal/shared';
import { Store } from '../src/store/store.js';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args[i + 1];
};
const DB = opt('db') ?? `${process.env.HOME}/.signal/signal.db`;
const HOST = (opt('host') ?? hostname()).toUpperCase();
const UNTIL = Date.parse(opt('until') ?? new Date().toISOString());
const SINCE = UNTIL - 3_600_000;

const db = new Database(DB, { readonly: true });
const rows = db.prepare('SELECT at, payload FROM event ORDER BY id').all() as {
  at: string;
  payload: string;
}[];
let now = 0;
const store = Store.open({
  path: ':memory:',
  now: () => new Date(now),
  lag: { host: HOST, startedAt: null },
});
let failed = 0;
for (const r of rows) {
  now = Date.parse(r.at);
  if (now > UNTIL) break;
  try {
    store.publish(JSON.parse(r.payload) as SignalEvent);
  } catch {
    failed++; // a payload from an older schema; the spike's script reads those as JSON only
  }
}
now = UNTIL;
const meter = store.githubLag();

// The spike's sources, folded into the meter's.
const FOLD: Record<string, LagSource> = {
  'agent here': 'here',
  'agent elsewhere': 'elsewhere',
  'agent, machine unknown': 'unknown',
  Chris: 'chris',
  'Chris (a merge)': 'chris',
  'GitHub (CI)': 'ci',
  'Request Work': 'request',
  'agent or Chris': 'other',
};
const spikePath = opt('spike');
const spike: { source: string; ms: number; lag: number; kind: string }[] = spikePath
  ? (JSON.parse(readFileSync(spikePath, 'utf8')) as { samples: never[] }).samples
  : [];
// The meter's hour is (until − 1 h, until]; the spike's samples carry the time Signal saw them.
const inHour = spike.filter((s) => s.ms > SINCE && s.ms <= UNTIL && s.kind !== 'pr.checks');
const spikeStats = (pick: (s: (typeof inHour)[number]) => boolean): LagStats =>
  lagStats(inHour.filter(pick).map((s) => Math.max(0, s.lag)));

const cell = (s: LagStats) => `${s.n} · ${lagText(s.p50)} · ${lagText(s.p90)} · ${lagText(s.max)}`;
const delta = (a: LagStats, b: LagStats) =>
  a.n === 0 && b.n === 0
    ? '–'
    : `${(Math.max(...(['p50', 'p90', 'max'] as const).map((k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0)))) / 1000).toFixed(1)} s`;

console.log(
  `${DB}: ${rows.length} events replayed to ${new Date(UNTIL).toISOString()} (${failed} unreadable), host ${HOST}`,
);
console.log(`hour ${new Date(SINCE).toISOString()} to ${new Date(UNTIL).toISOString()}\n`);
console.log(
  '| source | meter: n · p50 · p90 · max | spike script: n · p50 · p90 · max | largest gap | target |',
);
console.log('| --- | --- | --- | --- | --- |');
for (const src of LAG_SOURCES) {
  const m = meter.sources.find((s) => s.source === src)!;
  const s = spikeStats((x) => FOLD[x.source] === src);
  console.log(
    `| ${src} | ${cell(m.hour)} | ${spikePath ? cell(s) : '–'} | ${spikePath ? delta(m.hour, s) : '–'} | ${m.missed ?? 'met'} |`,
  );
}
const all = spikeStats(() => true);
console.log(
  `| all | ${cell(meter.hour)} | ${spikePath ? cell(all) : '–'} | ${spikePath ? delta(meter.hour, all) : '–'} | |`,
);
if (args.includes('--json')) console.log(JSON.stringify(meter, null, 1));
