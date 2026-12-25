import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isSkillRunDenied,
  type Project,
  type Run,
  type Skill,
  type SkillRunDenied,
  type SkillRunInvalid,
} from '@signal/shared';
import type { Claude } from '../actions/claude.js';
import { checkSchema } from '../actions/schema.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { forClaude, inputText, readResultFile } from './skill-runs.js';

// The repo's own test skill (#26), read as the registry would resolve it.
const FIXTURE = fileURLToPath(
  new URL('../../../../.claude/skills/status-haiku/result.schema.json', import.meta.url),
);
const SCHEMA = JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown;

const GOOD = {
  title: 'Night build',
  lines: [
    { text: 'green checks in the dark', syllables: 5 },
    { text: 'a branch waits for morning light', syllables: 7 },
    { text: 'first frost on the glass', syllables: 5 },
  ],
  kigo: 'first frost',
  mood: 'hushed',
};

describe('checkSchema', () => {
  it('passes a result that matches, through $refs', () => {
    expect(checkSchema(GOOD, SCHEMA)).toEqual([]);
  });

  it('says where and why a result breaks it', () => {
    const bad = {
      ...GOOD,
      lines: [{ text: '', syllables: 5.5 }, GOOD.lines[1]],
      mood: 'grumpy',
      extra: 1,
    };
    expect(checkSchema(bad, SCHEMA)).toEqual([
      '$.lines: has 2 items, fewer than 3',
      '$.lines[0].text: is shorter than 1',
      '$.lines[0].syllables: is a number, not integer',
      '$.mood: is "grumpy", not one of "calm", "bright", "stormy", "hushed"',
      '$: has no field extra',
    ]);
    expect(checkSchema('a haiku', SCHEMA)).toEqual(['$: is a string, not object']);
  });

  it('handles const, pattern, anyOf and oneOf, and ignores what it does not know', () => {
    const s = {
      type: 'object',
      properties: {
        v: { const: 'signal.sweep.plan/1' },
        h: { type: 'string', pattern: '^sha256:[0-9a-f]{4}$', format: 'whatever' },
        n: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 0 }] },
        o: { oneOf: [{ type: 'number' }, { type: 'integer' }] },
      },
    };
    expect(checkSchema({ v: 'signal.sweep.plan/1', h: 'sha256:00af', n: null, o: 1.5 }, s)).toEqual(
      [],
    );
    expect(checkSchema({ v: 'x', h: 'md5', n: -1, o: 2 }, s)).toEqual([
      '$.v: is "x", not "signal.sweep.plan/1"',
      '$.h: does not match ^sha256:[0-9a-f]{4}$',
      '$.n: matches none of its anyOf choices',
      '$.o: matches 2 of its oneOf choices, not exactly 1',
    ]);
  });

  it('applies then or else by whether if holds, and refuses what not forbids', () => {
    const s = {
      if: { properties: { kind: { const: 'a' } } },
      then: { required: ['x'] },
      else: { required: ['y'] },
      not: { properties: { kind: { const: 'z' } }, required: ['kind'] },
    };
    expect(checkSchema({ kind: 'a', x: 1 }, s)).toEqual([]);
    expect(checkSchema({ kind: 'a', y: 1 }, s)).toEqual(['$: is missing x']);
    expect(checkSchema({ kind: 'b', x: 1 }, s)).toEqual(['$: is missing y']);
    expect(checkSchema({ kind: 'z', y: 1 }, s)).toEqual(['$: matches what its not forbids']);
  });

  // A cold Unity Library or node_modules is never safe, and offered only while unused (#353).
  it("refuses a sweep plan that calls a project cache safe, or offers one that's in use", () => {
    const sweep = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../../../../skills/sweep/result.schema.json', import.meta.url)),
        'utf8',
      ),
    ) as { $defs: unknown };
    const schema = { $defs: sweep.$defs, $ref: '#/$defs/Item' };
    const cold = (verdict: string, ev = {}) => ({
      id: 'project-cache:c:/dev/satie/library',
      kind: 'project-cache',
      verdict,
      reason: "A Unity project's imported assets, last written 456 days ago.",
      label: 'Satie/Library',
      path: 'C:\\dev\\Satie\\Library',
      evidence: {
        cache: 'unity-library',
        projectPath: 'C:\\dev\\Satie',
        lastWriteAt: '2025-09-23T10:00:00-05:00',
        hoursSinceWrite: 10950.4,
        editorOpen: false,
        usedBy: [],
        sessionsKnown: true,
        liveSessions: [],
        ...ev,
      },
      action: { type: 'delete-dir', manual: false, command: [], note: '' },
    });
    expect(checkSchema(cold('review'), schema)).toEqual([]);
    expect(checkSchema(cold('keep', { editorOpen: true }), schema)).toEqual([]);
    expect(checkSchema(cold('safe'), schema)).not.toEqual([]);
    expect(checkSchema(cold('review', { editorOpen: true }), schema)).not.toEqual([]);
    expect(checkSchema(cold('review', { usedBy: ['Unity.exe (9)'] }), schema)).not.toEqual([]);
    expect(checkSchema(cold('review', { hoursSinceWrite: 1400 }), schema)).not.toEqual([]);
  });

  // Sweep's invariant (#27): a worktree marked safe holds no work and nothing is in it.
  describe("sweep's safe worktree", () => {
    const sweep = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../../../../skills/sweep/result.schema.json', import.meta.url)),
        'utf8',
      ),
    ) as { $defs: unknown };
    const item = { $defs: sweep.$defs, $ref: '#/$defs/Item' };
    const evidence: Record<string, unknown> = {
      repoPath: 'C:\\dev\\TheCapitol',
      branch: 'issue-469',
      head: 'ab12',
      detached: false,
      locked: false,
      lockReason: null,
      lockPid: null,
      lockPidAlive: null,
      prunable: false,
      exists: true,
      issueNumber: 469,
      defaultRef: 'origin/master',
      dirtyCount: 0,
      dirtySample: [],
      ignoredCount: 0,
      ignoredSample: [],
      foreignCount: 0,
      foreignBytes: 0,
      foreignSample: [],
      aheadCount: 0,
      unmergedCount: 0,
      onDefault: true,
      claimsKnown: true,
      claim: null,
      usedBy: [],
      sessionsKnown: true,
      liveSessions: [],
    };
    const worktree = (e: Record<string, unknown>, verdict = 'safe') => ({
      id: 'worktree:c:/dev/thecapitol-469',
      kind: 'worktree',
      verdict,
      reason: 'test',
      label: 'TheCapitol-469',
      path: 'C:/dev/TheCapitol-469',
      evidence: { ...evidence, ...e },
      action: { type: 'worktree-remove', manual: false, command: ['git'], note: '' },
    });

    it('passes when it is clean, merged and empty, or already gone', () => {
      expect(checkSchema(worktree({}), item)).toEqual([]);
      expect(checkSchema(worktree({ exists: false, dirtyCount: null }), item)).toEqual([]);
    });

    // #256: the one lock that holds nothing, a session's whose pid is no longer a claude.
    it('passes with a lock naming a dead pid', () => {
      const dead = {
        locked: true,
        lockReason: 'claude session signal-5-9d87 (pid 57312)',
        lockPid: 57312,
        lockPidAlive: false,
      };
      expect(checkSchema(worktree(dead), item)).toEqual([]);
      expect(checkSchema(worktree({ ...dead, exists: false, dirtyCount: null }), item)).toEqual([]);
    });

    // #300: a claim left on origin after its issue closed guards nothing, and a squash merge
    // leaves commits git can't find in main, which only a merged pull request's head proves merged.
    it('passes with a claim that outlived its issue, or commits a merged PR holds', () => {
      expect(checkSchema(worktree({ claim: 'c0ffee', claimLive: false }), item)).toEqual([]);
      const pr = { number: 509, headRefOid: 'ab12', baseRefName: 'main', mergedAt: null };
      expect(checkSchema(worktree({ unmergedCount: 2, mergedPr: pr }), item)).toEqual([]);
    });

    it.each([
      ['a claim that is still live', { claim: 'c0ffee', claimLive: true }],
      [
        'a merged PR, beside uncommitted files',
        { unmergedCount: 2, dirtyCount: 1, mergedPr: { number: 509, headRefOid: 'ab12' } },
      ],
      [
        'a merged PR, beside git-ignored files',
        { unmergedCount: 2, ignoredCount: 1, mergedPr: { number: 509, headRefOid: 'ab12' } },
      ],
      ['unmerged commits no PR holds', { unmergedCount: 2, mergedPr: null }],
      ['uncommitted files', { dirtyCount: 1 }],
      ['git-ignored files (#324)', { ignoredCount: 1, ignoredSample: ['.env'] }],
      ['ignored files it could not read', { ignoredCount: null }],
      ['a film in its target/ (#348)', { foreignCount: 1, foreignSample: ['target/a.mkv'] }],
      ['a target/ it could not read through', { foreignCount: null }],
      ['unmerged commits', { unmergedCount: 2 }],
      ['git state it could not read', { unmergedCount: null }],
      ['a live claim', { claim: 'c0ffee' }],
      ['claims it could not check', { claimsKnown: false }],
      ['a lock', { locked: true }],
      ['a lock with no pid', { locked: true, lockReason: 'for the demo' }],
      ['a lock naming a live pid', { locked: true, lockPid: 57312, lockPidAlive: true }],
      ['a lock it could not check', { locked: true, lockPid: 57312, lockPidAlive: null }],
      ['a process in it', { usedBy: ['rustc (4242)'] }],
      ['sessions it could not read', { sessionsKnown: false }],
      ['a session in it', { liveSessions: [{ name: '#469' }] }],
      ['a claim, though its folder is gone', { exists: false, claim: 'c0ffee' }],
    ])('refuses safe with %s', (_, e) => {
      expect(checkSchema(worktree(e), item)).not.toEqual([]);
      expect(checkSchema(worktree(e, 'review'), item)).toEqual([]);
    });

    // #350: a week with nobody in it settles a target/, wherever it is; sooner needs a reason.
    const target = (kind: 'worktree-target' | 'repo-target', e: Record<string, unknown> = {}) => ({
      id: `${kind}:c:/dev/app/engine/target`,
      kind,
      verdict: 'safe',
      reason: 'test',
      label: 'app/engine/target',
      path: 'C:/dev/app/engine/target',
      evidence: {
        ...evidence,
        ...(kind === 'worktree-target' && { worktreePath: 'C:/dev/app', worktreeVerdict: 'keep' }),
        isLink: false,
        ignored: true,
        trackedCount: 0,
        lastWriteAt: '2026-12-14T09:00:00.0000000-04:00',
        hoursSinceWrite: 240,
        claimLive: false,
        issueClosed: false,
        ...e,
      },
      action: { type: 'delete-dir', manual: false, command: [], note: '' },
    });
    it('passes a target/ nobody wrote to for a week, claimed or in a main checkout', () => {
      const claimed = { claim: 'c0ffee', claimLive: true };
      expect(checkSchema(target('repo-target'), item)).toEqual([]);
      expect(checkSchema(target('worktree-target', claimed), item)).toEqual([]);
      expect(checkSchema(target('worktree-target', { claimsKnown: false }), item)).toEqual([]);
      const sooner = [{ issueClosed: true, hoursSinceWrite: 1 }, { worktreeVerdict: 'safe' }];
      for (const e of [...sooner, { issueNumber: null, hoursSinceWrite: 30 }])
        expect(checkSchema(target('worktree-target', { hoursSinceWrite: 1, ...e }), item)).toEqual(
          [],
        );
    });
    it.each([
      ['repo-target', 'a write this week', { hoursSinceWrite: 160 }],
      ['repo-target', 'a session in it', { liveSessions: [{ name: 'x' }] }],
      ['repo-target', 'sessions it could not read', { sessionsKnown: false }],
      ['repo-target', 'a process in it', { usedBy: ['kart.exe (42)'] }],
      ['repo-target', 'a film in it', { foreignCount: 1 }],
      ['repo-target', 'a link for a target/', { isLink: true }],
      ['worktree-target', 'a write this week, its issue open', { hoursSinceWrite: 160 }],
      [
        'worktree-target',
        'a live claim and a write this week',
        { claim: 'c0ffee', claimLive: true, issueClosed: true, hoursSinceWrite: 160 },
      ],
      ['worktree-target', 'a session in it', { liveSessions: [{ name: 'x' }] }],
    ] as const)('refuses a safe %s with %s', (kind, _, e) => {
      expect(checkSchema(target(kind, e), item)).not.toEqual([]);
      expect(checkSchema({ ...target(kind, e), verdict: 'review' }, item)).toEqual([]);
    });

    // #352: the incremental/ of a recent target/, an item inside another. It is never at review.
    const trim = (e: Record<string, unknown> = {}, verdict = 'safe') => ({
      ...target('worktree-target'),
      id: 'target-trim:c:/dev/app/engine/target',
      kind: 'target-trim',
      verdict,
      evidence: {
        targetId: 'worktree-target:c:/dev/app/engine/target',
        folders: ['debug/incremental', 'wasm32-unknown-unknown/debug/incremental'],
        repoPath: 'C:/dev/app',
        worktreePath: null,
        head: 'c0ffee',
        lastWriteAt: '2026-12-21T09:00:00.0000000-04:00',
        hoursSinceWrite: 72,
        usedBy: [],
        sessionsKnown: true,
        liveSessions: [],
        ...e,
      },
      action: { type: 'trim-target', manual: false, command: [], note: '' },
    });
    it('passes the incremental/ of a target/ nobody wrote to for a day', () => {
      expect(checkSchema(trim(), item)).toEqual([]);
      expect(checkSchema(trim({ hoursSinceWrite: 2 }, 'keep'), item)).toEqual([]);
      expect(checkSchema(trim({}, 'review'), item)).not.toEqual([]);
    });
    it.each([
      ['a write today', { hoursSinceWrite: 23 }],
      ['a process in it', { usedBy: ['rustc.exe (42)'] }],
      ['a session in it', { liveSessions: [{ name: 'x' }] }],
      ['a folder that is not incremental/', { folders: ['debug/deps'] }],
      ['no target/ it is part of', { targetId: null }],
    ])('refuses a safe trim with %s', (_, e) => {
      expect(checkSchema(trim(e), item)).not.toEqual([]);
    });

    // #241: the panel and the executor rely on a string, so the inventory says 'unknown' and
    // the schema goes on refusing null. A job with no live process has no pid at all.
    const session = (e: Record<string, unknown>) => ({
      id: 'session:341f9899-6e96-41c9-9d75-dc5545ac8183',
      kind: 'session',
      verdict: 'keep',
      reason: 'Its status is unknown: claude agents --json gave none.',
      label: '#30 review fixes',
      path: 'C:/dev/Terrarium',
      evidence: {
        pid: null,
        sessionId: '341f9899-6e96-41c9-9d75-dc5545ac8183',
        kind: 'background',
        status: 'unknown',
        rssBytes: null,
        treeRssBytes: null,
        ...e,
      },
      action: {
        type: 'claude-stop',
        manual: false,
        command: ['claude', 'stop', '341f9899'],
        note: '',
      },
    });

    it('takes a session of unknown status with no pid, and refuses a null status', () => {
      expect(checkSchema(session({}), item)).toEqual([]);
      expect(checkSchema(session({ status: null }), item)).toEqual([
        '$.evidence.status: is null, not string',
      ]);
    });
  });
});

