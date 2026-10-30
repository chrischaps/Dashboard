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
import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StatusLineResult, StatusLineStatus } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import {
  HOOK_SOURCE,
  hookWord,
  noGitBash,
  plan,
  quote,
  unwrapped,
  wrapped,
  type StatusLineDeps,
} from './wire.js';

// #158: the shapes spike #157 tried (docs/spikes/statusline-try.mjs), now against the build.
const SCRIPT = 'bash ~/.claude/statusline-command.sh';
/** An inline status line with everything a naive prefix breaks: `;`, pipes, `$(…)`, both quotes. */
const INLINE = `input=$(cat); echo "[$(printf '%s' "$input" | sed -E 's/.*"display_name":"([^"]*)".*/\\1/')] 📁 it's"`;
const INPUT = JSON.stringify({
  model: { display_name: 'Opus' },
  workspace: { current_dir: '/home/u/dev/Dashboard' },
  rate_limits: {
    five_hour: { used_percentage: 42, resets_at: 1793340000 },
    seven_day: { used_percentage: 17, resets_at: 1793800000 },
  },
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'signal-statusline-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function setup(settings?: unknown, over: Partial<StatusLineDeps> = {}) {
  const home = join(root, 'signal');
  const claude = join(root, 'claude');
  mkdirSync(claude, { recursive: true });
  const settingsPath = join(claude, 'settings.json');
  if (settings !== undefined)
    writeFileSync(
      settingsPath,
      typeof settings === 'string' ? settings : JSON.stringify(settings, null, 2) + '\n',
    );
  const config = loadConfig(['node', 'signald'], { SIGNAL_HOME: home });
  const projects: { name: string; path: string }[] = [];
  const app = createApp(config, {
    statusline: {
      settingsPath,
      userHome: join(root, 'user'),
      noBash: () => null,
      managed: [],
      projects: () => projects,
      ...over,
    },
  });
  const url = (path: string) => `http://127.0.0.1:${config.port}/api/${path}`;
  const headers = { 'x-signal-token': config.token };
  const post = async (path: string) => {
    const res = await app.request(url(path), { method: 'POST', headers });
    return {
      code: res.status,
      body: (await res.json()) as StatusLineResult & { error?: string; status: StatusLineStatus },
    };
  };
  const hook = hookWord(home, join(root, 'user'));
  return {
    home,
    settingsPath,
    projects,
    hook,
    text: () => (existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null),
    settings: () => JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>,
    status: async (token = true) =>
      app.request(url('statusline'), { headers: token ? headers : {} }),
    wire: () => post('statusline/wire'),
    unwire: () => post('statusline/unwire'),
    backups: () => (existsSync(join(home, 'backups')) ? readdirSync(join(home, 'backups')) : []),
  };
}

describe('the command', () => {
  it('wraps an inline status line whole, and reads it back out exactly', () => {
    const hook = "'/c/Users/x/.signal/usage-hook.sh'";
    const command = wrapped(hook, INLINE);
    expect(command.startsWith(`bash ${hook} bash -c '`)).toBe(true);
    expect(unwrapped(hook, command)).toBe(INLINE);
    expect(unwrapped(hook, wrapped(hook, null))).toBeNull();
    expect(unwrapped(hook, `bash ${hook} ${INLINE}`)).toBeUndefined();
    expect(unwrapped(hook, INLINE)).toBeUndefined();
  });

  it('names ~/.signal for the default home, and a quoted path with / otherwise', () => {
    expect(hookWord('C:\\Users\\x\\.signal', 'C:\\Users\\x')).toBe('~/.signal/usage-hook.sh');
    expect(hookWord('D:\\My Signal', 'C:\\Users\\x')).toBe("'D:/My Signal/usage-hook.sh'");
    expect(quote("it's")).toBe(`'it'\\''s'`);
  });

  it('plans: add, wrap keeping the other fields, leave alone, refuse', () => {
    const hook = '~/.signal/usage-hook.sh';
    expect(plan({}, hook)).toEqual({
      action: 'add',
      statusLine: { type: 'command', command: 'bash ~/.signal/usage-hook.sh' },
    });
    expect(plan({ statusLine: { type: 'command', command: SCRIPT, padding: 0 } }, hook)).toEqual({
      action: 'wrap',
      statusLine: {
        type: 'command',
        command: `bash ~/.signal/usage-hook.sh bash -c 'bash ~/.claude/statusline-command.sh'`,
        padding: 0,
      },
    });
    expect(
      plan({ statusLine: { type: 'command', command: wrapped(hook, SCRIPT) } }, hook).action,
    ).toBe('wired');
    const byHand =
      'bash ~/dev/Dashboard/scripts/usage-hook.sh bash ~/.claude/statusline-command.sh';
    expect(plan({ statusLine: { type: 'command', command: byHand } }, hook).action).toBe('by-hand');
    expect(plan({ statusLine: { type: 'text', text: 'hi' } }, hook).action).toBe('refuse');
  });
});

describe('wiring from the empty meter', () => {
  it('no settings file: adds the hook, with no backup, and undo takes the key away', async () => {
    const t = setup();
    expect(((await (await t.status()).json()) as StatusLineStatus).state).toBe('unwired');
    const first = await t.wire();
    expect(first.code).toBe(200);
    expect(first.body).toMatchObject({
      changed: true,
      backup: null,
      status: { state: 'wired', canUnwire: true },
    });
    expect(t.settings().statusLine).toEqual({ type: 'command', command: `bash ${t.hook}` });
    expect(existsSync(join(t.home, 'usage-hook.sh'))).toBe(true);
    expect(readFileSync(join(t.home, 'usage-hook.sh'))).toEqual(readFileSync(HOOK_SOURCE));
    const undo = await t.unwire();
    expect(undo.body).toMatchObject({
      changed: true,
      status: { state: 'unwired', canUnwire: false },
    });
    expect(t.settings()).toEqual({});
  });

  it('no status line: adds it, keeps every other key, and backs the file up first', async () => {
    const original = { model: 'opus', permissions: { allow: ['Bash(git:*)'] } };
    const t = setup(original);
    const before = t.text();
    const first = await t.wire();
    expect(first.body.changed).toBe(true);
    expect(t.settings()).toEqual({
      ...original,
      statusLine: { type: 'command', command: `bash ${t.hook}` },
    });
    expect(t.backups()).toHaveLength(1);
    expect(readFileSync(join(t.home, 'backups', t.backups()[0]!), 'utf8')).toBe(before);
    await t.unwire();
    expect(t.settings()).toEqual(original);
  });

  it('an existing status line: wraps it whole, keeps padding, and undo restores it exactly', async () => {
    const t = setup({
      model: 'opus',
      statusLine: { type: 'command', command: INLINE, padding: 0 },
    });
    const before = t.text();
    const status = (await (await t.status()).json()) as StatusLineStatus;
    expect(status).toMatchObject({ state: 'unwired', command: INLINE, wraps: INLINE });
    await t.wire();
    const sl = t.settings().statusLine as { command: string; padding: number };
    expect(sl.padding).toBe(0);
    expect(unwrapped(t.hook, sl.command)).toBe(INLINE);
    expect(((await (await t.status()).json()) as StatusLineStatus).wraps).toBe(INLINE);
    await t.unwire();
    expect(t.text()).toBe(before);
  });

  it('already wired: a second click changes nothing, not even a backup', async () => {
    const t = setup({ statusLine: { type: 'command', command: SCRIPT } });
    await t.wire();
    const once = t.text();
    const second = await t.wire();
    expect(second.code).toBe(200);
    expect(second.body).toMatchObject({ changed: false, said: 'already wired; nothing changed' });
    expect(t.text()).toBe(once);
    expect(t.backups()).toHaveLength(1);
  });

  it('wired by hand: left alone, and there is nothing of Signal’s to undo', async () => {
    const byHand =
      'bash ~/dev/Dashboard/scripts/usage-hook.sh bash ~/.claude/statusline-command.sh';
    const t = setup({ statusLine: { type: 'command', command: byHand } });
    const before = t.text();
    const first = await t.wire();
    expect(first.body).toMatchObject({
      changed: false,
      status: { state: 'by-hand', canUnwire: false },
    });
    expect(t.text()).toBe(before);
    expect((await t.unwire()).code).toBe(409);
  });

  it('keeps the file’s own indent and line ends', async () => {
    const t = setup('{\r\n\t"model": "opus"\r\n}\r\n');
    await t.wire();
    expect(t.text()).toBe(
      `{\r\n\t"model": "opus",\r\n\t"statusLine": {\r\n\t\t"type": "command",\r\n\t\t"command": "bash ${t.hook}"\r\n\t}\r\n}\r\n`,
    );
  });

  it('undo refuses once the line has changed since, and names the backup', async () => {
    const t = setup({ statusLine: { type: 'command', command: 'echo hi' } });
    await t.wire();
    const s = t.settings() as { statusLine: { command: string } };
    s.statusLine.command += ' # edited';
    writeFileSync(t.settingsPath, JSON.stringify(s, null, 2));
    const undo = await t.unwire();
    expect(undo.code).toBe(409);
    expect(undo.body.error).toMatch(/changed since Signal wired it.*backups\/settings-/);
    expect(t.settings()).toEqual(s);
  });

  it('refuses a shape it doesn’t know, or a file that isn’t JSON, with the line to paste', async () => {
    for (const settings of [{ statusLine: { type: 'text', text: 'hi' } }, '{ "model": "opus", }']) {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root);
      const t = setup(settings);
      const before = t.text();
      const res = await t.wire();
      expect(res.code).toBe(409);
      expect(res.body.status).toMatchObject({
        state: 'refused',
        paste: expect.stringContaining('"statusLine": {"type":"command"'),
      });
      expect(t.text()).toBe(before);
    }
  });

  it('refuses on Windows without Git Bash, and finds Git Bash beside git.exe', async () => {
    const t = setup({}, { noBash: () => 'no Git Bash here' });
    const res = await t.wire();
    expect(res.code).toBe(409);
    expect(res.body.error).toBe('no Git Bash here');
    expect(t.settings()).toEqual({});

    const files = new Set(['D:\\Git\\cmd\\git.exe', 'D:\\Git\\bin\\bash.exe']);
    const has = (p: string) => files.has(p);
    expect(noGitBash({ PATH: 'D:\\Git\\cmd' }, 'win32', has)).toBeNull();
    expect(noGitBash({ PATH: 'C:\\nothing' }, 'win32', has)).toMatch(/Git Bash/);
    expect(noGitBash({}, 'linux', () => false)).toBeNull();
  });

  it('names the projects whose own settings set a status line', async () => {
    const t = setup({});
    const project = join(root, 'proj');
    mkdirSync(join(project, '.claude'), { recursive: true });
    writeFileSync(
      join(project, '.claude', 'settings.local.json'),
      '{"statusLine": {"type": "command", "command": "echo p"}}',
    );
    t.projects.push({ name: 'proj', path: project }, { name: 'plain', path: join(root, 'plain') });
    const status = (await (await t.status()).json()) as StatusLineStatus;
    expect(status.overrides).toEqual([
      { where: 'proj', file: expect.stringMatching(/proj\/\.claude\/settings\.local\.json$/) },
    ]);
  });

  it('reads settings only with the token', async () => {
    const t = setup({});
    expect((await t.status(false)).status).toBe(403);
  });
});

