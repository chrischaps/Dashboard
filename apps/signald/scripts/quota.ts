// The GitHub quota meter (#181), checked against GitHub. It polls one repo once through the
// collector (one GraphQL query, a few points), reads `gh api rate_limit` the way the collector
// does, and prints the meter's reading beside what GitHub says straight after: `rate_limit`
// read three times (to show the read is free) and the GraphQL counter from a response's headers.
// Run: pnpm --filter @signal/signald quota [owner/repo]
import { contextFor } from '../src/collectors/collector.js';
import { githubPoller } from '../src/collectors/github.js';
import { parseGhOutput } from '../src/collectors/github/response.js';
import { run } from '../src/run.js';
import { Store } from '../src/store/store.js';

const repo = process.argv.slice(2).find((a) => a.includes('/')) ?? 'chrischaps/Dashboard';

const store = Store.open({ path: ':memory:' });
store.publish({
  kind: 'project.upserted',
  project: {
    id: repo,
    name: repo.split('/')[1]!,
    path: '.',
    remote: `https://github.com/${repo}.git`,
    aliases: [],
    hidden: false,
    links: [],
  },
});
const poller = githubPoller(contextFor(store, 'github'), {
  log: (m) => console.error(`github: ${m}`),
});
await poller.tick();
await poller.readQuota();
const meter = store.githubQuota();

const rateLimit = async () => {
  const out = await run('gh', ['api', 'rate_limit']);
  const r = JSON.parse(out.stdout) as {
    resources: Record<string, { used: number; limit: number; reset: number }>;
  };
  return { graphql: r.resources.graphql!, core: r.resources.core! };
};
const reads = [await rateLimit(), await rateLimit(), await rateLimit()];
const headers = parseGhOutput(
  (await run('gh', ['api', 'graphql', '-i', '-f', 'query={ rateLimit { cost } }'])).stdout,
).headers;

const at = (s: number) => new Date(s * 1000).toISOString();
console.log(
  JSON.stringify(
    {
      repo,
      meter,
      rateLimit: reads.map((r) => ({
        graphql: `${r.graphql.used}/${r.graphql.limit}, resets ${at(r.graphql.reset)}`,
        core: `${r.core.used}/${r.core.limit}, resets ${at(r.core.reset)}`,
      })),
      rateLimitIsFree: new Set(reads.map((r) => r.graphql.used)).size === 1,
      graphqlHeaders: `${headers['x-ratelimit-used']}/${headers['x-ratelimit-limit']}, resets ${at(Number(headers['x-ratelimit-reset']))}`,
    },
    null,
    2,
  ),
);
store.close();