describe('inputText', () => {
  const skill = {
    name: 'status-haiku',
    dashboard: {
      label: 'x',
      scope: 'project' as const,
      icon: null,
      result: 'json' as const,
      schema: null,
      inputs: [
        { name: 'subject', label: 'Subject', type: 'string' as const, required: false },
        { name: 'n', label: 'Issue', type: 'issue' as const, required: true },
        {
          name: 'tone',
          label: 'Tone',
          type: 'choice' as const,
          required: false,
          options: ['dry', 'warm'],
          default: 'dry',
        },
      ],
    },
  };

  it('writes name=value in the skill order, quoting what needs it', () => {
    expect(inputText(skill, { n: 26, subject: 'skill panels && "more"' })).toBe(
      'subject="skill panels && \\"more\\"" n=26 tone=dry',
    );
    expect(inputText(skill, { n: 3, subject: 'plain' })).toBe('subject=plain n=3 tone=dry');
  });

  it('refuses a missing, unknown or mistyped input', () => {
    expect(inputText(skill, {})).toEqual({ error: 'Issue is required' });
    expect(inputText(skill, { n: 1, who: 'x' })).toEqual({
      error: 'status-haiku has no input who',
    });
    expect(inputText(skill, { n: '1' })).toEqual({ error: 'Issue is not a valid issue' });
    expect(inputText(skill, { n: 1, tone: 'loud' })).toEqual({
      error: 'Tone is not one of its options',
    });
  });
});

