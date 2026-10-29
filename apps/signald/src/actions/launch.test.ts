import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  IssueDetail,
  LaunchAnswer,
  LaunchBody,
  LaunchTargetInfo,
  Skill,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';
import { Store } from '../store/store.js';
import { claudeCli, type Claude } from './claude.js';
import {
  CLOUD_TAB,
  bgArgs,
  checkBody,
  cloudTerminalArgs,
  findAgent,
  launchPrompt,
  launcher,
  laptopDir,
  parseBackgrounded,
  parseCloudSession,
  plan,
  sshArgs,
} from './launch.js';
import { runsOf } from './runs.js';

const CAP = 'chrischaps/thecapitol';
const UUID = '84ee74f4-4d22-4f0c-803d-9cd8678a3af0';
const SKILL: Skill = {
  id: `repo:${CAP}:next-issue`,
  name: 'next-issue',
  source: 'repo',
  projectId: CAP,
  path: '/x/SKILL.md',
  description: null,
  dashboard: null,
};

function seeded() {
  const store = Store.open({ path: ':memory:' });
  store.publishAll([
    {
      kind: 'project.upserted',
      project: {
        id: CAP,
        name: 'The Capitol',
        path: 'C:/Users/chris/dev/TheCapitol',
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
    ...[557, 558].map((n) => ({
      kind: 'issue.updated' as const,
      issue: {
        projectId: CAP,
        n,
        title: n === 557 ? 'Grass caps the faucet' : 'Bots & | "quotes"',
        state: 'open' as const,
        labels: [],
        updatedAt: '2026-10-28T00:00:00Z',
        claimedBy: null,
        claimedAt: null,
      },
    })),
    { kind: 'skills.synced', upserted: [SKILL], removed: [] },
  ]);
  return store;
}

const body = (over: Partial<LaunchBody> = {}): LaunchBody => ({
  projectId: CAP,
  issues: [557, 558],
  skillId: null,
  brief: 'reply with OK and stop',
  model: 'haiku',
  mode: 'auto',
  target: 'worktree',
  perIssue: true,
  present: false,
  ...over,
});

const ok = (stdout: string): RunResult => ({ stdout, stderr: '', exitCode: 0 });
const bgOut = (id: string, name: string) =>
  `backgrounded \u00b7 ${id} \u00b7 ${name}\n  claude agents             list sessions\n`;

/** A claude that launches (two ids in turn) and lists them in `agents --json --all`. */
function fakeClaude(refuse = false) {
  const calls: { args: readonly string[]; cwd?: string }[] = [];
  const ids = ['84ee74f4', '9e8676bd'];
  let launched = 0;
  const claude: Claude = (args, opts) => {
    calls.push({ args, cwd: opts?.cwd });
    if (args[0] === 'agents')
      return Promise.resolve(
        ok(
          JSON.stringify(
            ids.slice(0, launched).map((id, i) => ({
              pid: 4100 + i,
              id,
              sessionId: id === '84ee74f4' ? UUID : `${id}-0000-0000-0000-000000000000`,
              cwd: 'C:/Users/chris/dev/TheCapitol/.claude/worktrees/x',
              kind: 'background',
              name: i === 0 ? '#557 Grass caps the faucet' : '#558 Bots',
              status: 'busy',
              state: 'working',
            })),
          ),
        ),
      );
    if (refuse)
      return Promise.resolve({
        stdout: '',
        stderr:
          'Workspace not trusted. Run `claude` in C:/Users/chris/dev/TheCapitol once and accept the trust prompt, then retry.',
        exitCode: 1,
      });
    const name = args[args.indexOf('-n') + 1]!;
    return Promise.resolve(ok(bgOut(ids[launched++]!, name)));
  };
  return { claude, calls };
}

describe('handsOff', () => {
  it('reads a real process through files, without a shell', async () => {
    const node = claudeCli({ bin: process.execPath });
    const hostile = '#558 Bots & | "quotes"';
    const res = await node(
      [
        '-e',
        'console.log(process.argv[1]); console.error("Starting background service…")',
        hostile,
      ],
      { handsOff: true },
    );
    expect(res).toEqual({ stdout: hostile, stderr: 'Starting background service…', exitCode: 0 });
  });
});

describe('what claude prints', () => {
  it('reads the 8-hex id from --bg, and the uuid from agents --json', () => {
    expect(parseBackgrounded(bgOut('84ee74f4', '#21 spike probe A'))).toEqual({
      shortId: '84ee74f4',
      name: '#21 spike probe A',
    });
    expect(parseBackgrounded('Starting background service…')).toBeNull();
    // As claude really printed it to signald on 2026-10-28, with TERM set: coloured.
    expect(
      parseBackgrounded(
        'backgrounded \u00b7 \u001b[36m68b2a81a\u001b[39m \u00b7 #31 Empty, error and stale states\n' +
          '\u001b[2m  claude agents             list sessions\u001b[22m\n',
      ),
    ).toEqual({ shortId: '68b2a81a', name: '#31 Empty, error and stale states' });
    const rows = JSON.stringify([
      { pid: 1, cwd: 'C:/a', kind: 'interactive', sessionId: 'aaaa' },
      { id: '84ee74f4', cwd: 'C:/b', kind: 'background', sessionId: UUID, state: 'done' },
    ]);
    // Just launched, as claude really lists it for the first second: no pid yet.
    expect(findAgent(rows, '84ee74f4')).toEqual({ sessionId: UUID, cwd: 'C:/b', pid: null });
    expect(findAgent(rows, 'ffffffff')).toBeNull();
    expect(findAgent('not json', '84ee74f4')).toBeNull();
    expect(
      parseCloudSession(
        '[DEBUG] x\n[DEBUG] Successfully created remote session: session_015NEen1Ru6bW8qjxGsPFGJx\n',
      ),
    ).toBe('session_015NEen1Ru6bW8qjxGsPFGJx');
  });
});

describe('what Signal says to claude', () => {
  const store = seeded();
  const state = store.snapshot();
  const titles = new Map([
    [557, 'Grass caps the faucet'],
    [558, 'Bots'],
  ]);

  it('plans one named session per issue, each in its own worktree', () => {
    const p = plan(body(), state.projects[CAP]!, titles, null, () => 'ab12');
    expect(p.map((x) => [x.name, x.worktree])).toEqual([
      ['#557 Grass caps the faucet', 'signal-557-ab12'],
      ['#558 Bots', 'signal-558-ab12'],
    ]);
    const one = plan(
      body({ perIssue: false, target: 'checkout' }),
      state.projects[CAP]!,
      titles,
      null,
    );
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ name: '#557 #558 Grass caps the faucet', worktree: null });
  });

  it('builds the --bg argument array, prompt last and whole', () => {
    const [p] = plan(body(), state.projects[CAP]!, titles, null, () => 'ab12');
    expect(bgArgs(p!, body())).toEqual([
      '--bg',
      '-n',
      '#557 Grass caps the faucet',
      '--model',
      'haiku',
      '--permission-mode',
      'auto',
      '--worktree',
      'signal-557-ab12',
      p!.prompt,
    ]);
    expect(p!.prompt).toContain('Issue #557 in chrischaps/thecapitol: Grass caps the faucet');
    expect(p!.prompt).toContain('reply with OK and stop');
    expect(p!.prompt).toContain('Skip the Vault note');
  });

  it('starts a skill prompt with its slash command and the issue numbers', () => {
    expect(launchPrompt({ brief: 'quick', present: true }, { id: CAP }, [557], titles, SKILL)).toBe(
      "/next-issue 557 quick When you're done, write a Vault note and make a presentation of the change, as CLAUDE.md asks.",
    );
  });

  it('quotes every remote argument for the laptop shell', () => {
    expect(laptopDir('C:/Users/chris/dev/TheCapitol', 'C:/Users/chris')).toBe('~/dev/TheCapitol');
    expect(laptopDir('D:/elsewhere', 'C:/Users/chris')).toBeNull();
    expect(sshArgs('laptop', '~/dev/x', ['-n', "it's; rm -rf ~"])).toEqual([
      'laptop',
      `cd '~/dev/x' && claude '-n' 'it'\\''s; rm -rf ~'`,
    ]);
  });

  it('passes only plain paths through Windows Terminal; the prompt goes by file', () => {
    const args = cloudTerminalArgs('#1 "a";b\nc', 'C:/r', 'C:/t/p.prompt', 'C:/t/log', 'node');
    expect(args).toEqual([
      '-w',
      'new',
      'new-tab',
      '--title',
      '#1 a b c',
      '-d',
      'C:/r',
      'node',
      CLOUD_TAB,
      'C:/t/p.prompt',
      'C:/t/log',
    ]);
    expect(CLOUD_TAB).toMatch(/cloud-tab\.mjs$/);
  });

  it('checks the body against the state and the offered targets', () => {
    const targets = ['worktree', 'checkout', 'cloud'] as const;
    expect(checkBody(body(), state, targets)).toMatchObject({ ok: true });
    expect(checkBody(body({ projectId: 'nope' }), state, targets)).toEqual({
      ok: false,
      error: 'no such project',
    });
    expect(checkBody(body({ target: 'laptop' }), state, targets)).toMatchObject({ ok: false });
    expect(checkBody(body({ model: 'gpt' as never }), state, targets)).toMatchObject({ ok: false });
    expect(checkBody(body({ issues: [1.5] }), state, targets)).toMatchObject({ ok: false });
    expect(checkBody(body({ issues: [], brief: ' ' }), state, targets)).toMatchObject({
      ok: false,
    });
    expect(checkBody(body({ skillId: 'global:nope' }), state, targets)).toMatchObject({
      ok: false,
    });
  });
});

