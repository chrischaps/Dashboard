// Spike #267: how far Signal lags GitHub, from the event log Signal already keeps.
//
// Every row of signal.db's `event` table says when Signal saw a change (`at`); most payloads
// also say when GitHub says it happened (a PR's createdAt or mergedAt, an issue's updatedAt, a
// run's updatedAt, a claim commit's time). The difference is the lag. Each sample is split by
// kind, by whether the repo was active or quiet when the change happened (Signal's own rule: a
// GitHub change in the hour before), and by where the change came from: an agent on this
// machine, an agent on another machine, Chris, or GitHub itself (CI). It makes no GitHub calls
// unless --checks is given, which reads each PR head's check runs (1 core request each, cached).
//
//   node docs/spikes/github-lag.mjs [--db <path>] [--since 2026-11-05] [--until 2026-11-06]
//                                   [--host MSI] [--checks] [--json out.json]
//
// Read a copy of signal.db, not the live one, if Signal is running: cp ~/.signal/signal.db* <dir>.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// execa from signald's own dependencies, as the other spike scripts load it.
const signald = resolve(import.meta.dirname, '../../apps/signald');
const { execaSync } = await import(pathToFileURL(`${signald}/node_modules/execa/index.js`).href);

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);
const DB = opt('db', join(homedir(), '.signal', 'signal.db'));
const SINCE = opt('since', '0000');
const UNTIL = opt('until', '9999');
const HOST = opt('host', hostname()).toUpperCase();
/** A lag longer than this is Signal having been off or a first read, not a poll's wait. */
const CUTOFF_MS = 2 * 3600_000;
const ACTIVE_WINDOW_MS = 3600_000;
const GITHUB_KINDS = ['issue.updated', 'pr.opened', 'pr.merged', 'pr.checks', 'pr.updated', 'ci.runs'];

const db = new DatabaseSync(DB, { readOnly: true });
const rows = db
  .prepare(`select id, at, kind, project_id, payload from event where at >= ? and at < ? order by id`)
  .all(SINCE, UNTIL)
  .map((r) => ({ ...r, ms: Date.parse(r.at), p: JSON.parse(r.payload) }));

// --- When each repo last changed on GitHub, as Signal saw it: for active/quiet. ---------------
const seenAt = new Map(); // project -> sorted ms of GitHub-sourced events
for (const r of rows)
  if (GITHUB_KINDS.includes(r.kind) && r.project_id)
    (seenAt.get(r.project_id) ?? seenAt.set(r.project_id, []).get(r.project_id)).push(r.ms);
/** Active when Signal had seen a GitHub change in the repo in the hour before `ms`. */
function activeAt(project, ms) {
  const list = seenAt.get(project) ?? [];
  return list.some((t) => t < ms - 1000 && t >= ms - ACTIVE_WINDOW_MS);
}

// --- When Signal started (or the machine woke). A change from before a start, seen on its
// first read, measures how long Signal was off, not how it polls. Two marks: a quota reading of
// "Signal's 0" in the middle of GitHub's hour (a fresh signald has spent nothing; a running one
// has, unless the hour has only just begun), and a reading after more than 70 minutes without
// one (they come at least hourly while it runs: a sleep, or GitHub out of reach).
const starts = [];
let lastQuota = null;
for (const r of db.prepare(`select at, payload from event where kind = 'github.quota' order by id`).all()) {
  const ms = Date.parse(r.at);
  const q = JSON.parse(r.payload).quota;
  const midHour = Date.parse(q.graphql.resetAt) - ms < 58 * 60_000;
  if ((q.signalUsed === 0 && midHour) || lastQuota === null || ms - lastQuota > 70 * 60_000) starts.push(ms);
  lastQuota = ms;
}
/** The start whose first reads (its first 15 minutes) saw `ms`, if the change predates it. */
const startBetween = (ghMs, ms) => starts.some((s) => ghMs < s && ms >= s - 60_000 && ms - s < 15 * 60_000);