describe('POST /api/skills/run', () => {
  const config = loadConfig(['--dev']);
  const at = `http://127.0.0.1:${config.port}/api/skills/run`;
  const project: Project = {
    id: 'chrischaps/dashboard',
    name: 'Dashboard',
    path: '/dev/Dashboard',
    remote: null,
    aliases: [],
    hidden: false,
    links: [],
  };
  const haiku: Skill = {
    id: 'repo:chrischaps/dashboard:status-haiku',
    name: 'status-haiku',
    source: 'repo',
    projectId: project.id,
    path: '/dev/Dashboard/.claude/skills/status-haiku/SKILL.md',
    description: null,
    dashboard: {
      label: 'Status haiku',
      scope: 'project',
      icon: 'feather',
      inputs: [
        {
          name: 'subject',
          label: 'Subject',
          type: 'string',
          required: false,
          default: 'this dashboard',
        },
      ],
      result: 'json',
      schema: FIXTURE,
    },
  };
  const plain: Skill = {
    ...haiku,
    id: 'global:plain',
    name: 'plain',
    source: 'global',
    dashboard: null,
  };
  // #120: the same skill, writing its answer to the file the daemon names.
  const fileHaiku: Skill = {
    ...haiku,
    id: 'repo:chrischaps/dashboard:file-haiku',
    name: 'file-haiku',
    dashboard: { ...haiku.dashboard!, resultFile: true },
  };

  /**
   * An app whose claude prints `stdout`; it records each call. `act` runs as claude, given the
   * `result-file=` path from the prompt (null when there is none), to write what a skill would.
   */
  const setup = (
    stdout: string,
    exitCode = 0,
    gate?: Promise<void>,
    act?: (resultFile: string | null) => void,
  ) => {
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'project.upserted', project });
    store.publish({ kind: 'skills.synced', upserted: [haiku, plain, fileHaiku], removed: [] });
    const resultsDir = mkdtempSync(join(tmpdir(), 'signal-runs-'));
    const calls: { args: readonly string[]; cwd?: string; input?: string }[] = [];
    let settle!: () => void;
    const settled = new Promise<void>((r) => (settle = r));
    const claude: Claude = async (args, opts) => {
      calls.push({ args, cwd: opts?.cwd, input: opts?.input });
      if (gate) await gate;
      act?.(/ result-file=(\S+)$/.exec(args[1] ?? '')?.[1] ?? null);
      setTimeout(settle, 0);
      return { stdout, stderr: exitCode ? 'boom' : '', exitCode };
    };
    const app = createApp(config, { store, claude, resultsDir });
    const post = (body: unknown, token: string | null = config.token) =>
      app.request(at, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { 'x-signal-token': token } : {}),
        },
        body: JSON.stringify(body),
      });
    const ended = async (id: string) => {
      await settled;
      // A file-backed run reads its file after claude returns (#120): wait for the run's end.
      for (let i = 0; i < 200 && store.run(id)!.status === 'running'; i++)
        await new Promise((r) => setTimeout(r, 10));
      return store.run(id)!;
    };
    /** What is left in the results folder once removal has had a second to land (#120). */
    const leftover = async () => {
      for (let i = 0; i < 100 && readdirSync(resultsDir).length > 0; i++)
        await new Promise((r) => setTimeout(r, 10));
      return readdirSync(resultsDir);
    };
    return { post, calls, ended, resultsDir, leftover };
  };

  it('needs the token', async () => {
    const { post, calls } = setup('{}');
    expect((await post({ skillId: haiku.id }, null)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('runs claude -p with the schema, in the project, and stores the checked result', async () => {
    const { post, calls, ended } = setup(
      JSON.stringify({ type: 'result', is_error: false, structured_output: GOOD, result: '' }),
    );
    const res = await post({
      skillId: haiku.id,
      inputs: { subject: 'skill panels' },
      model: 'haiku',
    });
    expect(res.status).toBe(202);
    const { run } = (await res.json()) as { run: Run };
    expect(run).toMatchObject({ kind: 'skill', status: 'running', skillId: haiku.id });
    expect(run.projectId).toBe(project.id);

    const done = await ended(run.id);
    expect(done.status).toBe('done');
    expect(done.result).toEqual(GOOD);
    expect(done.endedAt).not.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.cwd).toBe(project.path);
    expect(calls[0]!.input).toBe('');
    expect(calls[0]!.args).toEqual([
      '-p',
      '/status-haiku subject="skill panels"',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(forClaude(SCHEMA)),
      '--model',
      'haiku',
    ]);
  });

  it('hands back the run already going instead of starting a second (#98)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const out = JSON.stringify({ type: 'result', structured_output: GOOD, result: '' });
    const { post, calls, ended } = setup(out, 0, gate);
    const first = await post({ skillId: haiku.id });
    expect(first.status).toBe(202);
    const { run } = (await first.json()) as { run: Run };

    const again = await post({ skillId: haiku.id, inputs: { subject: 'another' } });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ run: { id: run.id }, resumed: true });
    expect(calls).toHaveLength(1);

    release();
    expect((await ended(run.id)).status).toBe('done');
    // Once it has ended, the next click is a new run.
    const third = await post({ skillId: haiku.id });
    expect(third.status).toBe(202);
    expect(((await third.json()) as { run: Run }).run.id).not.toBe(run.id);
  });

  it('hands claude the schema without the $schema URI its validator refuses', () => {
    expect(forClaude({ $schema: 'x', $id: 'y', type: 'object' })).toEqual({ type: 'object' });
    expect(JSON.stringify(forClaude(SCHEMA))).not.toContain('2020-12');
  });

  it('fails a result that breaks the schema, keeping what came back and why', async () => {
    const wrong = { ...GOOD, lines: GOOD.lines.slice(0, 2) };
    const { post, ended } = setup(JSON.stringify({ result: JSON.stringify(wrong) }));
    const { run } = (await (await post({ skillId: haiku.id })).json()) as { run: Run };
    const end = await ended(run.id);
    expect(end.status).toBe('failed');
    expect(end.result as SkillRunInvalid).toEqual({
      error: 'the result does not match its schema',
      problems: ['$.lines: has 2 items, fewer than 3'],
      value: wrong,
    });
  });

  // The shape `claude -p` 2.1.312 printed when it denied the probe's script (#90, 2026-10-29).
  const deniedEnvelope = (result: string) =>
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result,
      permission_denials: [
        {
          tool_name: 'Bash',
          tool_use_id: 'toolu_01EWRasfWWvVSAJM1mbPNBag',
          tool_input: {
            command:
              'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\chris\\.claude\\skills\\sweep\\scripts\\inventory.ps1" -Json',
            description: 'Run the inventory',
          },
        },
        { tool_name: 'Write', tool_input: { file_path: 'C:\\tmp\\plan.json', content: '{}' } },
      ],
    });

  it('fails a run that had a tool denied, even when the answer fits the schema', async () => {
    // What #90 saw: the inventory was denied and the model answered anyway.
    const { post, ended } = setup(deniedEnvelope(JSON.stringify(GOOD)));
    const { run } = (await (await post({ skillId: haiku.id })).json()) as { run: Run };
    const end = await ended(run.id);
    expect(end.status).toBe('failed');
    expect(isSkillRunDenied(end.result)).toBe(true);
    const denied = end.result as SkillRunDenied;
    expect(denied.error).toBe(
      "the agent tried 2 things this skill isn't allowed to do, so the run stopped",
    );
    expect(denied.denials).toEqual([
      {
        tool: 'Bash',
        input:
          'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\chris\\.claude\\skills\\sweep\\scripts\\inventory.ps1" -Json',
      },
      { tool: 'Write', input: 'C:\\tmp\\plan.json' },
    ]);
    expect(denied.said).toBeNull();
  });

  it('keeps what the skill said about a denial', async () => {
    const said = 'INVENTORY DID NOT RUN: every attempt needed permission approval.';
    const { post, ended } = setup(deniedEnvelope(said));
    const { run } = (await (await post({ skillId: haiku.id })).json()) as { run: Run };
    const end = await ended(run.id);
    expect(end).toMatchObject({ status: 'failed', result: { said } });
    expect((end.result as SkillRunDenied).error).toMatch(/^the agent tried 2 things/);
  });

  it('passes a run whose denials list is empty', async () => {
    const { post, ended } = setup(
      JSON.stringify({ is_error: false, structured_output: GOOD, permission_denials: [] }),
    );
    const { run } = (await (await post({ skillId: haiku.id })).json()) as { run: Run };
    expect(await ended(run.id)).toMatchObject({ status: 'done', result: GOOD });
  });

  it("fails with claude's own error", async () => {
    const { post, ended } = setup('', 1);
    const { run } = (await (await post({ skillId: haiku.id })).json()) as { run: Run };
    expect(await ended(run.id)).toMatchObject({ status: 'failed', result: { error: 'boom' } });
  });

  it('refuses what it cannot run, before spawning anything', async () => {
    const { post, calls } = setup('{}');
    expect((await post({ skillId: 'global:nope' })).status).toBe(404);
    expect((await post({ skillId: plain.id })).status).toBe(400);
    expect((await post({ skillId: haiku.id, model: 'haiku; rm' })).status).toBe(400);
    expect((await post({ skillId: haiku.id, inputs: { other: 1 } })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  // #120: a sweep plan read back by claude took 10 minutes; written to a file, it takes none.
  describe('a result from a file', () => {
    const said = (result: string) => JSON.stringify({ type: 'result', is_error: false, result });

    it('reads the file the daemon named, checks it and stores it, then removes its folder', async () => {
      let named: string | null = null;
      const { post, calls, ended, resultsDir, leftover } = setup(
        said('Wrote it.'),
        0,
        undefined,
        (p) => {
          named = p;
          writeFileSync(p!, String.fromCharCode(0xfeff) + JSON.stringify(GOOD));
        },
      );
      const { run } = (await (await post({ skillId: fileHaiku.id })).json()) as { run: Run };
      const done = await ended(run.id);
      expect(done).toMatchObject({ status: 'done', result: GOOD });

      // The path is one the daemon chose, in a folder of its own under its results dir.
      expect(named).toMatch(/[\\/]result\.json$/);
      expect(join(named!, '..', '..')).toBe(resultsDir);
      const prompt = calls[0]!.args[1]!;
      expect(prompt).toBe(`/file-haiku subject="this dashboard" result-file=${named}`);
      // No schema for claude: it answers in a sentence, not with the result.
      expect(calls[0]!.args).not.toContain('--json-schema');
      expect(await leftover()).toEqual([]);
    });

    it('fails when the skill wrote no file, keeping what it said', async () => {
      const { post, ended, leftover } = setup(said('The inventory failed.'));
      const { run } = (await (await post({ skillId: fileHaiku.id })).json()) as { run: Run };
      expect(await ended(run.id)).toMatchObject({
        status: 'failed',
        result: { error: 'the skill wrote no result file. It said: The inventory failed.' },
      });
      expect(await leftover()).toEqual([]);
    });

    it('fails a file that is not JSON, or breaks the schema', async () => {
      const notJson = setup(said('Done.'), 0, undefined, (p) => writeFileSync(p!, '{"title":'));
      const a = (await (await notJson.post({ skillId: fileHaiku.id })).json()) as { run: Run };
      expect(await notJson.ended(a.run.id)).toMatchObject({
        status: 'failed',
        result: { error: 'the result file is not JSON. It said: Done.' },
      });

      const wrong = { ...GOOD, mood: 'grumpy' };
      const bad = setup(said('Done.'), 0, undefined, (p) =>
        writeFileSync(p!, JSON.stringify(wrong)),
      );
      const b = (await (await bad.post({ skillId: fileHaiku.id })).json()) as { run: Run };
      const end = await bad.ended(b.run.id);
      expect(end.status).toBe('failed');
      expect(end.result as SkillRunInvalid).toMatchObject({
        error: 'the result does not match its schema',
        value: wrong,
      });
    });

    it('fails a run that had a tool denied, though the file is good (#90)', async () => {
      const { post, ended } = setup(deniedEnvelope('Wrote it.'), 0, undefined, (p) =>
        writeFileSync(p!, JSON.stringify(GOOD)),
      );
      const { run } = (await (await post({ skillId: fileHaiku.id })).json()) as { run: Run };
      const end = await ended(run.id);
      expect(end.status).toBe('failed');
      expect(isSkillRunDenied(end.result)).toBe(true);
    });

    it("reads nothing outside the run's folder", async () => {
      const root = mkdtempSync(join(tmpdir(), 'signal-runs-'));
      const dir = join(root, 'run');
      mkdirSync(dir);
      const elsewhere = join(root, 'secret.json');
      writeFileSync(elsewhere, JSON.stringify(GOOD));

      expect(await readResultFile(dir, elsewhere)).toEqual({
        ok: false,
        error: "the result file is outside the run's folder",
      });
      expect(await readResultFile(dir, join(dir, '..', 'secret.json'))).toMatchObject({
        ok: false,
      });
      expect(await readResultFile(dir, dir)).toMatchObject({ ok: false });
      expect(await readResultFile(dir, join(dir, 'result.json'))).toEqual({
        ok: false,
        error: 'the skill wrote no result file',
      });

      // A link in the folder that points out of it. A junction, which Windows makes without
      // admin or Developer Mode (a file symlink needs one); elsewhere it's a directory link.
      const link = join(dir, 'result.json');
      symlinkSync(root, link, 'junction');
      expect(await readResultFile(dir, link)).toEqual({
        ok: false,
        error: "the result file resolves outside the run's folder",
      });
    });
  });
});
