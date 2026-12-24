import { describe, expect, it } from 'vitest';
import { LIMITS, claudeLimit, commandName, limitFor, limitText } from './limits.js';

// #331: how long each kind of command may run.

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

describe('limitFor', () => {
  it.each<[string, string[]]>([
    ['git', ['--version']],
    ['git', ['--no-optional-locks', '-C', 'C:/dev/fetch', 'status', '--porcelain']],
    ['git', ['-C', 'C:/dev/Soba', 'ls-remote', 'origin', 'refs/heads/claim/*']],
    ['git', ['-C', 'C:/dev/Soba', 'worktree', 'list', '--porcelain']],
    ['git', ['--git-dir', 'C:/dev/origin.git', 'log', '-1']],
    ['C:\\Program Files\\Git\\cmd\\git.exe', ['rev-parse', 'HEAD']],
    ['gh', ['api', 'graphql', '-i', '-f', 'query=x']],
    ['gh', ['api', '-i', 'repos/a/b/issues']],
    ['gh', ['auth', 'status', '--hostname', 'github.com']],
    ['claude', ['agents', '--json']],
    ['powershell.exe', [...PS, '-Command', 'Get-Process']],
    ['something-new', []],
  ])('%s %j only reads', (file, args) => {
    expect(limitFor(file, args)).toEqual({ ms: LIMITS.read, ends: 'tree' });
  });

  it.each<[string, string[]]>([
    ['git', ['fetch', '--quiet']],
    ['git', ['-C', 'C:/dev/status', 'push', 'origin', ':refs/heads/claim/issue-1']],
    ['git', ['-c', 'user.name=t', 'commit', '-m', 'x']],
    ['git', ['-C', 'C:/dev/Soba', 'worktree', 'add', 'x']],
    ['gh', ['pr', 'merge', '1']],
    ['gh', ['issue', 'create']],
    ['gh', ['api', '-X', 'DELETE', 'repos/a/b/issues/1/labels/claimed']],
    ['gh', ['api', '--method', 'POST', 'repos/a/b/pulls/1/reviews']],
    ['claude', ['--bg', 'work on #1']],
    ['ssh', ['laptop', 'claude --bg']],
    ['bash', ['install.sh', 'C:/dev/Soba']],
    ['powershell.exe', [...PS, '-File', 'C:/skills/other.ps1']],
  ])('%s %j may change something', (file, args) => {
    expect(limitFor(file, args)).toEqual({ ms: LIMITS.change, ends: 'tree' });
  });

  it('gives Sweep its hours', () => {
    const sweep = (script: string) =>
      limitFor('powershell.exe', [...PS, '-File', `C:\\skills\\sweep\\scripts\\${script}`]).ms;
    expect(sweep('inventory.ps1')).toBe(LIMITS.inventory);
    expect(sweep('execute.ps1')).toBe(LIMITS.execute);
    // The slowest inventory measured took 17 minutes (#304).
    expect(LIMITS.inventory).toBeGreaterThanOrEqual(3 * 17 * 60_000);
    expect(LIMITS.execute).toBeGreaterThan(LIMITS.inventory);
  });

  it('never closes a window it opened', () => {
    expect(limitFor('wt.exe', ['-w', 'new']).ends).toBe('nothing');
    expect(limitFor('cmd.exe', ['/d', '/c', 'start']).ends).toBe('nothing');
  });

  it('leaves a skill run to take as long as it needs', () => {
    expect(claudeLimit(['-p', '/sweep', '--output-format', 'json'])).toBeNull();
    expect(claudeLimit(['-p', 'fix it', '--cloud', 'session_1'])).toBe(LIMITS.change);
  });
});

describe('commandName', () => {
  it('names the command and never its other arguments', () => {
    expect(commandName('git', ['-C', 'C:/dev/x', 'ls-remote', 'origin'])).toBe('git ls-remote');
    expect(commandName('C:\\bin\\gh.exe', ['api', 'graphql', '-f', 'q'])).toBe('gh api graphql');
    expect(commandName('claude', ['agents', '--json'])).toBe('claude agents');
    expect(commandName('claude', ['a brief with a secret'])).toBe('claude');
    expect(commandName('powershell.exe', ['-File', 'C:\\s\\execute.ps1', '-Plan'])).toBe(
      'execute.ps1',
    );
  });

  it('says how long in words', () => {
    expect([500, 60_000, 600_000, 3_600_000, 14_400_000].map(limitText)).toEqual([
      '500 ms',
      '60 s',
      '10 min',
      '60 min',
      '4 h',
    ]);
  });
});
