// The GitHub collector (#7), checked against `gh issue list`. It finds the repos with the real
// registry scan, polls the named ones once through the collector (one GraphQL query each) into an
// in-memory store, and prints the collector's open-issue count beside gh's. It only reads.
// Run: pnpm --filter @signal/signald github [owner/repo ...] [--json]
import { readFileSync } from 'node:fs';
import { contextFor } from '../src/collectors/collector.js';
import { githubPoller } from '../src/collectors/github.js';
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
const poller = githubPoller(contextFor(store, 'github'), {
  gh: (args) => (calls.push(args), run('gh', args)),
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
  rows.push({
    id,
    collector: issues.filter((i) => i.state === 'open').length,
    ghIssueList: gh,
    closedRecently: issues.filter((i) => i.state === 'closed').length,
    labelled: issues.filter((i) => i.state === 'open' && i.labels.length > 0).length,
    ci: (state.ci[id] ?? []).map(
      (r) => `${r.workflow} #${r.runNumber} ${r.conclusion ?? r.status}`,
    ),
  });
}

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify({ at: new Date().toISOString(), ms, queries: calls.length, rows }, null, 2),
  );
} else {
  console.log(`${calls.length} GraphQL queries in ${ms.toFixed(0)} ms\n`);
  for (const r of rows) {
    const match = r.collector === r.ghIssueList ? 'match' : 'MISMATCH';
    console.log(
      `${r.id.padEnd(24)} collector ${String(r.collector).padStart(4)}   gh issue list ${String(r.ghIssueList).padStart(4)}   ${match}`,
    );
    console.log(
      `${''.padEnd(24)} ${r.closedRecently} closed in the last 48 h · CI: ${r.ci.join(', ') || 'none'}`,
    );
  }
}
store.close();