// The status line as Claude Code runs it on Git Bash: `bash -c`, the JSON on stdin.
const bash =
  process.platform === 'win32'
    ? [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Program Files\\Git\\bin\\bash.exe'].find(
        (p) => p && existsSync(p),
      )
    : 'bash';

describe.skipIf(!bash)('the wrapped line, run as Claude Code runs it', () => {
  const run = async (command: string, home: string) => {
    const usage = join(home, 'usage');
    const r = await execa(bash!, ['-c', command], {
      input: INPUT,
      reject: false,
      stripFinalNewline: false,
      env: { HOME: join(root, 'user'), SIGNAL_USAGE_DIR: usage },
    });
    return {
      out: r.stdout,
      code: r.exitCode,
      reading: existsSync(usage) && readdirSync(usage).length > 0,
    };
  };

  it.each([
    ['no status line', null],
    ['an inline one, with quotes, pipes and $(…)', INLINE],
    ['one that fails', 'echo partial; exit 3'],
  ])('%s: prints and exits as before, and a reading lands', async (_, inner) => {
    const t = setup(inner === null ? {} : { statusLine: { type: 'command', command: inner } });
    const before = inner === null ? { out: '', code: 0 } : await run(inner, join(root, 'before'));
    await t.wire();
    const after = await run((t.settings().statusLine as { command: string }).command, t.home);
    expect(after.out).toBe(before.out);
    expect(after.code).toBe(before.code);
    expect(after.reading).toBe(true);
    if (inner === INLINE) expect(after.out).toBe("[Opus] 📁 it's\n");
  });
});
