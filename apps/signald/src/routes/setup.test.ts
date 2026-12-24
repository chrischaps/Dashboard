import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SETUP_PATH,
  SETUP_TOOLS_PATH,
  TOKEN_HEADER,
  type SetupError,
  type SetupStatus,
  type SetupTool,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';

/** A person with repos in ~/code and ~/src, notes in ~/Notes, and Signal's home beside them. */
function setup(local?: string, run?: (file: string, args: string[]) => Promise<RunResult>) {
  const user = mkdtempSync(join(tmpdir(), 'signal-setup-'));
  for (const dir of ['code/app', 'code/site', 'src/lib'])
    mkdirSync(join(user, dir, '.git'), { recursive: true });
  for (const dir of ['Notes', 'Documents/Presentations', 'Slides', '.signal'])
    mkdirSync(join(user, dir), { recursive: true });
  const home = join(user, '.signal');
  const file = join(home, 'config.local.json');
  if (local !== undefined) writeFileSync(file, local);
  const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
  let reloads = 0;
  const app = createApp(config, {
    registry: { reload: () => reloads++ },
    setup: { userHome: user, ...(run ? { run } : {}) },
  });
  const at = (path: string) => `http://127.0.0.1:${config.port}${path}`;
  const headers = { [TOKEN_HEADER]: config.token, 'content-type': 'application/json' };
  return {
    user,
    reloads: () => reloads,
    local: () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>,
    raw: () => readFileSync(file, 'utf8'),
    get: (path = SETUP_PATH, token = true) =>
      app.request(at(path), { headers: token ? headers : {} }),
    post: (body: unknown) =>
      app.request(at(SETUP_PATH), { method: 'POST', headers, body: JSON.stringify(body) }),
  };
}

describe('GET /api/setup', () => {
  it('says what is scanned, what else holds repos, and which folders are kept', async () => {
    const t = setup('{ "roots": ["~/code", "~/gone"], "vault": "~/Notes" }');
    const status = (await (await t.get()).json()) as SetupStatus;
    expect(status).toMatchObject({
      roots: [
        { path: '~/code', exists: true, repos: 2 },
        { path: '~/gone', exists: false, repos: 0 },
      ],
      suggested: [{ path: '~/src', exists: true, repos: 1 }],
      vault: { path: '~/Notes', exists: true },
      presentations: null,
      problems: [],
    });
    expect((await t.get(SETUP_PATH, false)).status).toBe(403);
  });

  it('finds git, gh and claude, and whether gh is signed in', async () => {
    const t = setup('{}', (file, args) => {
      const out = (stdout: string, exitCode = 0) => ({ stdout, stderr: '', exitCode });
      if (file === 'claude') return Promise.resolve({ ...out('', -1), missing: true });
      if (args[0] === 'auth') return Promise.resolve(out('', 1));
      return Promise.resolve(out(`${file} version 2.55.0\n`));
    });
    expect((await (await t.get(SETUP_TOOLS_PATH)).json()) as SetupTool[]).toEqual([
      { name: 'git', state: 'ok', said: '2.55.0' },
      { name: 'gh', state: 'signed-out', said: '2.55.0' },
      { name: 'claude', state: 'missing', said: null },
    ]);
  });
});

describe('POST /api/setup', () => {
  it('writes the folders beside what the file already says, and rescans', async () => {
    const t = setup('{ "roots": ["~/code"], "agentBudget": 3 }');
    const res = await t.post({
      roots: ['~/code', ' ~/src ', join(t.user, 'code')],
      vault: '~/Notes',
      presentations: '~/Documents/Presentations',
    });
    expect(res.status).toBe(200);
    expect(t.local()).toMatchObject({
      agentBudget: 3,
      vault: '~/Notes',
      presentations: '~/Documents/Presentations',
    });
    expect(t.local().roots).toHaveLength(2);
    expect(t.reloads()).toBe(1);
    expect((await t.post({ vault: null })).status).toBe(200);
    expect(t.local()).toMatchObject({ vault: null, presentations: '~/Documents/Presentations' });
  });

  it('refuses a folder that would not work, naming the field, and writes nothing', async () => {
    const t = setup('{ "roots": ["~/code"] }');
    const before = t.raw();
    const refused = async (body: unknown) => {
      const res = await t.post(body);
      expect(res.status).toBe(400);
      return (await res.json()) as SetupError;
    };
    expect(await refused({ roots: [] })).toMatchObject({ field: 'roots' });
    expect(await refused({ roots: ['~/nope'] })).toEqual({
      field: 'roots',
      error: 'There is no folder at ~/nope',
    });
    expect(await refused({ roots: ['code'] })).toMatchObject({ field: 'roots' });
    expect(await refused({ vault: '~/nope' })).toMatchObject({ field: 'vault' });
    expect((await refused({ presentations: '~/Slides' })).error).toContain('Presentations');
    expect(t.raw()).toBe(before);
    expect(t.reloads()).toBe(0);
  });

  it('leaves a file it cannot read alone', async () => {
    const t = setup('{ "roots": ');
    expect((await t.post({ roots: ['~/code'] })).status).toBe(409);
    expect(t.raw()).toBe('{ "roots": ');
  });
});
