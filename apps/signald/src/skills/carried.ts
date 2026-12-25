import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CarriedSkillStatus } from '@signal/shared';

/** Signal's own copies of the skills it carries (#156): `skills/` in this checkout. */
export const CARRIED_SOURCE = fileURLToPath(new URL('../../../../skills', import.meta.url));

/** The eval and its fixtures stay with the repo: never installed, never compared. */
export const isEval = (rel: string) => /^eval([\\/]|$)/.test(rel);

/**
 * An installed copy of a carried skill against Signal's, both folders given whole. Files only the
 * installed copy has don't count. The install routes ask it for the UI, and cleanup on close asks
 * before it runs the copy (#316).
 */
export async function carriedCopy(
  source: string,
  copy: string,
): Promise<Pick<CarriedSkillStatus, 'installed' | 'behind'>> {
  if (!existsSync(copy)) return { installed: 'none', behind: [] };
  if (!existsSync(join(source, 'SKILL.md'))) return { installed: 'unknown', behind: [] };
  const behind = await differing(source, copy);
  return { installed: behind.length ? 'behind' : 'current', behind };
}

/** Each file under `source` (not its eval) that `copy` lacks or holds different bytes for. */
async function differing(source: string, copy: string): Promise<string[]> {
  const files = (await readdir(source, { recursive: true, withFileTypes: true }))
    .filter((d) => d.isFile())
    .map((d) => relative(source, join(d.parentPath, d.name)))
    .filter((rel) => !isEval(rel))
    .sort();
  const out: string[] = [];
  for (const rel of files) {
    const theirs = await readFile(join(copy, rel)).catch(() => null);
    if (!theirs?.equals(await readFile(join(source, rel)))) out.push(rel.replaceAll('\\', '/'));
  }
  return out;
}