describe('launcher', () => {
  it('launches two issues as two runs, each linked to its session uuid', async () => {
    const store = seeded();
    const runs = runsOf(store);
    const { claude, calls } = fakeClaude();
    const linked: string[] = [];
    const l = launcher({
      claude,
      runs,
      snapshot: () => store.snapshot(),
      laptop: () => null,
      sleep: () => Promise.resolve(),
      onLinked: (r) => linked.push(r.sessionId ?? 'none'),
    });
    const answer = await l.launch(body());
    expect(answer.outcomes.map((o) => [o.ok, o.name, o.run.status])).toEqual([
      [true, '#557 Grass caps the faucet', 'running'],
      [true, '#558 Bots & | "quotes"', 'running'],
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(linked).toContain(UUID);
    const run = store.snapshot().runs[answer.outcomes[0]!.run.id]!;
    expect(run).toMatchObject({ sessionId: UUID, target: 'worktree', issueN: 557, projectId: CAP });
    expect(run.result).toMatchObject({ shortId: '84ee74f4' });
    // The title with shell syntax reached claude as one argument, cwd the checkout.
    const second = calls.filter((c) => c.args[0] === '--bg')[1]!;
    expect(second.args[2]).toBe('#558 Bots & | "quotes"');
    expect(second.cwd).toBe('C:/Users/chris/dev/TheCapitol');
    store.close();
  });

  it("passes a refusal back in claude's words, and fails the run", async () => {
    const store = seeded();
    const { claude } = fakeClaude(true);
    const l = launcher({
      claude,
      runs: runsOf(store),
      snapshot: () => store.snapshot(),
      laptop: () => null,
    });
    const { outcomes } = await l.launch(body({ issues: [557] }));
    expect(outcomes[0]).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^Workspace not trusted\. Run `claude` in/) as string,
    });
    expect(outcomes[0]!.run.status).toBe('failed');
    expect(outcomes[0]!.run.result).toEqual({ error: outcomes[0]!.error });
    store.close();
  });

  it('launches in the cloud through a terminal tab and reads the id from the debug log', async () => {
    const store = seeded();
    const spawned: { file: string; args: readonly string[] }[] = [];
    const written: [string, string][] = [];
    const l = launcher({
      claude: () => Promise.reject(new Error('cloud never calls --bg')),
      runs: runsOf(store),
      snapshot: () => store.snapshot(),
      laptop: () => null,
      spawn: (file, args) => {
        spawned.push({ file, args });
        // Up to date with its upstream: nothing to push.
        return Promise.resolve(ok(file === 'git' ? '0\n' : ''));
      },
      writeText: (path, text) => {
        written.push([path, text]);
        return Promise.resolve();
      },
      readText: () =>
        Promise.resolve('[DEBUG] Successfully created remote session: session_01abc\n'),
      sleep: () => Promise.resolve(),
      tmp: 'C:/tmp',
    });
    const { outcomes } = await l.launch(body({ issues: [557], target: 'cloud' }));
    expect(outcomes[0]!.warning).toBeNull();
    expect(outcomes[0]!.run).toMatchObject({
      status: 'running',
      sessionId: 'session_01abc',
      url: 'https://claude.ai/code/session_01abc',
      target: 'cloud',
    });
    expect(spawned.map((s) => s.file)).toEqual(['git', 'git', 'wt.exe']);
    expect(spawned.some((s) => s.args.includes('push'))).toBe(false);
    // The prompt went to a file, and only its path to the terminal.
    expect(written[0]![1]).toContain('Issue #557');
    expect(spawned[2]!.args).toContain(written[0]![0]);
    store.close();
  });

  it('levels the checkout with GitHub before a cloud launch, and refuses when it has diverged', async () => {
    const launchWith = async (counts: string) => {
      const store = seeded();
      const git: string[][] = [];
      const l = launcher({
        claude: () => Promise.reject(new Error('cloud never calls --bg')),
        runs: runsOf(store),
        snapshot: () => store.snapshot(),
        laptop: () => null,
        spawn: (file, args) => {
          if (file === 'git') git.push([...args]);
          return Promise.resolve(ok(args[0] === 'rev-list' ? counts : ''));
        },
        writeText: () => Promise.resolve(),
        readText: () =>
          Promise.resolve('[DEBUG] Successfully created remote session: session_01abc\n'),
        sleep: () => Promise.resolve(),
        tmp: 'C:/tmp',
      });
      const { outcomes } = await l.launch(body({ issues: [557], target: 'cloud' }));
      store.close();
      return { outcome: outcomes[0]!, git: git.map((a) => a[0]) };
    };
    // Behind, as Terrarium was when #89 merged: fast-forward, then launch.
    expect(await launchWith('3\t0\n')).toMatchObject({
      outcome: { ok: true },
      git: ['fetch', 'rev-list', 'merge'],
    });
    expect(await launchWith('0\t2\n')).toMatchObject({
      outcome: { ok: true },
      git: ['fetch', 'rev-list', 'push'],
    });
    const diverged = await launchWith('3\t2\n');
    expect(diverged.outcome.ok).toBe(false);
    expect(diverged.outcome.error).toMatch(/diverged from its upstream \(2 ahead, 3 behind\)/);
    expect(diverged.git).toEqual(['fetch', 'rev-list']);
  });

  it('gives the cloud the issue text, and warns when it got a bundle with no GitHub App', async () => {
    const store = seeded();
    const written: string[] = [];
    const l = launcher({
      claude: () => Promise.reject(new Error('cloud never calls --bg')),
      runs: runsOf(store),
      snapshot: () => store.snapshot(),
      laptop: () => null,
      issues: {
        get: (_p, n) =>
          Promise.resolve(
            n === 557
              ? {
                  ok: true,
                  detail: { body: 'Name the creatures.\n\n- in the book' } as IssueDetail,
                }
              : { ok: false, status: 502, error: 'gh exited 1' },
          ),
      },
      spawn: (file) => Promise.resolve(ok(file === 'git' ? '0\n' : '')),
      writeText: (_path, text) => {
        written.push(text);
        return Promise.resolve();
      },
      readText: () =>
        Promise.resolve(
          'checkGithubAppInstalled: Got 404 … app likely not installed on x\n' +
            'Bundling (reason: github_preflight_failed)\n' +
            '[DEBUG] Successfully created remote session: session_01abc\n',
        ),
      sleep: () => Promise.resolve(),
      tmp: 'C:/tmp',
    });
    const { outcomes } = await l.launch(
      body({ issues: [557, 558], target: 'cloud', perIssue: false, present: true }),
    );
    const prompt = written[0]!;
    expect(prompt).toContain('----- issue #557 -----\nName the creatures.\n\n- in the book\n');
    expect(prompt).toContain("Signal couldn't read its text at launch (gh exited 1)");
    expect(prompt).toContain('"## Vault note"');
    expect(prompt).not.toContain('as CLAUDE.md asks');
    expect(prompt).toContain("don't stop to ask");
    expect(outcomes[0]!.warning).toMatch(/GitHub App isn't installed on chrischaps\/thecapitol/);
    expect(outcomes[0]!.warning).toContain("can't claim the issue");
    expect(outcomes[0]!.run.result).toMatchObject({ warning: outcomes[0]!.warning });
    store.close();
  });
});

