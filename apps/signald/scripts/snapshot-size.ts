// #308: what the snapshot weighs on the wire, by section, as `/events` sends it now and as it
// sent it before, when every run carried its result whole. Point it at a COPY of signal.db:
// opening a store runs its migrations.
//
// `--at <iso>` also measures the runs section as the window stood at that moment (the newest
// RUN_WINDOW ended runs started by then), to compare with a measurement taken that day.
// Run: pnpm --filter @signal/signald snapshot-size <copy-of-signal.db> [--at 2026-11-16T06:00:00Z]
import { RUN_WINDOW, type Run, type Snapshot } from '@signal/shared';
import { Store } from '../src/store/store.js';
import { leanRun, leanSnapshot } from '../src/store/wire.js';

const argv = process.argv.slice(2);
const path = argv.find((a) => !a.startsWith('--') && a !== argv[argv.indexOf('--at') + 1]);
if (!path) throw new Error('usage: snapshot-size <copy-of-signal.db> [--at <iso>]');
const at = argv.includes('--at') ? argv[argv.indexOf('--at') + 1]! : null;

const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`.padStart(9);
const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

const store = Store.open({ path });

function report(title: string, before: Snapshot, after: Snapshot) {
  console.log(`\n${title}`);
  console.log(
    `${'section'.padEnd(12)}${'rows'.padStart(6)}${'before'.padStart(10)}${'after'.padStart(10)}`,
  );
  const sections = Object.keys(before) as (keyof Snapshot)[];
  const rows = sections
    .map((k) => ({ k, b: size(before[k]), a: size(after[k]), n: count(before[k]) }))
    .sort((x, y) => y.b - x.b);
  for (const { k, b, a, n } of rows.filter((r) => r.b > 20 * 1024))
    console.log(`${String(k).padEnd(12)}${String(n).padStart(6)}${kb(b)} ${kb(a)}`);
  const rest = rows.filter((r) => r.b <= 20 * 1024);
  const sum = (f: 'a' | 'b') => rest.reduce((t, r) => t + r[f], 0);
  console.log(`${'the rest'.padEnd(12)}${''.padStart(6)}${kb(sum('b'))} ${kb(sum('a'))}`);
  console.log(`${'whole'.padEnd(12)}${''.padStart(6)}${kb(size(before))} ${kb(size(after))}`);
  const same = sameKeys(before.runs, after.runs);
  const left = Object.values(after.runs).filter((r) => r.resultOmitted);
  console.log(
    `runs listed: ${Object.keys(after.runs).length}, the same ${same ? 'yes' : 'NO'}; ` +
      `results left behind: ${left.length} (${kb(left.reduce((t, r) => t + (r.resultBytes ?? 0), 0)).trim()})`,
  );
  for (const r of left)
    console.log(
      `  ${r.id.slice(0, 8)} ${r.kind} ${r.skillId ?? ''} ${r.startedAt} ${kb(r.resultBytes!)}`,
    );
}

const count = (v: unknown) =>
  Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0;
const sameKeys = (a: object, b: object) =>
  JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort());

const now = store.snapshot();
report(`now (cursor ${now.cursor})`, now, leanSnapshot(now));

if (at) {
  // The window as it stood then: the newest RUN_WINDOW ended runs started by `at`.
  const ids = store.db
    .prepare(
      `SELECT id FROM run WHERE started_at <= ? AND ended_at IS NOT NULL AND ended_at <= ?
       ORDER BY started_at DESC, id DESC LIMIT ?`,
    )
    .all(at, at, RUN_WINDOW) as { id: string }[];
  const runs = Object.fromEntries(ids.map(({ id }) => [id, store.run(id)!] as [string, Run]));
  const lean = Object.fromEntries(Object.entries(runs).map(([id, r]) => [id, leanRun(r)]));
  const then = { ...now, runs };
  report(`the runs window at ${at}, the other sections as now`, then, { ...then, runs: lean });
}
store.close();
