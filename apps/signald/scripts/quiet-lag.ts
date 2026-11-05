// #274, measured against the real GitHub: how long a change in a quiet repo takes to reach the
// store. It runs the GitHub poller as signald does over one repo, in an in-memory store, lets it
// sit quiet for `--wait` minutes (its probes saying 304), then opens an issue there with `gh`
// and times, from the issue's own `createdAt`, the tick at which the store has it. It closes the
// issue after, and times that too: by then the repo counts as active.
// This one writes to GitHub: point it only at a sandbox repo.
// Run: pnpm --filter @signal/signald quiet-lag chrischaps/signal-epic-sandbox [--wait 8]
import { contextFor } from '../src/collectors/collector.js';
import { githubPoller } from '../src/collectors/github.js';
import { issueKey } from '@signal/shared';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const argv = process.argv.slice(2);
const repo = argv.find((a) => a.includes('/'));
if (!repo) throw new Error('usage: quiet-lag <owner/repo> [--wait minutes]');
const i = argv.indexOf('--wait');
const waitMin = Number(i >= 0 ? argv[i + 1] : 8);

const store = Store.open({ path: ':memory:' });
store.publish({
  kind: 'project.upserted',
  project: {
    id: repo,
    name: repo.split('/')[1]!,
    path: '',
    remote: `https://github.com/${repo}.git`,
    aliases: [],
    hidden: false,
    links: [],
  },
});

const started = Date.now();
const clock = () => ((Date.now() - started) / 1000).toFixed(1).padStart(6) + 's';
const tally = { reads: 0, points: 0, probes: {} as Record<string, number> };
const poller = githubPoller(contextFor(store, 'github'), {
  gh: async (args) => {
    const result = await run('gh', args);
    const path = args.at(-1) ?? '';
    const probe = path.match(/^repos\/[^/]+\/[^/]+\/(issues|actions\/runs)\?/);
    const status = result.stdout.match(/^HTTP\/[\d.]+\s+(\d{3})/)?.[1] ?? 'failed';
    if (probe) {
      const key = `${probe[1] === 'issues' ? 'issues' : 'runs'} ${status}`;
      tally.probes[key] = (tally.probes[key] ?? 0) + 1;
      console.error(`${clock()}  probe ${key}`);
    } else {
      const cost = Number(/"rateLimit":\{"cost":(\d+)/.exec(result.stdout)?.[1] ?? 0);
      tally.reads += 1;
      tally.points += cost;
      console.error(`${clock()}  graphql ${status}, ${cost} pts`);
    }
    return result;
  },
  log: (m) => console.error(`${clock()}  github: ${m}`),
});

let stop = false;
const loop = (async () => {
  while (!stop) {
    const sleep = await poller.tick();
    await new Promise((r) => setTimeout(r, Math.min(sleep, 1_000)));
  }
})();

/** Waits until `seen()` holds, checking every 250 ms; the ms it took from `fromMs`. */
const until = async (seen: () => boolean, fromMs: number) => {
  while (!seen()) await new Promise((r) => setTimeout(r, 250));
  return Date.now() - fromMs;
};

await new Promise((r) => setTimeout(r, waitMin * 60_000));
const quiet = poller.schedule().get(repo)!;
console.error(`${clock()}  quiet for ${waitMin} min: probed every ${quiet.intervalMs / 1000}s`);

const made = await run('gh', [
  'issue',
  'create',
  '-R',
  repo,
  '--title',
  `#274 lag check ${new Date().toISOString()}`,
  '--body',
  'Opened by apps/signald/scripts/quiet-lag.ts to time how soon a quiet repo is read (chrischaps/Dashboard#274). Closed by it a moment later.',
]);
const n = Number(made.stdout.trim().match(/\/issues\/(\d+)/)?.[1]);
if (!Number.isFinite(n)) throw new Error(`couldn't open an issue: ${made.stderr}`);
const view = await run('gh', ['issue', 'view', String(n), '-R', repo, '--json', 'createdAt']);
const createdMs = Date.parse(JSON.parse(view.stdout).createdAt as string);
console.error(`${clock()}  opened #${n}`);
const openLag = await until(() => !!store.snapshot().issues[issueKey(repo, n)], createdMs);
console.error(
  `${clock()}  #${n} in the store, ${(openLag / 1000).toFixed(1)}s after GitHub made it`,
);

await run('gh', ['issue', 'close', String(n), '-R', repo, '--reason', 'not planned']);
const closedMs = Date.now();
const closeLag = await until(
  () => store.snapshot().issues[issueKey(repo, n)]?.state === 'closed',
  closedMs,
);
console.error(`${clock()}  #${n} closed in the store, ${(closeLag / 1000).toFixed(1)}s after`);

stop = true;
await loop;
console.log(
  JSON.stringify(
    {
      repo,
      quietMinutes: waitMin,
      probeIntervalS: quiet.intervalMs / 1000,
      issue: n,
      quietLagS: openLag / 1000,
      activeLagS: closeLag / 1000,
      ...tally,
    },
    null,
    2,
  ),
);
store.close();
