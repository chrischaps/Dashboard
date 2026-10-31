#!/usr/bin/env node
// The request-work eval (#105): five saved requests, run the way Signal runs a skill, each
// answer held to the schema, checkProposal and what a good proposal does with that request.
//
//   node skills/request-work/eval/run.mjs [--only id,id] [--model sonnet] [--out dir] [--cwd repo]
//                                         [--cases file]
//
// Each case is `claude -p "/eval-request-work request=… images=[…]" --output-format json
// --json-schema <schema>` in the target repo (default: the repo this folder is in), with this
// copy of the skill (not ~/.claude/skills') loaded through --add-dir, and its images copied in
// as uploads, named by sha256 as signald names them. No --allowedTools: the skill's own
// allowed-tools must be enough, and any denial fails the case (#90). Cases run in parallel.
//
// Writes `<out>/<case>.json` (the proposal, timings, cost, every check) and prints a table.
// Exits 1 if any case fails. Costs real tokens: about a dollar a case on Sonnet.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { checkProposal } from '../scripts/proposal.ts';
import { checkSchema } from '../scripts/schema.ts';

const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const skillDir = resolve(here, '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const model = opt('model', 'sonnet');
const only = opt('only', '').split(',').filter(Boolean);
const cwd = resolve(opt('cwd', resolve(skillDir, '..', '..')));
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const out = resolve(opt('out', join(tmpdir(), `request-work-eval-${stamp}`)));
mkdirSync(out, { recursive: true });

// --cases <file> runs other requests the same way; fixtures resolve next to that file.
const casesFile = resolve(opt('cases', join(here, 'cases.json')));
const casesDir = dirname(casesFile);
const { cases } = JSON.parse(readFileSync(casesFile, 'utf8'));
const schema = JSON.parse(readFileSync(join(skillDir, 'result.schema.json'), 'utf8'));
// As signald's forClaude gives it: claude refuses the draft 2020-12 `$schema` (#26).
const forClaude = { ...schema };
delete forClaude.$schema;
delete forClaude.$id;

// This copy of the skill, where claude finds skills: <dir>/.claude/skills/<name>. Under its own
// name (#194): an installed ~/.claude/skills/request-work wins over an --add-dir copy of the
// same name, so `/request-work` would test the installed skill, not this one. The folder still
// ends in `request-work`, so allowed-tools' `*request-work/scripts/…` patterns match it.
const skillName = 'eval-request-work';
const work = mkdtempSync(join(tmpdir(), 'request-work-skill-'));
const copy = join(work, '.claude', 'skills', skillName);
cpSync(skillDir, copy, {
  recursive: true,
  filter: (src) => !resolve(src).startsWith(join(skillDir, 'eval')),
});
const skillMd = join(copy, 'SKILL.md');
writeFileSync(
  skillMd,
  readFileSync(skillMd, 'utf8').replace(/^name: request-work$/m, `name: ${skillName}`),
);
const uploads = join(work, 'uploads');
mkdirSync(uploads);

/** An image as signald stores it: `<sha256>.<ext>`, absolute path. */
function upload(rel) {
  const bytes = readFileSync(join(here, rel));
  const path = join(uploads, createHash('sha256').update(bytes).digest('hex') + extname(rel));
  writeFileSync(path, bytes);
  return path.replace(/\\/g, '/');
}

/** Long text as signald stores it (#104): `<sha256>.txt`, passed as `name=@<path>`. */
function textUpload(text) {
  const path = join(uploads, createHash('sha256').update(text, 'utf8').digest('hex') + '.txt');
  writeFileSync(path, text);
  return `@${path.replace(/\\/g, '/')}`;
}

/** A `text` input as inputText passes it: short and one line inline, otherwise as a file. */
const textInput = (s) =>
  s.length <= 300 && !/[\r\n]/.test(s)
    ? /^[^\s"'\\]+$/.test(s)
      ? s
      : JSON.stringify(s)
    : textUpload(s);

/**
 * The prompt line as signald's inputText makes it, inputs in SKILL.md's order. An "ask again"
 * case (#108) adds `note` and `previous`, a proposal file next to cases.json.
 */
function prompt(c) {
  const parts = [`request=${textInput(c.request)}`];
  if (c.images?.length) parts.push(`images=${JSON.stringify(c.images.map(upload))}`);
  if (c.note) parts.push(`note=${textInput(c.note)}`);
  if (c.previous)
    parts.push(`previous=${textUpload(readFileSync(join(casesDir, c.previous), 'utf8'))}`);
  return `/${skillName} ${parts.join(' ')}`;
}

function run(c) {
  const argv = [
    '-p',
    prompt(c),
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(forClaude),
    '--model',
    model,
    '--add-dir',
    work,
    '--add-dir',
    uploads,
  ];
  const started = Date.now();
  return new Promise((done) => {
    const child = execFile(
      'claude',
      argv,
      { cwd, maxBuffer: 64 << 20, timeout: 15 * 60_000 },
      (err, stdout, stderr) => done({ stdout, stderr, err, ms: Date.now() - started }),
    );
    child.stdin.end();
  });
}

/** What the case's `expect` asks of the proposal. One line per check, true when it held. */
function expectations(p, e) {
  const t = p.tickets;
  const deps = t.reduce((n, x) => n + x.dependsOn.length, 0);
  const checks = [];
  const check = (what, ok) => checks.push({ what, ok: Boolean(ok) });
  if (e.tickets !== undefined)
    check(`exactly ${e.tickets} ticket(s), got ${t.length}`, t.length === e.tickets);
  if (e.minTickets !== undefined)
    check(`at least ${e.minTickets} tickets, got ${t.length}`, t.length >= e.minTickets);
  if (e.maxTickets !== undefined)
    check(`at most ${e.maxTickets} tickets, got ${t.length}`, t.length <= e.maxTickets);
  if (e.kind) check(`kind ${e.kind}, got ${p.kind}`, p.kind === e.kind);
  // An epic, new or an existing #n: joining a milestone label isn't one.
  if (e.epic)
    check(
      `an epic, got ${JSON.stringify(p.bodyOfWork).slice(0, 60)}`,
      typeof p.bodyOfWork === 'object' &&
        ('new' in p.bodyOfWork || p.bodyOfWork.existing.startsWith('#')),
    );
  if (e.bodyOfWork === 'not-new')
    check(
      'no new epic for one ticket',
      !(typeof p.bodyOfWork === 'object' && 'new' in p.bodyOfWork),
    );
  if (e.minDependencies !== undefined)
    check(`at least ${e.minDependencies} dependency, got ${deps}`, deps >= e.minDependencies);
  // One `#n`, or a list when either will do (a PR and the issue it closed, #194).
  if (e.duplicateOf) {
    const any = [e.duplicateOf].flat();
    check(
      `a ticket marked duplicateOf ${any.join(' or ')}, got ${t.map((x) => x.duplicateOf).join(', ')}`,
      t.some((x) => any.includes(x.duplicateOf)),
    );
  }
  if (e.imagesUsed)
    check(
      'the request carries its image and a ticket uses it',
      p.request.images.length > 0 && t.some((x) => x.images.length > 0),
    );
  return checks;
}

async function evaluate(c) {
  const r = await run(c);
  const result = { id: c.id, what: c.what, request: c.request, seconds: Math.round(r.ms / 1000) };
  let envelope;
  try {
    envelope = JSON.parse(r.stdout);
  } catch {
    return {
      ...result,
      ok: false,
      error: `no JSON from claude: ${(r.stderr || r.stdout).slice(0, 400)}`,
    };
  }
  result.cost = envelope.total_cost_usd;
  result.turns = envelope.num_turns;
  result.denials = envelope.permission_denials ?? [];
  const p =
    envelope.structured_output ??
    (() => {
      try {
        return JSON.parse(envelope.result);
      } catch {
        return null;
      }
    })();
  result.proposal = p;
  if (!p)
    return { ...result, ok: false, error: `no proposal: ${String(envelope.result).slice(0, 400)}` };
  result.schema = checkSchema(p, schema);
  result.graph = result.schema.length ? [] : checkProposal(p);
  result.checks = result.schema.length ? [] : expectations(p, c.expect);
  result.ok =
    result.denials.length === 0 &&
    result.schema.length === 0 &&
    result.graph.length === 0 &&
    result.checks.every((x) => x.ok);
  return result;
}

const chosen = cases.filter((c) => !only.length || only.includes(c.id));
console.log(`request-work eval: ${chosen.length} case(s), ${model}, in ${cwd}\n  results → ${out}`);
const results = await Promise.all(
  chosen.map(async (c) => {
    const r = await evaluate(c);
    writeFileSync(join(out, `${c.id}.json`), JSON.stringify(r, null, 1) + '\n');
    console.log(`  ${r.ok ? 'pass' : 'FAIL'}  ${c.id} (${r.seconds}s)`);
    return r;
  }),
);

console.log('');
for (const r of results) {
  const p = r.proposal;
  console.log(
    `${r.ok ? 'PASS' : 'FAIL'}  ${r.id}  ${r.seconds}s  $${(r.cost ?? 0).toFixed(2)}  ${r.turns ?? '?'} turns`,
  );
  if (r.error) console.log(`      ${r.error}`);
  if (p) {
    console.log(
      `      ${p.kind}, ${p.tickets.length} ticket(s), body of work ${JSON.stringify(p.bodyOfWork).slice(0, 80)}`,
    );
    for (const t of p.tickets)
      console.log(
        `      ${t.key}  ${t.title}  [${t.impact.level}/${t.complexity.level}]` +
          (t.dependsOn.length ? `  after ${t.dependsOn.join(',')}` : '') +
          (t.duplicateOf ? `  dup ${t.duplicateOf}` : ''),
      );
  }
  for (const d of r.denials ?? [])
    console.log(`      denied: ${d.tool_name} ${JSON.stringify(d.tool_input).slice(0, 120)}`);
  for (const s of [...(r.schema ?? []), ...(r.graph ?? [])]) console.log(`      ✗ ${s}`);
  for (const x of r.checks ?? []) console.log(`      ${x.ok ? '✓' : '✗'} ${x.what}`);
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
