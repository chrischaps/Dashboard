import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CarriedSkillInstalled, CarriedSkillStatus, RequestWorkStatus } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';

/** On Windows, unless told otherwise: Sweep is offered only there. */
function setup(gh: (args: string[]) => Promise<RunResult>, platform: NodeJS.Platform = 'win32') {
  const home = mkdtempSync(join(tmpdir(), 'signal-rw-'));
  const config = loadConfig(['node', 'signald'], { SIGNAL_HOME: home });
  // This checkout's skills/: the three Signal carries, and setup-claims, which it doesn't install.
  const skills = join(home, 'src');
  const source = join(skills, 'request-work');
  mkdirSync(join(source, 'scripts'), { recursive: true });
  mkdirSync(join(source, 'eval'), { recursive: true });
  writeFileSync(join(source, 'SKILL.md'), '---\nname: request-work\n---\n');
  writeFileSync(join(source, 'scripts', 'context.mjs'), '');
  writeFileSync(join(source, 'eval', 'run.mjs'), '');
  for (const name of ['sweep', 'decision-memo', 'setup-claims']) {
    mkdirSync(join(skills, name, 'scripts'), { recursive: true });
    writeFileSync(join(skills, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
    writeFileSync(join(skills, name, 'scripts', 'run.mjs'), `// ${name}\n`);
  }
  const skillsDir = join(home, 'claude', 'skills');
  const calls: string[][] = [];
  const app = createApp(config, {
    gh: (args) => {
      calls.push(args);
      return gh(args);
    },
    carried: { source: skills, skillsDir, platform },
  });
  const api = (path: string) => `http://127.0.0.1:${config.port}/api/${path}`;
  const headers = { 'x-signal-token': config.token };
  const post = (path: string, token: boolean, body?: unknown) =>
    app.request(api(path), {
      method: 'POST',
      headers: token ? { ...headers, 'content-type': 'application/json' } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    calls,
    home,
    skills,
    skillsDir,
    source,
    status: (token = true) =>
      app.request(api('request-work/status'), { headers: token ? headers : {} }),
    carried: async (token = true) =>
      app.request(api('skills/carried'), { headers: token ? headers : {} }),
    install: (token = true, body?: unknown) =>
      post('skills/carried/request-work/install', token, body),
    /** The name goes into the path as given: a test encodes its own. */
    installNamed: (name: string, body?: unknown) =>
      post(`skills/carried/${name}/install`, true, body),
  };
}

const said = (exitCode: number, stderr = ''): (() => Promise<RunResult>) => {
  return () => Promise.resolve({ stdout: '', stderr, exitCode });
};

describe('GET /api/request-work/status', () => {
  it('says gh is signed in, and that the skill can be installed', async () => {
    const t = setup(said(0));
    const res = await t.status();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual<RequestWorkStatus>({
      gh: 'ok',
      ghSaid: null,
      installable: true,
      installed: 'none',
      behind: [],
    });
    expect(t.calls).toEqual([['auth', 'status', '--hostname', 'github.com']]);
    // Signed in stands for a minute: the second open doesn't ask gh again.
    await t.status();
    expect(t.calls).toHaveLength(1);
  });

  it('tells signed out from no gh at all, and asks again next time', async () => {
    const out = setup(
      said(1, 'You are not logged into any GitHub hosts. To log in, run: gh auth login'),
    );
    expect(await (await out.status()).json()).toMatchObject({
      gh: 'signed-out',
      ghSaid: 'You are not logged into any GitHub hosts. To log in, run: gh auth login',
    });
    await out.status();
    expect(out.calls).toHaveLength(2);

    const none = setup(said(-1, 'spawn gh ENOENT'));
    expect(await (await none.status()).json()).toMatchObject({ gh: 'missing' });
  });

  it('needs the token: it runs gh as you', async () => {
    const t = setup(said(0));
    expect((await t.status(false)).status).toBe(403);
    expect(t.calls).toHaveLength(0);
  });
});

describe('POST /api/skills/carried/request-work/install', () => {
  it('copies the skill and its scripts, not its eval, once', async () => {
    const t = setup(said(0));
    const res = await t.install();
    expect(res.status).toBe(201);
    const to = join(t.skillsDir, 'request-work');
    expect(readFileSync(join(to, 'SKILL.md'), 'utf8')).toContain('name: request-work');
    expect(existsSync(join(to, 'scripts', 'context.mjs'))).toBe(true);
    expect(existsSync(join(to, 'eval'))).toBe(false);
    expect(await (await t.status()).json()).toMatchObject({
      installable: false,
      installed: 'current',
      behind: [],
    });

    // Never over the top of one that's there, nor "updating" one that's the same.
    expect((await t.install()).status).toBe(409);
    expect((await t.install(true, { update: true })).status).toBe(409);
  });

  // #101: every project but Signal runs the global copy, and an install never overwrote it, so
  // it stayed at whatever Signal carried that day while the repo's copy took fixes.
  it('says when the installed copy is behind, and updates it keeping the old one', async () => {
    const t = setup(said(0));
    await t.install();
    const to = join(t.skillsDir, 'request-work');
    writeFileSync(join(t.source, 'scripts', 'context.mjs'), '// fixed\n');
    writeFileSync(join(t.source, 'scripts', 'file.mjs'), '// new\n');
    writeFileSync(join(t.source, 'eval', 'run.mjs'), '// the eval never counts\n');
    writeFileSync(join(to, 'NOTES.md'), 'mine\n');
    expect(await (await t.status()).json()).toMatchObject({
      installable: false,
      installed: 'behind',
      behind: ['scripts/context.mjs', 'scripts/file.mjs'],
    });

    // A plain install still refuses; an update moves the old copy aside, then copies.
    expect((await t.install()).status).toBe(409);
    const res = await t.install(true, { update: true });
    expect(res.status).toBe(201);
    const { keptAt } = (await res.json()) as CarriedSkillInstalled;
    expect(keptAt).toMatch(/\/skill-backups\/request-work-/);
    expect(readFileSync(join(keptAt!, 'NOTES.md'), 'utf8')).toBe('mine\n');
    expect(readFileSync(join(to, 'scripts', 'context.mjs'), 'utf8')).toBe('// fixed\n');
    expect(existsSync(join(to, 'eval'))).toBe(false);
    expect(await (await t.status()).json()).toMatchObject({ installed: 'current' });
  });

  it('refuses without the token', async () => {
    const t = setup(said(0));
    expect((await t.install(false)).status).toBe(403);
    expect(existsSync(join(t.skillsDir, 'request-work'))).toBe(false);
  });
});

// #156: Sweep and the decision memo find nothing on a fresh machine; each offers the install.
describe('the other skills Signal carries', () => {
  it('lists each one, and what stands', async () => {
    const t = setup(said(0));
    const res = await t.carried();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual<CarriedSkillStatus[]>([
      { name: 'request-work', installable: true, installed: 'none', behind: [] },
      { name: 'sweep', installable: true, installed: 'none', behind: [] },
      { name: 'decision-memo', installable: true, installed: 'none', behind: [] },
    ]);
    // It names the folders under your home that hold skills: the token, as skills/doc asks.
    expect((await t.carried(false)).status).toBe(403);
  });

  it.each(['darwin', 'linux'] as const)('leaves Sweep out on %s: it is PowerShell', async (os) => {
    const listed = (await (await setup(said(0), os).carried()).json()) as CarriedSkillStatus[];
    expect(listed.map((s) => s.name)).toEqual(['request-work', 'decision-memo']);
  });

  it.each(['sweep', 'decision-memo'])(
    'installs %s once, then updates it keeping the old copy',
    async (name) => {
      const t = setup(said(0));
      const res = await t.installNamed(name);
      expect(res.status).toBe(201);
      const to = join(t.skillsDir, name);
      expect((await res.json()) as CarriedSkillInstalled).toEqual({
        path: to.replaceAll('\\', '/'),
        keptAt: null,
      });
      expect(readFileSync(join(to, 'scripts', 'run.mjs'), 'utf8')).toBe(`// ${name}\n`);
      const line = async () =>
        ((await (await t.carried()).json()) as CarriedSkillStatus[]).find((s) => s.name === name);
      expect(await line()).toMatchObject({ installable: false, installed: 'current' });

      expect((await t.installNamed(name)).status).toBe(409);
      expect((await t.installNamed(name, { update: true })).status).toBe(409);

      writeFileSync(join(t.skills, name, 'scripts', 'run.mjs'), '// fixed\n');
      writeFileSync(join(to, 'NOTES.md'), 'mine\n');
      expect(await line()).toMatchObject({ installed: 'behind', behind: ['scripts/run.mjs'] });
      expect((await t.installNamed(name)).status).toBe(409);
      const updated = await t.installNamed(name, { update: true });
      expect(updated.status).toBe(201);
      const { keptAt } = (await updated.json()) as CarriedSkillInstalled;
      expect(keptAt).toMatch(new RegExp(`/skill-backups/${name}-`));
      expect(readFileSync(join(keptAt!, 'NOTES.md'), 'utf8')).toBe('mine\n');
      expect(readFileSync(join(to, 'scripts', 'run.mjs'), 'utf8')).toBe('// fixed\n');
      expect(await line()).toMatchObject({ installed: 'current' });
    },
  );

  it('says so when this Signal has no copy to install', async () => {
    const t = setup(said(0));
    rmSync(join(t.skills, 'sweep'), { recursive: true });
    expect((await t.installNamed('sweep')).status).toBe(404);
    expect(existsSync(join(t.skillsDir, 'sweep'))).toBe(false);
  });

  // Only a name on the list, exactly. A folder that is there but not on it, a path up and out,
  // an absolute path, a name with a path in it: each is refused, and nothing is copied.
  it.each([
    'setup-claims',
    'Sweep',
    'sweep ',
    '__proto__',
    'constructor',
    encodeURIComponent('../setup-claims'),
    encodeURIComponent('../../src/sweep'),
    encodeURIComponent('sweep/../setup-claims'),
    encodeURIComponent('sweep/scripts'),
    encodeURIComponent('..\\setup-claims'),
    encodeURIComponent('/etc'),
    encodeURIComponent('C:\\Windows'),
    '..',
    '%2e%2e',
  ])('refuses %s and copies nothing', async (name) => {
    const t = setup(said(0));
    const res = await t.installNamed(name);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(existsSync(t.skillsDir) ? readdirSync(t.skillsDir) : []).toEqual([]);
    expect(existsSync(join(t.home, 'claude', 'skill-backups'))).toBe(false);
  });
});
