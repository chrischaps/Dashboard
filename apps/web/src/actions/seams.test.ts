import { afterEach, describe, expect, it } from 'vitest';
import { emptySnapshot, type Skill } from '@signal/shared';
import { JsonPanel } from './JsonPanel';
import {
  COMMAND_SOURCES,
  LaunchSlot,
  SessionActionsSlot,
  SKILL_PANELS,
  commandsFor,
  openLaunch,
  skillPanelFor,
  useLaunchStore,
  type CommandContext,
} from './seams';
import { dockFor, skillGist, skillGlyph } from './skills/model';
import { ISSUE_ACTIONS } from '../routes/project/focus/actions';

const skill = (over: Partial<Skill> & Pick<Skill, 'id' | 'name' | 'source'>): Skill => ({
  projectId: null,
  path: `/skills/${over.name}/SKILL.md`,
  description: null,
  dashboard: null,
  ...over,
});

// Chris's skills as the registry found them on 2026-10-28, abridged.
const SKILLS: Record<string, Skill> = Object.fromEntries(
  [
    skill({
      id: 'global:sweep',
      name: 'sweep',
      source: 'global',
      description: 'Find stale work and what it costs (idle sessions, worktrees). Use when…',
      dashboard: {
        label: 'Sweep',
        scope: 'global',
        icon: 'broom',
        inputs: [],
        result: 'json',
        schema: '/skills/sweep/result.schema.json',
      },
    }),
    skill({
      id: 'repo:chrischaps/TheCapitol:next-issue',
      name: 'next-issue',
      source: 'repo',
      projectId: 'chrischaps/TheCapitol',
    }),
    skill({ id: 'plugin:engineering:debug', name: 'engineering:debug', source: 'plugin' }),
  ].map((s) => [s.id, s]),
);

const ctx = (projectId: string | null): CommandContext => ({
  state: { ...emptySnapshot(), skills: SKILLS },
  projectId,
  navigate: () => {},
});

afterEach(() => useLaunchStore.getState().close());

describe('the command registry (#25 reads it)', () => {
  it('lists #24 skill commands for where the bar opened', () => {
    expect(COMMAND_SOURCES.length).toBeGreaterThan(0);
    // #25's navigation verbs are listed too; this test is about the skills.
    const skillIds = (c: CommandContext) =>
      commandsFor(c)
        .map((x) => x.id)
        .filter((id) => id.startsWith('skill:'));
    const field = skillIds(ctx(null));
    const capitol = skillIds(ctx('chrischaps/TheCapitol'));
    expect(field).toEqual(['skill:global:sweep', 'skill:plugin:engineering:debug']);
    expect(commandsFor(ctx(null)).map((c) => c.id)).toContain('launch:agent');
    expect(capitol).toContain('skill:repo:chrischaps/TheCapitol:next-issue');
    expect(commandsFor(ctx('chrischaps/Dashboard')).map((c) => c.id)).not.toContain(
      'skill:repo:chrischaps/TheCapitol:next-issue',
    );
  });

  it('opens the launch form with the skill picked', () => {
    const sweep = commandsFor(ctx(null)).find((c) => c.id === 'skill:global:sweep');
    expect(sweep!.pending).toBeUndefined();
    sweep!.run(ctx(null));
    expect(useLaunchStore.getState().request).toEqual({
      projectId: null,
      issues: [],
      skillId: 'global:sweep',
      from: 'command',
    });
  });

  it('merges sources in order', () => {
    const a = () => [{ id: 'a', label: 'A', group: 'go' as const, run: () => {} }];
    const b = () => [{ id: 'b', label: 'B', group: 'go' as const, run: () => {} }];
    expect(commandsFor(ctx(null), [a, b]).map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('the launch slot (#22 fills it)', () => {
  it('opens with a request and closes', () => {
    expect(typeof LaunchSlot).toBe('function');
    openLaunch({ projectId: 'me/a', issues: [7, 3], skillId: null, from: 'issues' });
    expect(useLaunchStore.getState().request?.issues).toEqual([7, 3]);
    useLaunchStore.getState().close();
    expect(useLaunchStore.getState().request).toBeNull();
  });

  it("is what Issue focus's Send an agent opens", () => {
    const send = ISSUE_ACTIONS.find((a) => a.key === 'send-agent')!;
    send.run!({ projectId: 'me/a', issue: 12, detail: null });
    expect(useLaunchStore.getState().request).toEqual({
      projectId: 'me/a',
      issues: [12],
      skillId: null,
      from: 'focus',
    });
    expect(send.pending).toBe('');
  });
});

describe('the other slots', () => {
  it('names the session actions slot (#23)', () => {
    expect(typeof SessionActionsSlot).toBe('function');
  });

  it('falls back to the JSON panel for a skill without one (#26)', () => {
    // #26 registers its test skill's panel, #28 sweep's, and #108 request-work's.
    expect(Object.keys(SKILL_PANELS)).toEqual(['status-haiku', 'sweep', 'request-work']);
    expect(skillPanelFor('engineering:debug')).toBe(JsonPanel);
    expect(skillPanelFor(null)).toBe(JsonPanel);
    // A name that happens to be an Object property isn't a panel.
    expect(skillPanelFor('constructor')).toBe(JsonPanel);
    const Mine = () => null;
    expect(skillPanelFor('sweep', { sweep: Mine })).toBe(Mine);
  });
});

describe('the dock model', () => {
  it('puts dashboard, global and repo skills on buttons, plugins behind more', () => {
    const field = dockFor(SKILLS, null);
    expect(field.featured.map((s) => s.name)).toEqual(['sweep']);
    expect(field.more.map((s) => s.name)).toEqual(['engineering:debug']);
    const capitol = dockFor(SKILLS, 'chrischaps/TheCapitol');
    expect(capitol.featured.map((s) => s.name)).toEqual(['sweep', 'next-issue']);
  });

  it('draws an icon word as a glyph, else a monogram', () => {
    expect(skillGlyph(SKILLS['global:sweep']!)).toEqual({ glyph: '⌫', monogram: false });
    expect(skillGlyph(SKILLS['plugin:engineering:debug']!)).toEqual({
      glyph: 'D',
      monogram: true,
    });
  });

  it('keeps the first sentence of a description', () => {
    expect(skillGist(SKILLS['global:sweep']!)).toBe(
      'Find stale work and what it costs (idle sessions, worktrees).',
    );
  });
});