// --- Who held each claim, to say which machine an agent's PR came from. --------------------
const claims = []; // {project, n, by, ms}
// Claims taken before --since still name their machine: read them all.
for (const r of db.prepare(`select project_id, payload from event where kind = 'claim.taken'`).all()) {
  const p = JSON.parse(r.payload);
  claims.push({ project: r.project_id, n: p.n, by: p.by, ms: Date.parse(p.at) });
}
const machineOf = (by) => String(by ?? '').split('-')[0].toUpperCase() || null;
function holder(project, n, beforeMs) {
  let best = null;
  for (const c of claims)
    if (c.project === project && c.n === n && c.ms <= beforeMs + 60_000 && (!best || c.ms > best.ms)) best = c;
  return best ? machineOf(best.by) : null;
}
const where = (machine) => (machine === null ? 'agent, machine unknown' : machine === HOST ? 'agent here' : `agent elsewhere`);

// --- PR checks: when GitHub says they finished (only with --checks). ----------------------
const CACHE = join(process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, 'tmp') : '.', 'github-lag-checks.json');
const checkCache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
function checksDoneAt(project, sha) {
  const key = `${project}@${sha}`;
  if (!(key in checkCache)) {
    try {
      const { stdout } = execaSync('gh', ['api', `repos/${project}/commits/${sha}/check-runs?per_page=100`, '--jq', '[.check_runs[].completed_at] | map(select(.)) | max']);
      checkCache[key] = stdout.trim() || null;
    } catch {
      checkCache[key] = null;
    }
  }
  return checkCache[key];
}

// --- The samples. -------------------------------------------------------------------------
const samples = []; // {kind, project, ref, ghMs, ms, lag, source, active}
const add = (kind, r, ghTime, source, ref) => {
  if (!ghTime) return;
  const ghMs = Date.parse(ghTime);
  samples.push({
    kind, project: r.project_id, ref, ghMs, ms: r.ms, lag: r.ms - ghMs, source,
    active: activeAt(r.project_id, ghMs), onStart: startBetween(ghMs, r.ms),
  });
};

const lastIssue = new Map(); // project#n -> issue payload last seen
const lastRuns = new Map(); // project -> Map(runId -> run)
for (const r of rows) {
  const { kind, p } = r;
  if (kind === 'pr.opened') {
    // Agents open every PR here (`land`, or a chore branch with no claim); the claim on the
    // issue it closes names the machine.
    const pr = p.pr;
    add(kind, r, pr.createdAt, where(pr.issueN == null ? null : holder(pr.projectId, pr.issueN, Date.parse(pr.createdAt))), `${pr.projectId}#${pr.n}`);
  } else if (kind === 'pr.merged') {
    add(kind, r, p.pr.mergedAt, 'Chris', `${p.pr.projectId}#${p.pr.n}`);
  } else if (kind === 'pr.checks' && flag('checks')) {
    add(kind, r, checksDoneAt(p.pr.projectId, p.pr.headSha), 'GitHub (CI)', `${p.pr.projectId}#${p.pr.n}`);
  } else if (kind === 'claim.taken') {
    add(kind, r, p.at, where(machineOf(p.by)), `${p.projectId}#${p.n}`);
  } else if (kind === 'issue.updated') {
    const i = p.issue;
    const key = `${i.projectId}#${i.n}`;
    const before = lastIssue.get(key);
    lastIssue.set(key, i);
    // A claim's stub, or Signal merging its own claims in: GitHub didn't change.
    if (!i.updatedAt || before?.updatedAt === i.updatedAt) continue;
    // What changed says who changed it.
    let what;
    if (!before && Math.abs(Date.parse(i.createdAt) - Date.parse(i.updatedAt)) < 60_000) what = 'issue.filed';
    else if (before && before.state !== i.state && i.state === 'closed') what = 'issue.closed';
    else if (before && !before.labels?.includes('claimed') && i.labels?.includes('claimed')) what = 'issue.claimed';
    else what = 'issue.edited';
    const source =
      what === 'issue.filed' ? (i.labels?.includes('requested') ? 'Request Work' : 'agent or Chris')
      : what === 'issue.closed' ? 'Chris (a merge)'
      : what === 'issue.claimed' ? where(holder(i.projectId, i.n, Date.parse(i.updatedAt)))
      : 'agent or Chris';
    add(what, r, i.updatedAt, source, key);
  } else if (kind === 'ci.runs') {
    const before = lastRuns.get(p.projectId);
    const now = new Map(p.runs.map((run) => [run.id, run]));
    lastRuns.set(p.projectId, now);
    if (!before) continue; // the first read after a start: no "before" to diff against
    for (const run of p.runs) {
      const old = before.get(run.id);
      if (old && old.status === run.status && old.conclusion === run.conclusion) continue;
      const k = run.status === 'completed' ? 'ci.finished' : 'ci.started';
      add(k, r, k === 'ci.started' && !old ? run.createdAt : run.updatedAt, 'GitHub (CI)', run.url);
    }
  }
}
if (flag('checks')) writeFileSync(CACHE, JSON.stringify(checkCache, null, 1));

