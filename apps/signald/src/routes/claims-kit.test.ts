import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claimsKitPath, TOKEN_HEADER, type ClaimsKitStatus } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { run } from '../run.js';
import { claimsKitStatus, dispatched } from './claims-kit.js';

/** This checkout's skills/, so the tests compare against the kit as it really is. */
const SKILLS = fileURLToPath(new URL('../../../../skills', import.meta.url));
const KIT = join(SKILLS, 'setup-claims', 'kit');
const KIT_ISSUE = readFileSync(join(KIT, 'scripts', 'issue.sh'), 'utf8');

/** What install.sh vendors, minus whatever `drop` names, with issue.sh passed through `edit`. */
function vendor(
  repo: string,
  { drop = [], edit = (s: string) => s }: { drop?: string[]; edit?: (s: string) => string } = {},
) {
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'issue.sh'), edit(KIT_ISSUE));
  if (!drop.includes('guard'))
    copyFileSync(join(KIT, 'scripts', 'issue-guard.sh'), join(repo, 'scripts', 'issue-guard.sh'));
  if (!drop.includes('workflow'))
    copyFileSync(
      join(KIT, 'workflows', 'release-claim.yml'),
      join(repo, '.github', 'workflows', 'release-claim.yml'),
    );
}

/** The kit as it stood before #175 and #176: no `reap`, no `merged`, no workflow. */
const beforeReap = (s: string) => s.replace(/^ {2}(reap|merged)\).*\n/gm, '');

function setup(repos: Record<string, (dir: string) => void>, skills = SKILLS) {
  const home = mkdtempSync(join(tmpdir(), 'signal-kit-'));
  const config = loadConfig(['node', 'signald'], { SIGNAL_HOME: home });
  const store = Store.open({ path: ':memory:' });
  for (const [id, make] of Object.entries(repos)) {
    const path = join(home, id.replace('/', '-'));
    mkdirSync(path, { recursive: true });
    make(path);
    store.publish({
      kind: 'project.upserted',
      project: { id, name: id, path, remote: null, aliases: [], hidden: false, links: [] },
    });
  }
  const app = createApp(config, {
    store,
    carried: { source: skills, skillsDir: join(home, 'claude', 'skills') },
  });
  const get = (projectId: string, token = true) =>
    app.request(`http://127.0.0.1:${config.port}${claimsKitPath(projectId)}`, {
      headers: token ? { [TOKEN_HEADER]: config.token } : {},
    });
  const kit = async (projectId: string) => {
    const res = await get(projectId);
    expect(res.status).toBe(200);
    return (await res.json()) as ClaimsKitStatus;
  };
  return { get, kit, home };
}

describe('dispatched', () => {
  it('reads the kit’s commands from its top-level case', () => {
    expect(dispatched(KIT_ISSUE)).toEqual(
      expect.arrayContaining(['list', 'claim', 'renew', 'release', 'land', 'mine', 'reap']),
    );
    expect(dispatched('case ${1:-} in\n  a|b) x ;;\n  *) usage ;;\nesac\n')).toEqual(['a', 'b']);
  });
});

