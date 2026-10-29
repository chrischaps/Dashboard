import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RequestWorkStatus } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';

function setup(gh: (args: string[]) => Promise<RunResult>) {
  const home = mkdtempSync(join(tmpdir(), 'signal-rw-'));
  const config = loadConfig(['node', 'signald'], { SIGNAL_HOME: home });
  const source = join(home, 'src', 'request-work');
  mkdirSync(join(source, 'scripts'), { recursive: true });
  mkdirSync(join(source, 'eval'), { recursive: true });
  writeFileSync(join(source, 'SKILL.md'), '---\nname: request-work\n---\n');
  writeFileSync(join(source, 'scripts', 'context.mjs'), '');
  writeFileSync(join(source, 'eval', 'run.mjs'), '');
  const skillsDir = join(home, 'claude', 'skills');
  const calls: string[][] = [];
  const app = createApp(config, {
    gh: (args) => {
      calls.push(args);
      return gh(args);
    },
    requestWork: { source, skillsDir },
  });
  const url = (path: string) => `http://127.0.0.1:${config.port}/api/request-work/${path}`;
  const headers = { 'x-signal-token': config.token };
  return {
    calls,
    skillsDir,
    status: (token = true) => app.request(url('status'), { headers: token ? headers : {} }),
    install: (token = true) =>
      app.request(url('install'), { method: 'POST', headers: token ? headers : {} }),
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

describe('POST /api/request-work/install', () => {
  it('copies the skill and its scripts, not its eval, once', async () => {
    const t = setup(said(0));
    const res = await t.install();
    expect(res.status).toBe(201);
    const to = join(t.skillsDir, 'request-work');
    expect(readFileSync(join(to, 'SKILL.md'), 'utf8')).toContain('name: request-work');
    expect(existsSync(join(to, 'scripts', 'context.mjs'))).toBe(true);
    expect(existsSync(join(to, 'eval'))).toBe(false);
    expect(await (await t.status()).json()).toMatchObject({ installable: false });

    // Never over the top of one that's there.
    expect((await t.install()).status).toBe(409);
  });

  it('refuses without the token', async () => {
    const t = setup(said(0));
    expect((await t.install(false)).status).toBe(403);
    expect(existsSync(join(t.skillsDir, 'request-work'))).toBe(false);
  });
});