// --- Report. ------------------------------------------------------------------------------
const onStart = samples.filter((s) => s.onStart).length;
const kept = samples.filter((s) => !s.onStart && s.lag >= -5000 && s.lag <= CUTOFF_MS);
const dropped = samples.length - kept.length;
const q = (xs, f) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))];
};
const fmt = (ms) => {
  if (ms === null) return '–';
  const s = Math.max(0, ms) / 1000;
  return s < 90 ? `${s.toFixed(0)} s` : s < 5400 ? `${(s / 60).toFixed(1)} min` : `${(s / 3600).toFixed(1)} h`;
};
const stats = (xs) => ({ n: xs.length, p50: q(xs, 0.5), p90: q(xs, 0.9), max: xs.length ? Math.max(...xs) : null });
const group = (by) => {
  const m = new Map();
  for (const s of kept) {
    const k = by(s);
    (m.get(k) ?? m.set(k, []).get(k)).push(s.lag);
  }
  return [...m.entries()].map(([k, xs]) => ({ key: k, ...stats(xs) })).sort((a, b) => a.key.localeCompare(b.key));
};
const table = (title, rows) => {
  console.log(`\n${title}\n${'| | n | p50 | p90 | max |'}\n| --- | --- | --- | --- | --- |`);
  for (const r of rows) console.log(`| ${r.key} | ${r.n} | ${fmt(r.p50)} | ${fmt(r.p90)} | ${fmt(r.max)} |`);
};

const days = [...new Set(kept.map((s) => new Date(s.ms).toISOString().slice(0, 10)))];
console.log(`signal.db ${DB}\n${rows.length} events, ${SINCE} to ${UNTIL}; this machine is ${HOST}`);
console.log(`${starts.length} starts or wakes; ${kept.length} samples kept, ${dropped} dropped: ${onStart} from before a start, seen on its first reads, the rest over ${CUTOFF_MS / 3600_000} h or under -5 s`);
console.log(`days: ${days.join(', ')}`);
table('By kind, active and quiet', group((s) => `${s.kind} · ${s.active ? 'active' : 'quiet'}`));
table('By kind', group((s) => s.kind));
table('By source', group((s) => `${s.source} · ${s.active ? 'active' : 'quiet'}`));
table('By kind and source', group((s) => `${s.kind} · ${s.source}`));
// How much of each kind already meets a target: the share seen within 10 s, 30 s, 1 and 5 min.
console.log('\nShare seen within\n| | n | 10 s | 30 s | 1 min | 5 min |\n| --- | --- | --- | --- | --- | --- |');
for (const k of [...new Set(kept.map((s) => s.kind))].sort()) {
  const xs = kept.filter((s) => s.kind === k).map((s) => s.lag);
  const pct = (lim) => `${Math.round((100 * xs.filter((x) => x <= lim).length) / xs.length)}%`;
  console.log(`| ${k} | ${xs.length} | ${pct(10_000)} | ${pct(30_000)} | ${pct(60_000)} | ${pct(300_000)} |`);
}
// The day's activity, to read the lag beside: changes Signal saw, per day, and repos changed.
console.log('\nActivity per day (UTC)\n| day | samples | repos changed | active share | p50 | p90 |\n| --- | --- | --- | --- | --- | --- |');
for (const d of days) {
  const s = kept.filter((x) => new Date(x.ms).toISOString().startsWith(d));
  const lags = s.map((x) => x.lag);
  console.log(`| ${d} | ${s.length} | ${new Set(s.map((x) => x.project)).size} | ${Math.round((100 * s.filter((x) => x.active).length) / s.length)}% | ${fmt(q(lags, 0.5))} | ${fmt(q(lags, 0.9))} |`);
}
const out = opt('json');
if (out) writeFileSync(out, JSON.stringify({ host: HOST, since: SINCE, until: UNTIL, dropped, samples: kept }, null, 1));
