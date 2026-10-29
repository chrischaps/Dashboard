import { execaSync } from 'execa';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSkill, type SkillDir } from '../skills/read.js';

// The request-work skill (#105) as Signal and a plain session meet it: its frontmatter, the
// copies of the shape and the checker it carries, and its own check script.
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const skill = join(repo, 'skills', 'request-work');
const read = (...p: string[]) => readFileSync(join(repo, ...p), 'utf8');

describe('the request-work skill', () => {
  it('is a Signal skill with a text, an images and a kind input and a JSON answer', () => {
    const at: SkillDir = {
      dir: join(repo, 'skills'),
      source: 'global',
      projectId: null,
      plugin: null,
    };
    const path = join(skill, 'SKILL.md');
    const s = parseSkill(path, read('skills', 'request-work', 'SKILL.md'), at, 'request-work');
    expect(s.problem).toBeUndefined();
    expect(s.name).toBe('request-work');
    expect(s.dashboard?.scope).toBe('project');
    expect(s.dashboard?.result).toBe('json');
    expect(s.dashboard?.schema?.replace(/\\/g, '/')).toMatch(
      /\/request-work\/result\.schema\.json$/,
    );
    expect(s.dashboard?.inputs.map((i) => [i.name, i.type, i.required, !!i.hidden])).toEqual([
      ['request', 'text', true, false],
      ['images', 'images', false, false],
      // #107's pane: what the requester says it is; left out, the agent decides.
      ['kind', 'choice', false, false],
      // "Ask again" in the proposal panel (#108) fills these; the form never shows them.
      ['note', 'text', false, true],
      ['previous', 'text', false, true],
    ]);
    expect(s.dashboard?.inputs.find((i) => i.name === 'kind')?.options).toEqual(['feature', 'bug']);
  });

  // #90: whatever a `claude -p` run needs must be granted here, and nothing that files.
  it('grants its reads and its own scripts, and not filing', () => {
    const front = read('skills', 'request-work', 'SKILL.md').split(/^---$/m)[1]!;
    expect(front).toMatch(/- Bash\(node \*request-work\/scripts\/context\.mjs\*\)/);
    expect(front).toMatch(/- Bash\(node \*request-work\/scripts\/check\.mjs\*\)/);
    expect(front).toMatch(/- Write\(~\/\.signal\/requests\/\*\*\)/);
    const rules = front.split('\n').filter((l) => /^\s+- /.test(l));
    expect(rules.join('\n')).not.toMatch(/file\.mjs|gh issue create|Bash\(\*\)|Bash\(node:\*\)/);
  });

  // The skill folder runs on its own, outside the workspace, so it carries copies.
  it('carries exact copies of the ticket shape and the schema checker', () => {
    expect(read('skills/request-work/scripts/proposal.ts')).toBe(
      read('packages/shared/src/request-work.ts'),
    );
    expect(read('skills/request-work/scripts/schema.ts')).toBe(
      read('apps/signald/src/actions/schema.ts'),
    );
  });

  // gh can't find this repo, so only what needs no network is checked: the schema, the graph
  // and the paths the prose names.
  it('check.mjs passes the worked example and names a bad path and a cycle', () => {
    const check = (p: unknown) => {
      const dir = mkdtempSync(join(tmpdir(), 'rw-check-'));
      const file = join(dir, 'p.json');
      writeFileSync(file, JSON.stringify(p));
      // It exits 1 when there are problems; the answer is on stdout either way.
      const r = execaSync('node', [join(skill, 'scripts', 'check.mjs'), file], {
        cwd: repo,
        reject: false,
      });
      return JSON.parse(r.stdout);
    };
    const example = JSON.parse(read('skills/request-work/examples/pin-projects.json'));
    example.request.project = 'nobody-here/no-such-repo-105';
    expect(check(example)).toMatchObject({ ok: true, problems: [] });

    example.tickets[0].dependsOn = ['c'];
    const r = check(example);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['tickets: dependency cycle a → c → a']);

    example.tickets[0].dependsOn = [];
    example.tickets[1].scope.push('Reads `nowhere/at/all/pins.ts` and `apps/signald/src/pins.ts`');
    const paths = check(example);
    expect(paths.problems).toEqual([
      "tickets[1].scope[2]: names `nowhere/at/all/pins.ts`, and its folder isn't in the repo",
    ]);
    expect(paths.notes.join('\n')).toContain("`apps/signald/src/pins.ts` doesn't exist yet");
  }, 30_000);
});
