#!/usr/bin/env node
// Files an approved proposal as linked issues (#105 for a plain session; #106 builds Signal's
// route on it):
//
//   node <skill>/scripts/file.mjs <proposal.json> [--dry-run] [--record <file>]
//
// In order: the labels the tickets need (any of REQUEST_LABELS the repo lacks is created; an
// area label the repo doesn't have is refused, never invented), then a new epic if there is
// one, then the tickets in filingOrder, so each body names its dependencies by real number.
// Then the links GitHub draws: each ticket a sub-issue of its epic, and "blocked by" for each
// dependency. A link the repo's API refuses becomes a warning; the "Part of" and "Depends on"
// lines in each body still say it.
//
// The record (default `<proposal>.filed.json`) holds each number as it is filed, so a retry
// after a failure files only what's missing and never a ticket twice. `--dry-run` prints what
// it would do and touches nothing. Prints `{ repo, epic, filed: [{ key, number, url }],
// warnings }`. Images aren't uploaded yet: #106 brings them, the way spike #102 found.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  REQUEST_LABELS,
  checkProposal,
  epicBody,
  filingOrder,
  ticketBody,
  ticketLabels,
} from './proposal.ts';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const at = args.indexOf('--record');
const file = args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1));
if (!file) {
  console.error('usage: file.mjs <proposal.json> [--dry-run] [--record <file>]');
  process.exit(2);
}
const recordPath = at >= 0 ? args[at + 1] : `${file.replace(/\.json$/, '')}.filed.json`;

const p = JSON.parse(readFileSync(file, 'utf8'));
const problems = checkProposal(p);
if (problems.length) fail(`the proposal has problems:\n${problems.join('\n')}`);
const repo = p.request.project;

/** What's been filed so far, by key; `epic` for a new epic. Written after every create. */
const record = existsSync(recordPath)
  ? JSON.parse(readFileSync(recordPath, 'utf8'))
  : { repo, numbers: {}, epic: null };
if (record.repo !== repo) fail(`${recordPath} is a record for ${record.repo}, not ${repo}`);
const save = () => dry || writeFileSync(recordPath, JSON.stringify(record, null, 1) + '\n');

const warnings = [];
const plan = [];

function gh(argv, input) {
  if (dry) {
    plan.push(['gh', ...argv].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' '));
    return '';
  }
  return execFileSync('gh', argv, {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function fail(why) {
  process.stderr.write(why + '\n');
  process.exit(1);
}

// --- Labels -------------------------------------------------------------------------------------

const have = new Set(
  JSON.parse(
    execFileSync('gh', ['label', 'list', '-R', repo, '--limit', '500', '--json', 'name'], {
      encoding: 'utf8',
    }),
  ).map((l) => l.name),
);
const epicNew = typeof p.bodyOfWork === 'object' && 'new' in p.bodyOfWork;
const needed = new Set(p.tickets.flatMap((t) => ticketLabels(t, p.bodyOfWork)));
if (epicNew) needed.add('epic').add('requested');
const managed = new Map(REQUEST_LABELS.map((l) => [l.name, l]));
const unknown = [...needed].filter((n) => !have.has(n) && !managed.has(n));
if (unknown.length)
  fail(`${repo} has no label ${unknown.join(', ')}; make it or take it off the ticket first`);
for (const name of needed)
  if (!have.has(name)) {
    const l = managed.get(name);
    gh(['label', 'create', name, '-R', repo, '--color', l.color, '--description', l.description]);
  }

// --- Issues -------------------------------------------------------------------------------------

/** Files one issue; returns its number. The body goes on stdin, so no length or quoting limit. */
function create(title, body, labels) {
  const url = gh(
    [
      'issue',
      'create',
      '-R',
      repo,
      '--title',
      title,
      '--body-file',
      '-',
      ...labels.flatMap((l) => ['--label', l]),
    ],
    body,
  );
  if (dry) return 0;
  const n = Number(url.match(/\/issues\/(\d+)\s*$/)?.[1]);
  if (!n) fail(`gh issue create said ${url}`);
  return n;
}

let epic = null;
if (epicNew) {
  if (record.epic === null) {
    const n = create(p.bodyOfWork.new.title, epicBody(p), ['epic', 'requested']);
    if (!dry) {
      record.epic = n;
      save();
    }
  }
  epic = record.epic === null ? '#<epic>' : `#${record.epic}`;
} else if (typeof p.bodyOfWork === 'object' && p.bodyOfWork.existing.startsWith('#')) {
  epic = p.bodyOfWork.existing;
}

const byKey = new Map(p.tickets.map((t) => [t.key, t]));
for (const key of filingOrder(p)) {
  if (record.numbers[key] !== undefined) continue;
  const t = byKey.get(key);
  const body = ticketBody(p, t, { numbers: record.numbers, ...(epic ? { epic } : {}) });
  const n = create(t.title, body, ticketLabels(t, p.bodyOfWork));
  if (!dry) {
    record.numbers[key] = n;
    save();
  }
}

// The epic's table, now with every ticket's number.
if (epicNew && !dry)
  gh(
    ['issue', 'edit', String(record.epic), '-R', repo, '--body-file', '-'],
    epicBody(p, { numbers: record.numbers }),
  );

// --- Links --------------------------------------------------------------------------------------

/** The REST id GitHub's relation APIs take, which isn't the issue number. */
const ids = new Map();
const idOf = (n) => {
  if (!ids.has(n)) ids.set(n, gh(['api', `repos/${repo}/issues/${n}`, '--jq', '.id']));
  return ids.get(n);
};
const link = (what, argv) => {
  if (dry) return void plan.push(`link ${what}`);
  try {
    gh(argv);
  } catch (e) {
    const why = String(e.stderr || e.message)
      .trim()
      .split('\n')[0];
    // Already linked (a retry) is what we wanted.
    if (!/already|exists|duplicate/i.test(why)) warnings.push(`${what}: ${why}`);
  }
};

// In a dry run nothing has a number yet; the plan names tickets by key.
const ref = (k) => (k.startsWith('#') ? k : dry ? k : `#${record.numbers[k]}`);
const num = (k) => ref(k).slice(1);
for (const key of filingOrder(p)) {
  if (epic)
    link(`${ref(key)} as a sub-issue of ${epic ?? 'the epic'}`, [
      'api',
      '-X',
      'POST',
      `repos/${repo}/issues/${epic.slice(1)}/sub_issues`,
      '-F',
      `sub_issue_id=${dry ? 0 : idOf(num(key))}`,
    ]);
  for (const d of byKey.get(key).dependsOn)
    link(`${ref(key)} blocked by ${ref(d)}`, [
      'api',
      '-X',
      'POST',
      `repos/${repo}/issues/${num(key)}/dependencies/blocked_by`,
      '-F',
      `issue_id=${dry ? 0 : idOf(num(d))}`,
    ]);
}

const url = (n) => `https://github.com/${repo}/issues/${n}`;
process.stdout.write(
  JSON.stringify(
    {
      repo,
      ...(dry ? { dryRun: true, plan } : {}),
      epic: record.epic ? { number: record.epic, url: url(record.epic) } : (epic ?? null),
      filed: filingOrder(p).map((key) => ({
        key,
        title: byKey.get(key).title,
        number: record.numbers[key] ?? null,
        url: record.numbers[key] ? url(record.numbers[key]) : null,
      })),
      warnings,
    },
    null,
    1,
  ) + '\n',
);
