import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SetupStatus, SetupTool } from '@signal/shared';
import { leavesBehind } from './setup';
import { SetupForm } from './SetupPanel';

const status = (over: Partial<SetupStatus> = {}): SetupStatus => ({
  roots: [{ path: '~/dev', exists: false, repos: 0 }],
  suggested: [],
  vault: null,
  presentations: null,
  path: '/home/sam/.signal/config.local.json',
  problems: [],
  ...over,
});
const form = (s: SetupStatus, tools: SetupTool[] | null = []) =>
  renderToStaticMarkup(<SetupForm status={s} tools={tools} onLook={() => {}} />);

describe('Set up Signal', () => {
  it('ticks the folders that are there, and leaves out the one that is not', () => {
    const html = form(status({ suggested: [{ path: '~/code', exists: true, repos: 2 }] }));
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toMatch(/checked=""[^>]*\/><span class="setup-path">~\/code/);
    expect(html).toContain('not there');
    expect(html).toContain('2 repos');
  });

  it('says how to get what is missing, and how to sign in', () => {
    const html = form(status(), [
      { name: 'git', state: 'ok', said: '2.55.0' },
      { name: 'gh', state: 'signed-out', said: '2.95.0' },
      { name: 'claude', state: 'missing', said: null },
    ]);
    expect(html).toContain('your repos and worktrees · 2.55.0');
    expect(html).toContain('gh auth login');
    expect(html).toContain('https://code.claude.com/docs');
    expect(html).toContain('look again');
  });

  it("shows a config file's problem in its own words", () => {
    expect(form(status({ problems: ['config.local.json: roots must be a list'] }))).toContain(
      'config.local.json: roots must be a list',
    );
  });
});

describe('leavesBehind', () => {
  const at = (path: string) => ({ path, exists: true });
  it('offers only what this machine keeps', () => {
    expect(leavesBehind(null)).toBeNull();
    expect(leavesBehind(status())).toBeNull();
    expect(leavesBehind(status({ vault: at('~/Notes') }))).toBe('Vault note');
    expect(leavesBehind(status({ presentations: at('~/Presentations') }))).toBe('presentation');
    expect(
      leavesBehind(status({ vault: at('~/Notes'), presentations: at('~/Presentations') })),
    ).toBe('Vault note + presentation');
  });
});
