import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { run } from './run.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const eslint = new ESLint({ cwd: root });

/** The rule ids ESLint reports for `code`, linted as if it lived in signald. */
async function violations(code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: 'apps/signald/src/sample.ts' });
  return (result?.messages ?? []).map((m) => m.ruleId ?? m.message);
}

describe('the no-shell lint rule', () => {
  it.each([
    ["import { exec } from 'node:child_process';", 'no-restricted-imports'],
    ["import cp from 'child_process';", 'no-restricted-imports'],
    ["declare const exec: (s: string) => void; exec('git status');", 'no-restricted-syntax'],
    [
      "declare const execa: any; execa('git', ['status'], { shell: true });",
      'no-restricted-syntax',
    ],
    ["declare const execa: any; execa('git', [], { shell: 'cmd.exe' });", 'no-restricted-syntax'],
    ["declare const execaCommand: any; execaCommand('git status');", 'no-restricted-syntax'],
    ['declare const $: any; $`git status`;', 'no-restricted-syntax'],
  ])('forbids %s', async (code, rule) => {
    expect(await violations(code)).toContain(rule);
  });

  it('allows execa with an argument array', async () => {
    const ok = "import { execa } from 'execa'; void execa('git', ['status'], { shell: false });";
    expect(await violations(ok)).toEqual([]);
  });
});

describe('run()', () => {
  it('passes shell syntax through as one literal argument', async () => {
    const hostile = 'a && echo pwned | more';
    const res = await run(process.execPath, ['-e', 'console.log(process.argv[1])', hostile]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe(hostile);
  });
});
