import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { run } from '../run.js';

const SCRIPTS = fileURLToPath(new URL('../../../../skills/sweep/scripts/', import.meta.url));

// The executor itself, end to end: work is never removed, even by a plan forged to call it safe.
// One script proved all of it and ran close to its limit, so it is six, one to a subject, each with
// a throwaway repo of its own (#357). skills/sweep/scripts/test-kit.ps1 holds what they share.
const PARTS = [
  ['execute.test.ps1', 'never removes work, whatever the plan says'],
  ['locks.test.ps1', "clears a dead session's lock, and no other"],
  ['kept-targets.test.ps1', "takes a kept worktree's old target/, and nothing beside it"],
  ['fresh-targets.test.ps1', 'takes recent build output on a yes, and never under a build'],
  ['closed-work.test.ps1', 'takes what a closed issue left, and sees what changes mid-sweep'],
  ['held-files.test.ps1', "keeps a file git ignores, or one cargo didn't make"],
] as const;

describe('the parts of the executor’s test', () => {
  // A part left out of the list would never run, here or in CI, and nothing would say so.
  it('are all listed here', () => {
    const onKit = readdirSync(SCRIPTS).filter(
      (f) =>
        f.endsWith('.test.ps1') &&
        readFileSync(join(SCRIPTS, f), 'utf8').includes("'test-kit.ps1'"),
    );
    expect(onKit.sort()).toEqual(PARTS.map(([file]) => file).sort());
  });
});

// Side by side: a file's tests run one after another unless they are concurrent. Windows only, as
// Sweep is.
describe.skipIf(process.platform !== 'win32').concurrent('execute.ps1', () => {
  it.for(PARTS)('%s: %s', { timeout: 300_000 }, async ([file], { expect }) => {
    const out = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(SCRIPTS, file),
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  });
});
