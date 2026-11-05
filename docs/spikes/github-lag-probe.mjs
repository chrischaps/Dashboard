// Spike #267: how soon each of GitHub's push-ish routes knows about a change, measured live.
//
// Each trial posts a comment on an issue (and deletes it after), then watches, every 2 s:
//   rest    GET /repos/{r}/issues/{n} with If-None-Match: when its updated_at moves (what a
//           probe of #268 would see; a 304 is free)
//   events  GET /repos/{r}/events with If-None-Match: when the IssueCommentEvent shows up
// and, with --hook, a repo webhook made for the run: when GitHub says it delivered the
// issue_comment event (`delivered_at` in the hook's delivery log). The hook points at an
// unresolvable .invalid host, so GitHub's attempt fails and no payload leaves GitHub; the
// delivery log still records when it tried. The hook is deleted at the end, even on a failure.
//
//   node docs/spikes/github-lag-probe.mjs chrischaps/dashboard 267 [trials=5] [--hook]
//
// Costs: a 200 is 1 core request, a 304 nothing; the hook is admin-only (repo owner here).
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// execa from signald's own dependencies, as the other spike scripts load it.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execaSync } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);

const [repo, issue, trialsArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const TRIALS = Number(trialsArg ?? 5);
const HOOK = process.argv.includes('--hook');
const TIMEOUT_MS = 10 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `gh api -i`, read as status, headers and JSON body. gh exits 1 on a 304, which is fine. */
function api(path, { method = 'GET', etag, fields = [] } = {}) {
  const argv = ['api', '-i', '-X', method, path, ...fields.flatMap((f) => ['-f', f])];
  if (etag) argv.push('-H', `If-None-Match: ${etag}`);
  // reject: false, as gh exits 1 on a 304 and the status line says what happened.
  const out = execaSync('gh', argv, { reject: false, stdin: 'ignore' }).stdout ?? '';
  const lines = out.split(/\r?\n/);
  const status = Number(lines[0]?.match(/^HTTP\/[\d.]+ (\d+)/)?.[1] ?? 0);
  const headers = {};
  let i = 1;
  for (; i < lines.length && lines[i].trim() !== ''; i++) {
    const m = lines[i].match(/^([^:]+):\s*(.*)$/);
    if (m) headers[m[1].toLowerCase()] = m[2];
  }
  const text = lines.slice(i + 1).join('\n').trim();
  return { status, headers, body: parseJson(text) };
}

/** The body as JSON, or null for a 304 or an error page that isn't JSON: the status says which. */
function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

let hookId = null;
async function main() {
  if (HOOK) {
    const made = api(`repos/${repo}/hooks`, {
      method: 'POST',
      fields: ['name=web', 'active=true', 'events[]=issue_comment', 'config[url]=https://signal-spike-267.invalid/hook', 'config[content_type]=json'],
    });
    hookId = made.body?.id;
    if (!hookId) throw new Error(`couldn't make the hook: ${made.status} ${JSON.stringify(made.body)}`);
    console.log(`hook ${hookId} made`);
    await sleep(5000);
  }
  const rows = [];
  for (let t = 1; t <= TRIALS; t++) {
    // Prime both ETags, so a change is the first 200.
    let restTag = api(`repos/${repo}/issues/${issue}`).headers.etag;
    const ev0 = api(`repos/${repo}/events?per_page=30`);
    let evTag = ev0.headers.etag;
    const pollInterval = ev0.headers['x-poll-interval'];
    const posted = api(`repos/${repo}/issues/${issue}/comments`, {
      method: 'POST',
      fields: [`body=Spike #267 latency probe ${t}/${TRIALS}: posted to time how soon GitHub reports it. Deleted in a moment.`],
    });
    const t0 = Date.now();
    const id = posted.body?.id;
    if (!id) throw new Error(`couldn't comment: ${posted.status}`);
    let rest = null;
    let events = null;
    let polls = { rest200: 0, rest304: 0, ev200: 0, ev304: 0 };
    while ((rest === null || events === null) && Date.now() - t0 < TIMEOUT_MS) {
      await sleep(2000);
      if (rest === null) {
        const r = api(`repos/${repo}/issues/${issue}`, { etag: restTag });
        if (r.status === 304) polls.rest304++;
        else if (r.status === 200) {
          polls.rest200++;
          restTag = r.headers.etag;
          if (Date.parse(r.body.updated_at) >= Date.parse(posted.body.created_at)) rest = Date.now() - t0;
        }
      }
      if (events === null) {
        const r = api(`repos/${repo}/events?per_page=30`, { etag: evTag });
        if (r.status === 304) polls.ev304++;
        else if (r.status === 200) {
          polls.ev200++;
          evTag = r.headers.etag;
          if (r.body.some((e) => e.type === 'IssueCommentEvent' && e.payload?.comment?.id === id)) events = Date.now() - t0;
        }
      }
    }
    let hook = null;
    if (HOOK) {
      for (let k = 0; k < 15 && hook === null; k++) {
        const d = api(`repos/${repo}/hooks/${hookId}/deliveries?per_page=50`).body ?? [];
        // A delivery for this comment: the one created after the post; delivered_at is GitHub's clock.
        const mine = d.filter((x) => x.event === 'issue_comment' && x.action === 'created' && Date.parse(x.delivered_at) >= Date.parse(posted.body.created_at) - 1000);
        const oldest = mine.sort((a, b) => Date.parse(a.delivered_at) - Date.parse(b.delivered_at))[0];
        if (oldest && !rows.some((r) => r.deliveryId === oldest.id)) hook = { ms: Date.parse(oldest.delivered_at) - Date.parse(posted.body.created_at), id: oldest.id, status: oldest.status };
        else await sleep(2000);
      }
    }
    api(`repos/${repo}/issues/comments/${id}`, { method: 'DELETE' });
    const row = { trial: t, created: posted.body.created_at, restMs: rest, eventsMs: events, hookMs: hook?.ms ?? null, deliveryId: hook?.id, hookStatus: hook?.status, pollInterval, ...polls };
    rows.push(row);
    console.log(JSON.stringify(row));
    await sleep(15_000);
  }
  const med = (xs) => {
    const s = xs.filter((x) => x !== null).sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
  };
  console.log(`\nmedian: rest ${med(rows.map((r) => r.restMs))} ms (2 s polls, so ±2 s), events ${med(rows.map((r) => r.eventsMs))} ms, hook ${med(rows.map((r) => r.hookMs))} ms (GitHub's clock, 1 s resolution)`);
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => {
    if (hookId) {
      api(`repos/${repo}/hooks/${hookId}`, { method: 'DELETE' });
      console.log(`hook ${hookId} deleted`);
    }
  });
