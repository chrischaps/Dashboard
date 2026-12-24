#!/usr/bin/env node
// What the decision-memo skill reads before it writes (#68), in one read-only call:
//
//   node <skill>/scripts/context.mjs <issue>
//
// Run in the project's checkout. Prints one JSON object: the issue in full (body, labels,
// every comment, any memo already drafted), the issues it names, and the Vault's threads on it:
// notes that name it (`(#N)` in the title, `#N` or `owner/repo#N` in the body) and belong to the
// project, the way Issue focus's direct threads do (#19). One script, so the skill's
// allowed-tools grant one command, and so the Vault (outside the checkout) is read here.
//
// Nothing here writes. A source that can't be read becomes a line in `warnings`, never a throw:
// a memo made without the Vault is still a memo.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const MARKER = '<!-- signal:decision-memo -->';
const n = Number(process.argv[2]);
if (!Number.isInteger(n) || n <= 0) {
  process.stderr.write('usage: node context.mjs <issue number>\n');
  process.exit(2);
}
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

const repo = tryGh('repo', ['repo', 'view', '--json', 'nameWithOwner'], null);
const slug = repo?.nameWithOwner ?? null;

const raw = tryGh(
  `issue #${n}`,
  [
    'issue',
    'view',
    String(n),
    '--json',
    'number,title,state,body,labels,author,createdAt,url,comments',
  ],
  null,
);
if (!raw) {
  process.stdout.write(JSON.stringify({ repo: slug, issue: null, warnings }, null, 1) + '\n');
  process.exit(1);
}

const comments = raw.comments.map((c) => ({
  author: c.author?.login ?? null,
  at: c.createdAt,
  url: c.url,
  memo: c.body.trimStart().startsWith(MARKER),
  body: c.body,
}));
const issue = {
  number: raw.number,
  title: raw.title,
  state: raw.state.toLowerCase(),
  labels: raw.labels.map((l) => l.name),
  author: raw.author?.login ?? null,
  opened: raw.createdAt,
  url: raw.url,
  body: raw.body,
};

// The issues it and its comments name, so a memo can say what each option touches.
const named = new Set();
for (const text of [raw.body, ...raw.comments.map((c) => c.body)])
  for (const m of text.matchAll(/(?<![\w/])#(\d{1,6})\b/g))
    if (Number(m[1]) !== n) named.add(Number(m[1]));
const related = [...named].slice(0, 12).map((k) => {
  const i = tryGh(
    `issue #${k}`,
    ['issue', 'view', String(k), '--json', 'number,title,state'],
    null,
  );
  return i ? { number: i.number, title: i.title, state: i.state.toLowerCase() } : { number: k };
});

// --- The Vault -------------------------------------------------------------------------------

/** Signal's two config files, the machine's own last so it wins: `~/.signal`, or SIGNAL_HOME. */
function signalConfigs() {
  const home = process.env.SIGNAL_HOME ?? join(homedir(), '.signal');
  const paths = [
    process.env.SIGNAL_CONFIG ?? join(home, 'signal.config.json'),
    join(home, 'config.local.json'),
  ];
  return paths.flatMap((path) => {
    if (!existsSync(path)) return [];
    try {
      return [JSON.parse(readFileSync(path, 'utf8'))];
    } catch {
      warnings.push(`${path} is not JSON`);
      return [];
    }
  });
}

/** The folder of notes Signal reads, or null when none is set. */
function vaultDir() {
  const set = signalConfigs().filter((c) => c.vault !== undefined);
  const v = set.at(-1)?.vault;
  return typeof v === 'string' ? resolve(v.replace(/^~(?=$|[\\/])/, homedir())) : null;
}

/** What notes about this project are titled with: its repo name, spaced, and Signal's names. */
function noteNames() {
  if (!slug) return [];
  const name = slug.split('/')[1];
  const names = new Set([name, name.replace(/([a-z])([A-Z])/g, '$1 $2')]);
  for (const config of signalConfigs()) {
    const p = config.projects?.[slug.toLowerCase()];
    if (p?.name) names.add(p.name);
    for (const prefix of p?.vaultPrefixes ?? []) names.add(prefix.trim());
  }
  return [...names].filter((x) => x.length >= 3).map((x) => x.toLowerCase());
}

/** The note's body without frontmatter, cut at about 1500 characters on a line break. */
function excerpt(text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
  if (body.length <= 1500) return body;
  const cut = body.lastIndexOf('\n', 1500);
  return body.slice(0, cut > 600 ? cut : 1500) + '\n…';
}

function threads() {
  const dir = vaultDir();
  if (dir === null) return { dir, notes: [] };
  if (!existsSync(dir)) {
    warnings.push(`no Vault at ${dir}`);
    return { dir, notes: [] };
  }
  const names = noteNames();
  const own = (f) => names.some((x) => f.toLowerCase().includes(x));
  const bare = new RegExp(`(?<![\\w/])#${n}(?!\\d)`);
  const full = slug ? `${slug.toLowerCase()}#${n}` : null;
  const notes = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    const path = join(dir, f);
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue; // cloud-only: OneDrive hasn't brought it down
    }
    const via =
      own(f) && f.includes(`(#${n})`)
        ? 'title'
        : (full && text.toLowerCase().includes(full)) || (own(f) && bare.test(text))
          ? 'body'
          : null;
    if (!via) continue;
    notes.push({
      title: f.replace(/\.md$/, ''),
      via,
      modified: new Date(statSync(path).mtimeMs).toISOString().slice(0, 10),
      excerpt: excerpt(text),
    });
  }
  notes.sort((a, b) => b.modified.localeCompare(a.modified));
  return { dir, notes: notes.slice(0, 8) };
}

const vault = threads();

process.stdout.write(
  JSON.stringify(
    {
      repo: slug,
      root,
      issue,
      // A memo already drafted: the new one says what changed since.
      drafts: comments.filter((c) => c.memo).length,
      comments,
      related,
      vault: vault.dir,
      threads: vault.notes,
      warnings,
    },
    null,
    1,
  ) + '\n',
);