describe('POST /api/launch', () => {
  const at = (path: string) => `http://127.0.0.1:4349${path}`;
  const home = mkdtempSync(join(tmpdir(), 'signal-launch-'));
  writeFileSync(join(home, 'config.local.json'), JSON.stringify({ laptop: 'laptop' }));
  const config = { ...loadConfig(['--port', '4349'], { SIGNAL_HOME: home }), port: 4349 };

  it('needs the token, offers the laptop only when one is configured, and launches', async () => {
    const store = seeded();
    const { claude } = fakeClaude();
    const app = createApp(config, { store, claude });
    const headers = { 'content-type': 'application/json', 'x-signal-token': config.token };

    const denied = await app.request(at('/api/launch'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body()),
    });
    expect(denied.status).toBe(403);

    const targets = (await (
      await app.request(at('/api/launch/targets'), { headers })
    ).json()) as LaunchTargetInfo[];
    expect(targets.map((t) => t.target)).toEqual(['worktree', 'checkout', 'cloud', 'laptop']);

    const bad = await app.request(at('/api/launch'), {
      method: 'POST',
      headers,
      body: JSON.stringify(body({ model: 'gpt' as never })),
    });
    expect(bad.status).toBe(400);

    const res = await app.request(at('/api/launch'), {
      method: 'POST',
      headers,
      body: JSON.stringify(body()),
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as LaunchAnswer;
    expect(answer.outcomes).toHaveLength(2);
    expect(answer.outcomes.every((o) => o.ok)).toBe(true);

    // Linked, and on the Board at once (not at the sessions collector's next poll).
    const id = answer.outcomes[0]!.run.id;
    await expect.poll(() => store.snapshot().runs[id]!.sessionId).toBe(UUID);
    expect(store.snapshot().sessions[UUID]).toMatchObject({
      projectId: CAP,
      issueN: 557,
      status: 'working',
      kind: 'background',
    });

    // A session that ends (stop, rm) finishes its run.
    store.publish({ kind: 'session.ended', sessionId: UUID });
    expect(store.snapshot().runs[id]!.status).toBe('done');
    store.close();
  });
});

describe('putting a launched session on the Board', () => {
  it('as soon as claude lists it, before its process (and pid) is up', async () => {
    const store = seeded();
    // As claude really lists a session for its first second: state, no pid, no status.
    const starting = JSON.stringify([
      {
        id: '84ee74f4',
        sessionId: UUID,
        cwd: 'C:/Users/chris/dev/TheCapitol/.claude/worktrees/signal-557-ab12',
        kind: 'background',
        name: '#557 Grass caps the faucet',
        state: 'working',
      },
    ]);
    const claude: Claude = (args) =>
      Promise.resolve(
        args[0] === 'agents' ? ok(starting) : ok(bgOut('84ee74f4', '#557 Grass caps the faucet')),
      );
    const home = mkdtempSync(join(tmpdir(), 'signal-launch-'));
    const config = { ...loadConfig(['--port', '4349'], { SIGNAL_HOME: home }), port: 4349 };
    const app = createApp(config, { store, claude });
    const res = await app.request('http://127.0.0.1:4349/api/launch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signal-token': config.token },
      body: JSON.stringify(body({ issues: [557] })),
    });
    expect(res.status).toBe(200);
    await expect.poll(() => store.snapshot().sessions[UUID]).toBeDefined();
    expect(store.snapshot().sessions[UUID]).toMatchObject({
      pid: 0,
      projectId: CAP,
      issueN: 557,
      status: 'working',
    });
    store.close();
  });
});
