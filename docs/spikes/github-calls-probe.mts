// Spike #186 (docs/spikes/github-rate-limits.md): what Signal's GitHub reads cost, and what a
// conditional REST probe in front of them would. Three parts, all read-only:
//
//   cost <owner/repo>...   each repo's poll (REPO_QUERY, as the collector sends it) priced with
//                          rateLimit(dryRun: true), which spends nothing; then all of them
//                          batched into one query, and the poll with each heavy part taken out
//   etag <owner/repo>      the two probes (issues by update, Actions runs): asked plainly, then
//                          with If-None-Match, and the core budget read around each
//   watch <owner/repo> <m> the two probes every minute for m minutes: how often each says 200
//   counters <n>           n real polls of an empty repo (4 points each, so 4n are spent): the
//                          used count each one's headers report, beside `rate_limit` around them
//
// Run it from apps/signald, where tsx is:
//   node --import tsx ../../docs/spikes/github-calls-probe.mts cost chrischaps/bridge chrischaps/dashboard
import { REPO_QUERY } from '../../apps/signald/src/collectors/github/query.ts';
import { parseGhOutput } from '../../apps/signald/src/collectors/github/response.ts';
import { run } from '../../apps/signald/src/run.ts';

const [mode, ...rest] = process.argv.slice(2);
const at = () => new Date().toISOString().slice(11, 19);

/** The poll as the collector sends it, its rateLimit asked as a dry run. */
const dry = (query: string) => query.replace('rateLimit {', 'rateLimit(dryRun: true) {');

async function price(query: string, vars: string[]): Promise<number | string> {
  const r = await run('gh', ['api', 'graphql', '-f', `query=${dry(query)}`, ...vars]);
  const body = JSON.parse(r.stdout || '{}') as {
    data?: { rateLimit?: { cost: number } };
    errors?: { message: string }[];
  };
  return body.data?.rateLimit?.cost ?? body.errors?.[0]?.message ?? `gh exited ${r.exitCode}`;
}

const since = new Date(Date.now() - 48 * 3600_000).toISOString();
const repoVars = (id: string) => {
  const [owner, name] = id.split('/');
  return ['-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `since=${since}`];
};

/** REPO_QUERY with every repo aliased into one request: is batching cheaper per repo? */
function batched(ids: string[]): string {
  const body = REPO_QUERY.match(/repository\(owner: \$owner, name: \$name\) \{([\s\S]*?)\n {2}\}\n\}/)![1];
  const aliases = ids
    .map((id, i) => {
      const [owner, name] = id.split('/');
      return `  r${i}: repository(owner: "${owner}", name: "${name}") {${body}\n  }`;
    })
    .join('\n');
  const fragments = REPO_QUERY.slice(REPO_QUERY.indexOf('fragment'));
  return `query ($since: DateTime!) {\n  rateLimit { cost remaining resetAt }\n${aliases}\n}\n${fragments}`;
}

/** The poll with one part cut out, to see where the points go. */
const without: Record<string, (q: string) => string> = {
  'CI history (60 commits × 5 suites)': (q) =>
    q.replace(/defaultBranchRef \{[\s\S]*?\n {4}\}\n(?= {2}\}\n\})/, ''),
  'open issues (100 × labels)': (q) => q.replace('first: 100, orderBy', 'first: 1, orderBy'),
  'merged PRs (20 × reviews, closing refs)': (q) => q.replace('MERGED, first: 20', 'MERGED, first: 1'),
  'open PRs (30 × reviews, closing refs)': (q) => q.replace('OPEN, first: 30', 'OPEN, first: 1'),
};

async function cost(ids: string[]) {
  for (const id of ids) console.log(`${id}: ${await price(REPO_QUERY, repoVars(id))} points a poll`);
  const one = ids[0]!;
  for (const [part, cut] of Object.entries(without))
    console.log(`  ${one} without ${part}: ${await price(cut(REPO_QUERY), repoVars(one))}`);
  if (ids.length > 1)
    console.log(
      `all ${ids.length} in one query: ${await price(batched(ids), ['-f', `since=${since}`])} points`,
    );
}

