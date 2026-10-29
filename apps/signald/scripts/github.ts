// The GitHub collector (#7), checked against `gh issue list` and `gh pr list` (#77). It finds the
// repos with the real registry scan, polls the named ones once through the collector (one GraphQL
// query each) into an in-memory store, and prints the collector's open issues and PRs beside
// gh's, asked straight after. It also prints what each query cost. It only reads.
// Run: pnpm --filter @signal/signald github [owner/repo ...] [--json]
import { readFileSync } from 'node:fs';
import { contextFor } from '../src/collectors/collector.js';
import { githubPoller, startOfDay } from '../src/collectors/github.js';
import {
  DEFAULT_LOCAL_CONFIG,
  DEFAULT_SHARED_CONFIG_PATH,
  mergeConfig,
  validateConfigLayer,
} from '../src/registry/config.js';
import { scanRegistry } from '../src/registry/scan.js';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const asked = process.argv.slice(2).filter((a) => a.includes('/'));
const wanted = asked.length > 0 ? asked : ['chrischaps/thecapitol', 'chrischaps/soba'];

const shared = validateConfigLayer(JSON.parse(readFileSync(DEFAULT_SHARED_CONFIG_PATH, 'utf8')));
if (!shared.ok) throw new Error(shared.errors.join('\n'));
const { config } = mergeConfig(shared.layer, DEFAULT_LOCAL_CONFIG);
const scan = await scanRegistry(config);

const store = Store.open({ path: ':memory:' });
store.publishAll(
  scan.projects
    .filter((p) => wanted.includes(p.id))
    .map((project) => ({
      kind: 'project.upserted' as const,
      project: { ...project, hidden: false },
    })),
);
const started = performance.now();
const calls: string[][] = [];
const costs: number[] = [];
const poller = githubPoller(contextFor(store, 'github'), {
  gh: async (args) => {
    calls.push(args);
    const result = await run('gh', args);
    const cost = /"rateLimit":\{"cost":(\d+)/.exec(result.stdout)?.[1];
    if (cost) costs.push(Number(cost));
    return result;
  },
  log: (m) => console.error(`github: ${m}`),
});
await poller.tick();
const ms = performance.now() - started;

const state = store.snapshot();
const rows = [];
for (const id of wanted) {
  const issues = Object.values(state.issues).filter((i) => i.projectId === id);
  const list = await run('gh', [
    'issue',
    'list',
    '-R',
    id,
    '--state',
    'open',
    '--limit',
    '1000',
    '--json',
    'number',
  ]);
  const gh = list.exitCode === 0 ? (JSON.parse(list.stdout) as unknown[]).length : null;
  const ghPulls = await ghNumbers(id, 'open');
  const ghMerged = await ghNumbers(id, 'merged', `merged:>=${midnightUtc(new Date())}`);
  const pulls = Object.values(state.pulls).filter((p) => p.projectId === id);
  const nums = (state: string) =>
    pulls
      .filter((p) => p.state === state)
      .map((p) => p.n)
      .sort((a, b) => a - b);
  rows.push({
    id,
    collector: issues.filter((i) => i.state === 'open').length,
    ghIssueList: gh,
    closedRecently: issues.filter((i) => i.state === 'closed').length,
    labelled: issues.filter((i) => i.state === 'open' && i.labels.length > 0).length,
    pulls: nums('open'),
    ghPrList: ghPulls,
    mergedToday: nums('merged'),
    ghMergedToday: ghMerged,
    pullDetail: pulls.map(
      (p) =>
        `#${p.n} ${p.state}${p.isDraft ? ' draft' : ''} · issue ${p.issueN ?? '-'} · ` +
        `checks ${p.checks ?? 'none'} · ${p.mergeable}/${p.mergeState} · ` +
        `${p.headSha.slice(0, 7)} · ${p.presentation ? 'presentation' : 'no presentation'}`,
    ),
    ci: (state.ci[id] ?? []).map(
      (r) => `${r.workflow} #${r.runNumber} ${r.conclusion ?? r.status}`,
    ),
  });
}

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify(
      { at: new Date().toISOString(), ms, queries: calls.length, costs, rows },
      null,
      2,
    ),
  );
} else {
  console.log(
    `${calls.length} GraphQL queries in ${ms.toFixed(0)} ms, costing ${costs.join(' + ')} points\n`,
  );
  for (const r of rows) {
    const match = r.collector === r.ghIssueList ? 'match' : 'MISMATCH';
    console.log(
      `${r.id.padEnd(24)} collector ${String(r.collector).padStart(4)}   gh issue list ${String(r.ghIssueList).padStart(4)}   ${match}`,
    );
    console.log(
      `${''.padEnd(24)} ${r.closedRecently} closed in the last 48 h · CI: ${r.ci.join(', ') || 'none'}`,
    );
    const same = (a: number[], b: number[] | null) => JSON.stringify(a) === JSON.stringify(b);
    console.log(
      `${''.padEnd(24)} open PRs ${r.pulls.join(' ') || '-'}   gh pr list ${r.ghPrList?.join(' ') || '-'}   ${same(r.pulls, r.ghPrList) ? 'match' : 'MISMATCH'}`,
    );
    console.log(
      `${''.padEnd(24)} merged today ${r.mergedToday.join(' ') || '-'}   gh ${r.ghMergedToday?.join(' ') || '-'}   ${same(r.mergedToday, r.ghMergedToday) ? 'match' : 'MISMATCH'}`,
    );
    for (const line of r.pullDetail) console.log(`${''.padEnd(26)}${line}`);
  }
}
store.close();

/** The PR numbers `gh pr list` gives, sorted; null if gh failed. */
async function ghNumbers(id: string, state: string, search?: string): Promise<number[] | null> {
  const args = ['pr', 'list', '-R', id, '--state', state, '--limit', '200', '--json', 'number'];
  const list = await run('gh', search ? [...args, '--search', search] : args);
  if (list.exitCode !== 0) return null;
  return (JSON.parse(list.stdout) as { number: number }[])
    .map((p) => p.number)
    .sort((a, b) => a - b);
}

/** Local midnight, as GitHub's search wants a time: `2026-10-29T07:00:00+00:00`. */
function midnightUtc(at: Date): string {
  return startOfDay(at)
    .toISOString()
    .replace(/\.\d+Z$/, '+00:00');
}
