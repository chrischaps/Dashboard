import { readFile } from 'node:fs/promises';
import type { SkillDoc } from '@signal/shared';
import type { RouteModule } from './index.js';

/**
 * The skills registry (#24). The list itself rides the snapshot (`state.skills`); this is the
 * one thing that doesn't: a skill's SKILL.md, for the dock's peek.
 *
 *   GET /api/skills/doc?id=…   `SkillDoc`: the skill and its markdown after the frontmatter;
 *                              404 for an id the registry doesn't hold. The id is a key into
 *                              the registry, never a path, so it can't read anything else.
 *                              Token required: skills can name private repos and paths.
 */
export const skillRoutes: RouteModule = (api, { store, requireToken }) => {
  api.get('/skills/doc', requireToken, async (c) => {
    const id = c.req.query('id');
    if (!id) return c.json({ error: 'id is required' }, 400);
    const skill = store.snapshot().skills[id];
    if (!skill) return c.json({ error: 'no such skill' }, 404);
    let text: string;
    try {
      text = await readFile(skill.path, 'utf8');
    } catch {
      return c.json({ error: 'the SKILL.md is gone' }, 404);
    }
    const body = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');
    return c.json<SkillDoc>({ skill, body });
  });
};