/** One probe: 200 with a new ETag, 304 (free), or an error. */
async function probe(path: string, etag?: string) {
  const r = await run('gh', [
    'api',
    '-i',
    ...(etag ? ['-H', `If-None-Match: ${etag}`] : []),
    path,
  ]);
  // A 304 has no body, so `gh -i` prints its headers with no blank line after them, and
  // parseGhOutput (which looks for one) reads no status. The follow-up has to handle that.
  const res = /\r?\n\r?\n/.test(r.stdout) ? parseGhOutput(r.stdout) : parseGhOutput(`${r.stdout}\n\n`);
  return {
    status: res.status,
    etag: res.headers['etag'] ?? etag,
    used: res.headers['x-ratelimit-used'],
    exitCode: r.exitCode,
  };
}

const probes = (id: string) => [
  `repos/${id}/issues?state=all&sort=updated&direction=desc&per_page=1`,
  `repos/${id}/actions/runs?per_page=1`,
];

const coreUsed = async () =>
  (await run('gh', ['api', 'rate_limit', '--jq', '.resources.core.used'])).stdout.trim();

async function etag(id: string) {
  for (const path of probes(id)) {
    const before = await coreUsed();
    const plain = await probe(path);
    const mid = await coreUsed();
    const again = await probe(path, plain.etag);
    const after = await coreUsed();
    console.log(
      `${path}\n  plain ${plain.status}: core ${before} → ${mid}\n  If-None-Match ${again.status} (gh exit ${again.exitCode}): core ${mid} → ${after}`,
    );
  }
}

async function watch(id: string, minutes: number) {
  const tags = new Map<string, string | undefined>();
  for (const path of probes(id)) tags.set(path, (await probe(path)).etag);
  const changed = new Map<string, number>(probes(id).map((p) => [p, 0]));
  for (let m = 1; m <= minutes; m++) {
    await new Promise((r) => setTimeout(r, 60_000));
    const line: string[] = [];
    for (const path of probes(id)) {
      const r = await probe(path, tags.get(path));
      if (r.status === 200) {
        tags.set(path, r.etag);
        changed.set(path, changed.get(path)! + 1);
      }
      line.push(`${path.includes('/actions/') ? 'runs' : 'issues'} ${r.status}`);
    }
    console.log(`${at()} ${line.join('  ')}`);
  }
  for (const [path, n] of changed) console.log(`${path}: changed in ${n} of ${minutes} minutes`);
}

/**
 * GitHub keeps two GraphQL counters and charges each request to one of them. Each poll's
 * X-RateLimit-Used says which it hit; `rate_limit` moves only by the polls that hit the low one.
 */
async function counters(n: number) {
  const low = async () =>
    Number((await run('gh', ['api', 'rate_limit', '--jq', '.resources.graphql.used'])).stdout);
  const before = await low();
  const used: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = await run('gh', ['api', 'graphql', '-i', '-f', `query=${REPO_QUERY}`, ...repoVars('chrischaps/bridge')]);
    used.push(Number(parseGhOutput(r.stdout).headers['x-ratelimit-used']));
  }
  const after = await low();
  console.log(`header used, poll by poll: ${used.join(', ')}`);
  console.log(`rate_limit used: ${before} → ${after} (+${after - before})`);
}

if (mode === 'cost') await cost(rest);
else if (mode === 'etag') await etag(rest[0]!);
else if (mode === 'watch') await watch(rest[0]!, Number(rest[1] ?? 10));
else if (mode === 'counters') await counters(Number(rest[0] ?? 6));
else console.error('modes: cost <owner/repo>... | etag <owner/repo> | watch <owner/repo> <minutes> | counters <n>');
