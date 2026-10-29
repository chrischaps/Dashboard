#!/usr/bin/env node
// Posts a decision memo (#68) as a comment on its issue:
//
//   node <skill>/scripts/post.mjs <issue> <memo.md> [--dry-run]
//
// Run in the project's checkout. It puts the marker on the first line (Signal finds the memo
// by it, so the agent never types it), checks the memo has the sections the skill asks for,
// and posts with `gh issue comment`. Prints the comment's URL. `--dry-run` prints the body
// instead of posting.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const MARKER = '<!-- signal:decision-memo -->';
const SECTIONS = ['The question', 'Options', 'What we already know', 'Recommendation'];

const [issueArg, file, ...rest] = process.argv.slice(2);
const n = Number(issueArg);
if (!Number.isInteger(n) || n <= 0 || !file) {
  process.stderr.write('usage: node post.mjs <issue number> <memo.md> [--dry-run]\n');
  process.exit(2);
}

const memo = readFileSync(file, 'utf8')
  .replace(new RegExp('^' + String.fromCharCode(0xfeff)), '')
  .trim();
const problems = [];
if (memo.includes(MARKER)) problems.push('the memo carries the marker itself; leave it out');
for (const s of SECTIONS)
  if (!new RegExp(`^#{2,3} ${s}\\b`, 'm').test(memo)) problems.push(`no "## ${s}" section`);
if (memo.length > 12_000) problems.push(`${memo.length} characters; a memo is under 12000`);
if (problems.length > 0) {
  process.stderr.write(`not posted:\n- ${problems.join('\n- ')}\n`);
  process.exit(1);
}

const body = `${MARKER}\n${memo}\n`;
if (rest.includes('--dry-run')) {
  process.stdout.write(body);
  process.exit(0);
}
const out = execFileSync('gh', ['issue', 'comment', String(n), '--body-file', '-'], {
  input: body,
  encoding: 'utf8',
  stdio: ['pipe', 'pipe', 'inherit'],
});
process.stdout.write(out.trim() + '\n');
