#!/usr/bin/env node
// Spike #251: how much of what a Signal logs is this machine's, and how much is shared.
//
//   cp ~/.signal/signal.db* /tmp/sig/                         # a copy: Signal keeps writing
//   node docs/spikes/one-signal-events.mjs /tmp/sig/signal.db  # [--since 2026-11-01]
//
// Groups the `event` table by kind into local (sessions, worktrees, git, runs, usage, disk...)
// and shared (GitHub, claims, the Vault), with counts and payload bytes, overall and per day.

import { DatabaseSync } from 'node:sqlite';

const file = process.argv[2];
const i = process.argv.indexOf('--since');
const since = i > 0 ? process.argv[i + 1] : '1970-01-01';
const db = new DatabaseSync(file, { readOnly: true });

const cols = db.prepare(`pragma table_info(event)`).all().map((c) => c.name);
const payload = cols.includes('payload') ? 'payload' : cols.includes('data') ? 'data' : cols[cols.length - 1];
const at = cols.includes('at') ? 'at' : 'created_at';

const LOCAL = /^(session\.|worktree\.|git\.|run\.|usage\.|build\.|disk\.|source\.|skills\.|project\.)/;
const SHARED = /^(issue\.|pr\.|ci\.|claim\.|note\.|notes\.|github\.)/;
const where = (k) => (LOCAL.test(k) ? 'local' : SHARED.test(k) ? 'shared' : 'other');

const rows = db
  .prepare(
    `select kind, count(*) n, sum(length(${payload})) b, min(${at}) a, max(${at}) z
       from event where ${at} >= ? group by kind order by n desc`,
  )
  .all(since);

const tot = { local: { n: 0, b: 0 }, shared: { n: 0, b: 0 }, other: { n: 0, b: 0 } };
console.log('| kind | where | events | MB |');
console.log('| --- | --- | --- | --- |');
for (const r of rows) {
  const w = where(r.kind);
  tot[w].n += r.n;
  tot[w].b += r.b;
  console.log(`| \`${r.kind}\` | ${w} | ${r.n} | ${(r.b / 1e6).toFixed(2)} |`);
}
const N = tot.local.n + tot.shared.n + tot.other.n;
const B = tot.local.b + tot.shared.b + tot.other.b;
console.log();
for (const [w, t] of Object.entries(tot))
  console.log(`${w}: ${t.n} events (${((100 * t.n) / N).toFixed(0)}%), ${(t.b / 1e6).toFixed(1)} MB (${((100 * t.b) / B).toFixed(0)}%)`);
const span = db.prepare(`select min(${at}) a, max(${at}) z from event where ${at} >= ?`).get(since);
console.log(`span: ${span.a} to ${span.z}`);

const days = db
  .prepare(`select substr(${at},1,10) d, kind, count(*) n from event where ${at} >= ? group by d, kind`)
  .all(since);
const perDay = {};
for (const r of days) {
  const d = (perDay[r.d] ??= { local: 0, shared: 0, other: 0 });
  d[where(r.kind)] += r.n;
}
console.log('\n| day | local | shared |');
console.log('| --- | --- | --- |');
for (const [d, v] of Object.entries(perDay).sort()) console.log(`| ${d} | ${v.local} | ${v.shared} |`);
