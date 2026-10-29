import { describe, expect, it } from 'vitest';
import type { Skill } from './actions.ts';
import { DECISION_MEMO_MARKER, decisionMemoSkill, findMemo } from './decision-memo.ts';

const said = (body: string, createdAt: string) => ({
  body,
  createdAt,
  url: `https://github.com/me/a/issues/7#issuecomment-${createdAt.slice(8, 10)}`,
});

describe('findMemo', () => {
  it('is null when no comment carries the marker', () => {
    expect(findMemo([])).toBeNull();
    expect(findMemo([said('I think grass should stay', '2026-10-01T00:00:00Z')])).toBeNull();
  });

  it('takes the newest marked comment, without its marker, and counts the drafts', () => {
    const memo = findMemo([
      said(`${DECISION_MEMO_MARKER}\n## Decision memo\nfirst`, '2026-10-02T00:00:00Z'),
      said('a reply between', '2026-10-03T00:00:00Z'),
      said(`\n${DECISION_MEMO_MARKER}\r\n## Decision memo\nsecond`, '2026-10-04T00:00:00Z'),
    ]);
    expect(memo).toEqual({
      body: '## Decision memo\nsecond',
      url: 'https://github.com/me/a/issues/7#issuecomment-04',
      createdAt: '2026-10-04T00:00:00Z',
      drafts: 2,
    });
  });

  it("doesn't count a marker quoted further down a reply", () => {
    expect(findMemo([said(`> quoting\n${DECISION_MEMO_MARKER}`, '2026-10-02T00:00:00Z')])).toBe(
      null,
    );
  });
});

describe('decisionMemoSkill', () => {
  const skill = (id: string, source: Skill['source'], projectId: string | null = null) =>
    ({ id, name: id.split(':').at(-1)!, source, projectId }) as Skill;

  it("prefers the project's own copy, then the global one, and never another repo's", () => {
    const skills = {
      a: skill('repo:me/b:decision-memo', 'repo', 'me/b'),
      b: skill('global:decision-memo', 'global'),
      c: skill('repo:me/a:decision-memo', 'repo', 'me/a'),
      d: skill('global:sweep', 'global'),
    };
    expect(decisionMemoSkill(skills, 'me/a')?.id).toBe('repo:me/a:decision-memo');
    expect(decisionMemoSkill(skills, 'me/c')?.id).toBe('global:decision-memo');
    expect(decisionMemoSkill({ a: skills.a }, 'me/c')).toBeNull();
  });
});
