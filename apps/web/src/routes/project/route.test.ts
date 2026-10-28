import type { Snapshot } from '@signal/shared';
import { describe, expect, it } from 'vitest';
import { findProject } from './model';
import { parseIssueParam, parseProjectPath, projectPath, PROJECT_TAB_KEYS } from './route';

describe('projectPath', () => {
  it('keeps the owner/repo slash and always names the tab', () => {
    expect(projectPath('chrischaps/dashboard')).toBe('/p/chrischaps/dashboard/board');
    expect(projectPath('chrischaps/dashboard', 'ci')).toBe('/p/chrischaps/dashboard/ci');
    expect(projectPath('lovelibs', 'vault')).toBe('/p/lovelibs/vault');
  });

  it('encodes each segment', () => {
    expect(projectPath('me/a b#c', 'issues')).toBe('/p/me/a%20b%23c/issues');
  });

  it('carries the focused issue', () => {
    expect(projectPath('me/capitol', 'issues', { issue: 557 })).toBe(
      '/p/me/capitol/issues?issue=557',
    );
    expect(projectPath('me/capitol', 'issues', { issue: null })).toBe('/p/me/capitol/issues');
  });
});

describe('parseProjectPath', () => {
  it('reads owner/repo and the tab', () => {
    expect(parseProjectPath('chrischaps/dashboard/issues')).toEqual({
      projectId: 'chrischaps/dashboard',
      tab: 'issues',
      canonical: true,
    });
  });

  it('reads a one-segment id', () => {
    expect(parseProjectPath('lovelibs/ci')).toEqual({
      projectId: 'lovelibs',
      tab: 'ci',
      canonical: true,
    });
  });

  it('defaults to Board and asks for the canonical URL when the tab is missing', () => {
    expect(parseProjectPath('chrischaps/dashboard')).toEqual({
      projectId: 'chrischaps/dashboard',
      tab: 'board',
      canonical: false,
    });
    expect(parseProjectPath('board')).toEqual({
      projectId: 'board',
      tab: 'board',
      canonical: false,
    });
  });

  it('treats an unknown last segment as part of the id', () => {
    expect(parseProjectPath('me/thing/notatab')?.projectId).toBe('me/thing/notatab');
  });

  it('marks stray slashes as not canonical', () => {
    expect(parseProjectPath('me//capitol/board/')?.canonical).toBe(false);
    expect(parseProjectPath('me//capitol/board/')?.projectId).toBe('me/capitol');
  });

  it('round-trips every tab and awkward ids', () => {
    for (const id of ['chrischaps/dashboard', 'lovelibs', 'me/a b#c', 'me/ünï.code-2']) {
      for (const tab of PROJECT_TAB_KEYS) {
        const splat = projectPath(id, tab).slice('/p/'.length);
        expect(parseProjectPath(splat)).toEqual({ projectId: id, tab, canonical: true });
      }
    }
  });

  it('settles /p/owner/board with what exists', () => {
    const find = (id: string) => (id === 'owner/board' ? id : undefined);
    expect(parseProjectPath('owner/board', find)).toEqual({
      projectId: 'owner/board',
      tab: 'board',
      canonical: false,
    });
    // When both could be meant, the tab reading wins: links always carry a tab.
    expect(parseProjectPath('owner/board', (id) => id)?.projectId).toBe('owner');
  });

  it('settles any spelling of a project on its stored id', () => {
    const find = findProject({ projects: { 'chrischaps/thecapitol': {} } } as unknown as Snapshot);
    expect(parseProjectPath('chrischaps/TheCapitol/issues', find)).toEqual({
      projectId: 'chrischaps/thecapitol',
      tab: 'issues',
      canonical: false,
    });
    expect(parseProjectPath('ChrisChaps/THECAPITOL', find)?.projectId).toBe(
      'chrischaps/thecapitol',
    );
    expect(parseProjectPath('chrischaps/thecapitol/issues', find)?.canonical).toBe(true);
    // Not a project in any case: the spelling stands, and the shell says so.
    expect(parseProjectPath('someone/else/ci', find)).toEqual({
      projectId: 'someone/else',
      tab: 'ci',
      canonical: true,
    });
  });

  it('rejects empty and malformed paths', () => {
    expect(parseProjectPath('')).toBeNull();
    expect(parseProjectPath(undefined)).toBeNull();
    expect(parseProjectPath('/')).toBeNull();
    expect(parseProjectPath('me/%E0%A4%A/board')).toBeNull();
  });
});

describe('parseIssueParam', () => {
  it('takes positive whole numbers only', () => {
    expect(parseIssueParam('557')).toBe(557);
    for (const bad of [null, '', '0', '-3', '1.5', '12abc', '99999999999999999999'])
      expect(parseIssueParam(bad)).toBeNull();
  });
});
