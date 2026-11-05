// ETag probes (#268), measured against the real GitHub. It runs the GitHub poller as signald
// does, probes on, over the repos the registry scan finds (or the named ones) for `--minutes`,
// in an in-memory store. Every GraphQL answer's `rateLimit.cost` is summed per repo, which counts
// both of GitHub's counters where `gh api rate_limit` reads only one (docs/spikes/
// github-rate-limits.md), and every probe's status is tallied. It only reads.
// `--old` runs it as it was before #268 (no probes, a 15-minute quiet wait), to compare.
// Run: pnpm --filter @signal/signald probes [owner/repo ...] [--minutes 10] [--out file.json] [--old]
import { readFileSync, writeFileSync } from 'node:fs';
import { contextFor } from '../src/collectors/collector.js';
import { githubPoller, githubProjects } from '../src/collectors/github.js';
import {
  DEFAULT_LOCAL_CONFIG,
  DEFAULT_SHARED_CONFIG_PATH,
  mergeConfig,
  validateConfigLayer,
} from '../src/registry/config.js';
import { scanRegistry } from '../src/registry/scan.js';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const minutes = Number(flag('minutes') ?? 10);
const out = flag('out');
const old = argv.includes('--old');
const asked = argv.filter((a) => a.includes('/') && !a.endsWith('.json'));

const shared = validateConfigLayer(JSON.parse(readFileSync(DEFAULT_SHARED_CONFIG_PATH, 'utf8')));
if (!shared.ok) throw new Error(shared.errors.join('\n'));
const { config } = mergeConfig(shared.layer, DEFAULT_LOCAL_CONFIG);
const scan = await scanRegistry(config);

const store = Store.open({ path: ':memory:' });
store.publishAll(
  scan.projects
    .filter((p) => (asked.length > 0 ? asked.includes(p.id) : !p.hidden))
    .map((project) => ({
      kind: 'project.upserted' as const,
      project: { ...project, hidden: false },
    })),
);
const repos = githubProjects(store.snapshot());

interface Tally {
  reads: number;
  points: number;
  probes: Record<string, number>;
  /** Minutes since the start of each full read. */
  readAt: number[];
}
const tally = new Map<string, Tally>(
  repos.map((r) => [r, { reads: 0, points: 0, probes: {}, readAt: [] }]),
);
const started = Date.now();
const since = () => Math.round((Date.now() - started) / 6_000) / 10;

const poller = githubPoller(contextFor(store, 'github'), {
  gh: async (args) => {
    const result = await run('gh', args);
    const path = args.at(-1) ?? '';
    const probe = path.match(/^repos\/([^/]+\/[^/]+)\/(issues|actions\/runs)\?/);
    if (probe) {
      const t = tally.get(probe[1]!);
      const status = result.stdout.match(/^HTTP\/[\d.]+\s+(\d{3})/)?.[1] ?? 'failed';
      const key = `${probe[2] === 'issues' ? 'issues' : 'runs'} ${status}`;
      if (t) t.probes[key] = (t.probes[key] ?? 0) + 1;
      return result;
    }
    const owner = args.find((a) => a.startsWith('owner='))?.slice(6);
    const name = args.find((a) => a.startsWith('name='))?.slice(5);
    const t = tally.get(`${owner}/${name}`);
    const cost = /"rateLimit":\{"cost":(\d+)/.exec(result.stdout)?.[1];
    if (t) {
      t.reads += 1;
      t.points += Number(cost ?? 0);
      // The repo query is the one asked with `since`; epic and page queries follow it.
      if (args.some((a) => a.startsWith('since='))) t.readAt.push(since());
    }
    return result;
  },
  log: (m) => console.error(`github: ${m}`),
  // --old: the poller as it was before #268, for a same-window comparison.
  ...(old ? { probes: false, quietMs: 15 * 60_000 } : {}),
});

const report = () => {
  const rows = [...tally].map(([repo, t]) => ({ repo, ...t }));
  const sum = (f: (t: Tally) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    mode: old ? 'old: no probes, 15-minute quiet wait' : 'probes, 5-minute quiet wait',
    startedAt: new Date(started).toISOString(),
    minutes: since(),
    repos: rows.length,
    graphqlPoints: sum((t) => t.points),
    graphqlQueries: sum((t) => t.reads),
    probes: rows.reduce<Record<string, number>>((all, r) => {
      for (const [k, n] of Object.entries(r.probes)) all[k] = (all[k] ?? 0) + n;
      return all;
    }, {}),
    rows,
  };
};

const deadline = started + minutes * 60_000;
while (Date.now() < deadline) {
  const sleep = await poller.tick();
  if (out) writeFileSync(out, JSON.stringify(report(), null, 2));
  await new Promise((r) => setTimeout(r, Math.min(sleep, Math.max(0, deadline - Date.now()))));
}
const final = report();
if (out) writeFileSync(out, JSON.stringify(final, null, 2));
console.log(JSON.stringify({ ...final, rows: undefined }, null, 2));
for (const r of final.rows)
  console.log(
    `${r.repo.padEnd(34)} ${String(r.points).padStart(4)} pts  ${String(r.reads).padStart(3)} queries  reads at ${r.readAt.join(', ')} min  ${JSON.stringify(r.probes)}`,
  );
store.close();
