#!/usr/bin/env node
// What the request-work skill reads before it proposes (#105), in one read-only call:
//
//   node <skill>/scripts/context.mjs [--days 30] [--notes 6]
//
// Run in the project's checkout. Prints one JSON object: the repo (owner/name), which of
// CLAUDE.md, README and the DESIGN/TICKETS docs exist, the repo's labels, every open issue and
// those closed in the last `--days`, the epics among them, and the newest Vault notes about the
// project with an excerpt of each. One script, so the skill's allowed-tools grant one command
// instead of a handful, and so the Vault (outside the checkout) is read here, not by the agent.
//
// Nothing here writes. A source that can't be read becomes a line in `warnings`, never a throw:
// a proposal made without the Vault is still a proposal.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const days = Number(opt('days', 30));
const noteCount = Number(opt('notes', 6));
const warnings = [];

const gh = (argv) =>
  JSON.parse(
    execFileSync('gh', argv, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 << 20,
    }),
  );
const tryGh = (what, argv, fallback) => {
  try {
    return gh(argv);
  } catch (e) {
    warnings.push(
      `${what}: ${
        String(e.stderr || e.message)
          .trim()
          .split('\n')[0]
      }`,
    );
    return fallback;
  }
};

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

const repo = tryGh('repo', ['repo', 'view', '--json', 'nameWithOwner,description'], null);
const slug = repo?.nameWithOwner ?? null;

// The docs a good lead reads first. Paths are relative to the checkout.
const DOCS = [
  'CLAUDE.md',
  'README.md',
  'DESIGN.md',
  'TICKETS.md',
  'docs/DESIGN.md',
  'docs/TICKETS.md',
];
const docs = DOCS.filter((d) => existsSync(join(root, d))).map((path) => ({
  path,
  lines: readFileSync(join(root, path), 'utf8').split('\n').length,
}));

const labels = tryGh(
  'labels',
  ['label', 'list', '--limit', '200', '--json', 'name,description'],
  [],
);

const FIELDS = 'number,title,labels,state,closedAt,updatedAt';
const brief = (i) => ({
  number: i.number,
  title: i.title,
  state: i.state.toLowerCase(),
  labels: i.labels.map((l) => l.name),
  ...(i.closedAt ? { closed: i.closedAt.slice(0, 10) } : {}),
});
const open = tryGh(
  'open issues',
  ['issue', 'list', '--state', 'open', '--limit', '500', '--json', FIELDS],
  [],
);
const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const closed = tryGh(
  'closed issues',
  [
    'issue',
    'list',
    '--state',
    'closed',
    '--limit',
    '200',
    '--search',
    `closed:>=${since}`,
    '--json',
    FIELDS,
  ],
  [],
);
const epics = open.filter((i) => i.labels.some((l) => l.name === 'epic')).map((i) => i.number);
// Milestones here are labels (m8-request-work), the way this workshop's repos group work.
const milestones = labels.map((l) => l.name).filter((n) => /^m\d+-/.test(n));

// --- The Vault -------------------------------------------------------------------------------

function vaultDir() {
  const conf = join(homedir(), '.signal', 'config.local.json');
  try {
    const v = JSON.parse(readFileSync(conf, 'utf8')).vault;
    if (typeof v === 'string') return resolve(v.replace(/^~(?=$|[\\/])/, homedir()));
  } catch {
    // no Signal config on this machine: the default below
  }
  return join(homedir(), 'OneDrive', 'Documents', "Claude's Vault");
}

/** What notes about this project are titled with: its repo name, spaced, and Signal's names. */
function noteNames() {
  if (!slug) return [];
  const name = slug.split('/')[1];
  const names = new Set([name, name.replace(/([a-z])([A-Z])/g, '$1 $2')]);
  const conf = join(root, 'signal.config.json');
  if (existsSync(conf)) {
    try {
      const p = JSON.parse(readFileSync(conf, 'utf8')).projects?.[slug.toLowerCase()];
      if (p?.name) names.add(p.name);
      for (const prefix of p?.vaultPrefixes ?? []) names.add(prefix.trim());
    } catch {
      warnings.push('signal.config.json is not JSON');
    }
  }
  return [...names].filter((n) => n.length >= 3).map((n) => n.toLowerCase());
}

function vaultNotes() {
  const dir = vaultDir();
  if (!existsSync(dir)) {
    warnings.push(`no Vault at ${dir}`);
    return { dir, notes: [] };
  }
  const names = noteNames();
  const notes = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && names.some((n) => f.toLowerCase().includes(n)))
    .map((f) => ({ f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, noteCount)
    .map(({ f, mtime }) => ({
      title: f.replace(/\.md$/, ''),
      modified: new Date(mtime).toISOString().slice(0, 10),
      excerpt: excerpt(readFileSync(join(dir, f), 'utf8')),
    }));
  return { dir, notes };
}

/** The note's body without frontmatter, cut at about 900 characters on a line break. */
function excerpt(text) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  if (body.length <= 900) return body;
  const cut = body.lastIndexOf('\n', 900);
  return body.slice(0, cut > 400 ? cut : 900) + '\n…';
}

const vault = vaultNotes();

// Compact, one issue to a line: a busy repo's 200 closed issues are the bulk of it, and every
// byte here is read by the model.
const lines = (xs) => '[\n' + xs.map((x) => ' ' + JSON.stringify(x)).join(',\n') + '\n]';
const head = {
  repo: slug,
  description: repo?.description ?? null,
  root,
  docs,
  labels: labels.map((l) => l.name),
  milestones,
  epics,
  closedSince: since,
  vault: vault.dir,
  // Where this run writes its draft for check.mjs, which a Write rule in the skill's
  // allowed-tools grants. Named here, uniquely: a model guesses the time, and two runs at once
  // must not check each other's drafts.
  draft: join(
    homedir(),
    '.signal',
    'requests',
    `${(slug ?? 'request').split('/').pop()}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${randomBytes(3).toString('hex')}.json`,
  ).replace(/\\/g, '/'),
  warnings,
};
process.stdout.write(
  JSON.stringify(head).slice(0, -1) +
    `,\n"open": ${lines(open.map(brief))},\n"closed": ${lines(closed.map(brief))},\n` +
    `"notes": ${JSON.stringify(vault.notes, null, 1)}}\n`,
);
