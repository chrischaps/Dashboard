import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CARRIED_SKILLS,
  carriedSkillCommand,
  carriedSkillInstallPath,
  isCarriedSkill,
  type CarriedSkillName,
  type CarriedSkillStatus,
  type Skill,
} from '@signal/shared';
import { ISSUE_ACTIONS } from '../../routes/project/focus/actions';
import { CarriedSkillNote, SkillBehind, SkillMissing } from './InstallSkill';

const status = (over: Partial<CarriedSkillStatus> = {}): Omit<CarriedSkillStatus, 'name'> => ({
  installable: true,
  installed: 'none',
  behind: [],
  ...over,
});

const missing = (name: CarriedSkillName, st: Omit<CarriedSkillStatus, 'name'> | null) =>
  renderToStaticMarkup(<SkillMissing name={name} status={st} onInstalled={() => {}} />);

// #156: each feature that runs a skill Signal carries says so where it finds it missing.
describe('a skill Signal carries, not installed', () => {
  it.each(CARRIED_SKILLS)('%s: says so, and offers the one-click install', (name) => {
    const html = missing(name, status());
    expect(html).toContain(`The ${name} skill isn’t installed`);
    expect(html).toContain(`Signal carries a copy in skills/${name}`);
    expect(html).toContain('install to ~/.claude/skills');
  });

  it('where Signal has no copy: the command to run in a checkout instead', () => {
    const html = missing('sweep', status({ installable: false }));
    expect(html).not.toContain('install to ~/.claude/skills');
    expect(html).toContain('Copy skills/sweep from chrischaps/Dashboard');
    expect(html).toContain(carriedSkillCommand('sweep'));
    expect(carriedSkillCommand('sweep')).toBe('cp -r skills/sweep ~/.claude/skills/sweep');
  });

  it('copied, and not in the registry yet: a moment, not a missing skill', () => {
    const html = missing('sweep', status({ installable: false, installed: 'current' }));
    expect(html).not.toContain('isn’t installed');
    expect(html).toContain('Signal finds it in a moment');
  });

  it('behind: names the files and offers the update, never forces it', () => {
    const html = renderToStaticMarkup(
      <SkillBehind
        name="decision-memo"
        status={status({ installed: 'behind', behind: ['SKILL.md', 'scripts/post.mjs'] })}
        onInstalled={() => {}}
      />,
    );
    expect(html).toContain('The installed decision-memo skill is behind Signal’s');
    expect(html).toContain('2 files differ');
    expect(html).toContain('scripts/post.mjs');
    expect(html).toContain('update from Signal’s copy');
  });

  it('says nothing until signald answers, and nothing for a repo copy', () => {
    expect(renderToStaticMarkup(<CarriedSkillNote name="sweep" skill={null} />)).toBe('');
    const repo: Pick<Skill, 'id' | 'source'> = { id: 'repo:x:sweep', source: 'repo' };
    expect(renderToStaticMarkup(<CarriedSkillNote name="sweep" skill={repo} />)).toBe('');
  });
});

describe('the list, and only the list', () => {
  it('installs by name from the list, the path built from it', () => {
    expect(carriedSkillInstallPath('decision-memo')).toBe(
      '/api/skills/carried/decision-memo/install',
    );
    expect(isCarriedSkill('sweep')).toBe(true);
    for (const bad of ['setup-claims', '../sweep', 'sweep/', '', 'Sweep', null, 1])
      expect(isCarriedSkill(bad)).toBe(false);
  });

  it('the memo action in Issue focus names the skill it needs', () => {
    const memo = ISSUE_ACTIONS.find((a) => a.key === 'memo')!;
    expect(memo.needs?.name).toBe('decision-memo');
    expect(memo.blocked?.({}, 'p')).toMatch(/decision-memo skill isn’t installed/);
  });
});
