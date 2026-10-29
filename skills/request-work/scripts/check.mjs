#!/usr/bin/env node
// The request-work skill checks its own proposal before it answers (#105):
//
//   node <skill>/scripts/check.mjs [proposal.json]      (no file: the proposal on stdin)
//
// Run in the project's checkout. Prints `{ ok, problems, dropped, notes, proposal }`:
//
//   problems  what the skill must fix and check again: the schema (scripts/schema.ts, the daemon's
//             own checkSchema), checkProposal (dangling keys, cycles), an issue number named in
//             prose that isn't in the repo, a path that isn't there and couldn't be a new file.
//   dropped   `#n`s in dependsOn, duplicateOf or bodyOfWork that name no issue or PR in the repo.
//             They are removed from `proposal`, which the skill answers with: a made-up number
//             never reaches a filed ticket.
//   notes     paths that don't exist yet in a folder that does: new files, which is fine when the
//             ticket says it creates them.
//
// Read-only. Exits 0 when ok, 1 when there are problems, 2 when it can't read the proposal.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkProposal } from './proposal.ts';
import { checkSchema } from './schema.ts';

const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const schema = JSON.parse(readFileSync(join(here, '..', 'result.schema.json'), 'utf8'));

let proposal;
try {
  const file = process.argv[2];
  proposal = JSON.parse(readFileSync(file && file !== '-' ? file : 0, 'utf8'));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, problems: [`not JSON: ${e.message}`] }) + '\n');
  process.exit(2);
}

const problems = checkSchema(proposal, schema);
if (problems.length === 0) problems.push(...checkProposal(proposal));
const dropped = [];
const notes = [];

// --- Issue numbers -------------------------------------------------------------------------------

const ISSUE = /^#[1-9][0-9]*$/;
const repo = proposal?.request?.project;

/** Every issue and PR number in the repo; they share one sequence. Null when gh can't say. */
function knownNumbers() {
  if (typeof repo !== 'string') return null;
  const list = (kind) =>
    JSON.parse(
      execFileSync(
        'gh',
        [kind, 'list', '-R', repo, '--state', 'all', '--limit', '5000', '--json', 'number'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 },
      ),
    ).map((x) => x.number);
  try {
    return new Set([...list('issue'), ...list('pr')]);
  } catch (e) {
    notes.push(
      `issue numbers not checked: ${
        String(e.stderr || e.message)
          .trim()
          .split('\n')[0]
      }`,
    );
    return null;
  }
}

const known = Array.isArray(proposal?.tickets) ? knownNumbers() : null;
const exists = (ref) => !known || known.has(Number(ref.slice(1)));

if (known) {
  const body = proposal.bodyOfWork;
  if (
    body &&
    typeof body === 'object' &&
    ISSUE.test(body.existing ?? '') &&
    !exists(body.existing)
  ) {
    dropped.push(
      `bodyOfWork: ${body.existing} is not an issue in ${repo}; the proposal joins nothing`,
    );
    proposal.bodyOfWork = 'none';
  }
  proposal.tickets.forEach((t, i) => {
    const at = `tickets[${i}]`;
    if (Array.isArray(t.dependsOn))
      t.dependsOn = t.dependsOn.filter((d) => {
        if (!ISSUE.test(d) || exists(d)) return true;
        dropped.push(`${at}.dependsOn: ${d} is not an issue in ${repo}`);
        return false;
      });
    if (typeof t.duplicateOf === 'string' && !exists(t.duplicateOf)) {
      dropped.push(`${at}.duplicateOf: ${t.duplicateOf} is not an issue in ${repo}`);
      t.duplicateOf = null;
    }
  });
}

// --- What the prose names ------------------------------------------------------------------------

/** Every string in a ticket, with where it is. */
function* texts(v, at) {
  if (typeof v === 'string') yield [at, v];
  else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) yield* texts(v[i], `${at}[${i}]`);
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) yield* texts(x, `${at}.${k}`);
}

/**
 * A backticked span that reads as a path in the repo: a slash, no spaces, not a URL, route,
 * flag, glob or `owner/name`. `apps/web/src/x.ts`, `scripts/`. A bare `file.ts` could be
 * anywhere, so it isn't checked.
 */
function asPath(span) {
  const s = span.replace(/:\d+(-\d+)?$/, ''); // file.ts:42
  if (!/[\\/]/.test(s) || /\s|^[-/~$@.]|:\/\/|[*?<>{}()|=,:]/.test(s)) return null;
  if (/^[\w.-]+\/[\w.-]+$/.test(s) && !/\.\w+$/.test(s) && !existsSync(join(root, s))) return null; // owner/name
  return s.replace(/[\\/]$/, '');
}

const root = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return process.cwd();
  }
})();

const seenPaths = new Set();
for (const [at, text] of texts(proposal?.tickets ?? [], 'tickets')) {
  if (known)
    for (const m of text.matchAll(/(?<![\w&])#([1-9][0-9]*)\b/g))
      if (!exists(`#${m[1]}`))
        problems.push(`${at}: names #${m[1]}, which is not an issue in ${repo}`);
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const path = asPath(m[1]);
    if (!path || seenPaths.has(path)) continue;
    seenPaths.add(path);
    if (existsSync(join(root, path))) continue;
    // A new file, or a new folder in one that exists, is what tickets are for. A path two
    // folders deep into nothing is the shape a guessed one takes.
    if (existsSync(join(root, dirname(path))) || existsSync(join(root, dirname(dirname(path)))))
      notes.push(`${at}: \`${path}\` doesn't exist yet; fine if this ticket creates it`);
    else problems.push(`${at}: names \`${path}\`, and its folder isn't in the repo`);
  }
}

process.stdout.write(
  JSON.stringify({ ok: problems.length === 0, problems, dropped, notes, proposal }, null, 1) + '\n',
);
process.exit(problems.length === 0 ? 0 : 1);