describe('GET /api/claims-kit (#216)', () => {
  it('reports a repo at an old kit as behind, naming each missing piece and the command', async () => {
    const t = setup({
      'chris/flint': (dir) => vendor(dir, { drop: ['workflow'], edit: beforeReap }),
    });
    const status = await t.kit('chris/flint');
    expect(status.kit).toBe('behind');
    expect(status.gaps).toEqual([
      { file: 'scripts/issue.sh', commands: ['reap', 'merged'] },
      { file: '.github/workflows/release-claim.yml', commands: [] },
    ]);
    expect(status.command).toMatch(/^bash ".*skills\/setup-claims\/install\.sh" ".*chris-flint"$/);
    expect(status.command).not.toContain('\\');
  });

  it('reports a repo at the current kit as current, with nothing to say', async () => {
    const t = setup({ 'chris/easel': (dir) => vendor(dir) });
    expect(await t.kit('chris/easel')).toEqual<ClaimsKitStatus>({
      projectId: 'chris/easel',
      kit: 'current',
      from: 'working tree',
      gaps: [],
      command: null,
    });
  });

  it('says missing-workflow when the workflow is the only piece missing (#176’s shape)', async () => {
    const t = setup({ 'chris/modular': (dir) => vendor(dir, { drop: ['workflow'] }) });
    const status = await t.kit('chris/modular');
    expect(status.kit).toBe('missing-workflow');
    expect(status.gaps).toEqual([{ file: '.github/workflows/release-claim.yml', commands: [] }]);
  });

  it('names a missing guard', async () => {
    const t = setup({ 'chris/capitol': (dir) => vendor(dir, { drop: ['guard'] }) });
    const status = await t.kit('chris/capitol');
    expect(status.kit).toBe('behind');
    expect(status.gaps).toEqual([{ file: 'scripts/issue-guard.sh', commands: [] }]);
  });

  it('keeps a repo’s own edits current: its bytes differ, its commands are all there', async () => {
    const t = setup({
      'chris/own': (dir) =>
        vendor(dir, {
          edit: (s) =>
            `# our tweaks\n${s}`
              .replace(/^ {2}reap\)/m, '  reap|sweep)')
              .replace(/^esac/m, '  hello) echo hi ;;\nesac'),
        }),
    });
    expect((await t.kit('chris/own')).kit).toBe('current');
  });

  it('says none for a repo with no scripts/issue.sh, as Soba’s tools/claim.py', async () => {
    const t = setup({
      'chris/soba': (dir) => {
        mkdirSync(join(dir, 'tools'));
        writeFileSync(join(dir, 'tools', 'claim.py'), '');
      },
    });
    expect((await t.kit('chris/soba')).kit).toBe('none');
  });

  it('says unknown when this Signal has no kit to compare with', async () => {
    const t = setup({ 'chris/easel': (dir) => vendor(dir) }, join(tmpdir(), 'no-skills-here'));
    expect((await t.kit('chris/easel')).kit).toBe('unknown');
  });

  it('finds this checkout’s own vendored copy at the current kit', async () => {
    // Its working tree, as a branch that changes the kit also re-vendors it: origin/main may lag.
    const repo = fileURLToPath(new URL('../../../..', import.meta.url));
    const noOrigin = () => Promise.resolve({ stdout: '', stderr: '', exitCode: 1 });
    expect(
      await claimsKitStatus('chrischaps/Dashboard', repo, KIT, 'install.sh', noOrigin),
    ).toEqual({
      projectId: 'chrischaps/Dashboard',
      kit: 'current',
      from: 'working tree',
      gaps: [],
      command: null,
    });
  });

  it('reads origin’s default branch over a main checkout left behind it (Flint’s shape)', async () => {
    // origin/main carries the old kit, pushed from a clone; the main checkout never pulled it.
    const home = mkdtempSync(join(tmpdir(), 'signal-kit-git-'));
    const git = async (cwd: string, ...args: string[]) => {
      const r = await run('git', args, {
        cwd,
        env: {
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t',
        },
      });
      expect(r.exitCode, r.stderr).toBe(0);
    };
    const origin = join(home, 'origin.git');
    const main = join(home, 'flint');
    const pusher = join(home, 'pusher');
    await git(home, 'init', '-q', '--bare', '-b', 'main', origin);
    await git(home, 'clone', '-q', origin, main);
    writeFileSync(join(main, 'README.md'), 'flint');
    await git(main, 'add', 'README.md');
    await git(main, 'commit', '-q', '-m', 'start');
    await git(main, 'push', '-q', 'origin', 'HEAD:main');
    await git(home, 'clone', '-q', origin, pusher);
    vendor(pusher, { drop: ['workflow'], edit: beforeReap });
    await git(pusher, 'add', 'scripts', '.github');
    await git(pusher, 'commit', '-q', '-m', 'Claim issues before working on them');
    await git(pusher, 'push', '-q', 'origin', 'HEAD:main');
    await git(main, 'fetch', '-q', 'origin');
    await git(main, 'remote', 'set-head', 'origin', 'main');

    const status = await claimsKitStatus('chris/flint', main, KIT, 'install.sh');
    expect(status.kit).toBe('behind');
    expect(status.from).toBe('origin/main');
    expect(status.gaps).toEqual([
      { file: 'scripts/issue.sh', commands: ['reap', 'merged'] },
      { file: '.github/workflows/release-claim.yml', commands: [] },
    ]);

    // The install merged: origin/main now has the whole kit, and the Board says nothing.
    vendor(pusher);
    await git(pusher, 'add', 'scripts', '.github');
    await git(pusher, 'commit', '-q', '-m', 'Update the claims kit');
    await git(pusher, 'push', '-q', 'origin', 'HEAD:main');
    await git(main, 'fetch', '-q', 'origin');
    expect(await claimsKitStatus('chris/flint', main, KIT, 'install.sh')).toMatchObject({
      kit: 'current',
      from: 'origin/main',
      gaps: [],
    });
  });

  it('wants the token, a projectId and a project it knows', async () => {
    const t = setup({ 'chris/easel': (dir) => vendor(dir) });
    expect((await t.get('chris/easel', false)).status).toBe(403);
    expect((await t.get('nobody/here')).status).toBe(404);
  });
});
