import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import {
  CARRIED_SKILLS,
  isCarriedSkill,
  type CarriedSkillInstalled,
  type CarriedSkillName,
  type CarriedSkillStatus,
  type RequestWorkStatus,
} from '@signal/shared';
import type { RunResult } from '../run.js';
import type { RouteModule } from './index.js';

/** Where carried skills come from and go to. Tests point both at temp folders. */
export interface CarriedSkillDeps {
  /** Signal's own copies: `skills/` in this checkout, one folder per name in `CARRIED_SKILLS`. */
  source: string;
  /** `~/.claude/skills`, where Claude Code (and the skills collector) finds global skills. */
  skillsDir: string;
  /** The system, for tests: Sweep is offered only on Windows. */
  platform?: NodeJS.Platform;
}

/** How long one `gh auth status` answer stands: the pane asks each time it opens. */
const GH_FRESH_MS = 60_000;

/** The eval and its fixtures stay with the repo: never installed, never compared. */
const isEval = (rel: string) => /^eval([\\/]|$)/.test(rel);

/**
 * Installing the skills Signal carries (#156), and the Request Work pane's two questions
 * (#107), the ones the snapshot can't answer.
 *
 *   GET  /api/skills/carried               `CarriedSkillStatus[]`: for each skill on the list,
 *                                          can Signal install it, and is an installed copy
 *                                          behind Signal's. Token required, as skills/doc is.
 *   POST /api/skills/carried/:name/install copies `skills/<name>` to `~/.claude/skills`, once.
 *                                          409 if one is there already, unless the body says
 *                                          `{ "update": true }` and that copy is behind: then
 *                                          the old one moves to `~/.claude/skill-backups/` first.
 *                                          400 for a name not on the list.
 *   GET  /api/request-work/status          `RequestWorkStatus`: is `gh` signed in (the skill
 *                                          reads issues through it), and request-work's line
 *                                          of the above. Token required: it runs `gh` as you.
 *
 * `:name` is looked up in `CARRIED_SKILLS`, exactly, and both folders are built from the entry
 * it matches; nothing the request says reaches a path. The skills collector sees the new folder
 * and the feature that needed it finds the skill there.
 */
export const requestWorkRoutes: RouteModule = (api, { gh, requireToken, carried }) => {
  const platform = carried.platform ?? process.platform;
  let ghCache: { at: number; status: Pick<RequestWorkStatus, 'gh' | 'ghSaid'> } | null = null;

  const ghStatus = async () => {
    if (ghCache && Date.now() - ghCache.at < GH_FRESH_MS) return ghCache.status;
    let out: RunResult;
    try {
      out = await gh(['auth', 'status', '--hostname', 'github.com']);
    } catch (e) {
      out = { stdout: '', stderr: (e as Error).message, exitCode: -1 };
    }
    const said = firstLine(out.stderr) ?? firstLine(out.stdout);
    const status: Pick<RequestWorkStatus, 'gh' | 'ghSaid'> =
      out.exitCode === 0
        ? { gh: 'ok', ghSaid: null }
        : out.exitCode < 0 || /ENOENT|not found|not recognized/i.test(out.stderr)
          ? { gh: 'missing', ghSaid: said }
          : { gh: 'signed-out', ghSaid: said };
    // A missing or signed-out gh is asked again next time: you may have just fixed it.
    ghCache = status.gh === 'ok' ? { at: Date.now(), status } : null;
    return status;
  };

  const source = (name: CarriedSkillName) => join(carried.source, name);
  const target = (name: CarriedSkillName) => join(carried.skillsDir, name);
  const hasSource = (name: CarriedSkillName) => existsSync(join(source(name), 'SKILL.md'));

  /** The installed copy against Signal's. Files only the installed copy has don't count. */
  const installed = async (
    name: CarriedSkillName,
  ): Promise<Pick<CarriedSkillStatus, 'installed' | 'behind'>> => {
    if (!existsSync(target(name))) return { installed: 'none', behind: [] };
    if (!hasSource(name)) return { installed: 'unknown', behind: [] };
    const behind = await differing(source(name), target(name));
    return { installed: behind.length ? 'behind' : 'current', behind };
  };

  const statusOf = async (name: CarriedSkillName): Promise<CarriedSkillStatus> => ({
    name,
    installable: hasSource(name) && !existsSync(target(name)),
    ...(await installed(name)),
  });

  api.get('/skills/carried', requireToken, async (c) =>
    c.json<CarriedSkillStatus[]>(
      // Sweep is written in PowerShell for Windows; elsewhere it isn't offered.
      await Promise.all(
        CARRIED_SKILLS.filter((n) => n !== 'sweep' || platform === 'win32').map(statusOf),
      ),
    ),
  );

  api.get('/request-work/status', requireToken, async (c) => {
    const { installable, installed, behind } = await statusOf('request-work');
    return c.json<RequestWorkStatus>({ ...(await ghStatus()), installable, installed, behind });
  });

  api.post('/skills/carried/:name/install', async (c) => {
    const name = c.req.param('name');
    if (!isCarriedSkill(name))
      return c.json({ error: `Signal installs only ${CARRIED_SKILLS.join(', ')}` }, 400);
    if (!hasSource(name))
      return c.json({ error: `this Signal has no skills/${name} to copy` }, 404);
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { update?: unknown };
    const from = source(name);
    const to = target(name);
    let keptAt: string | null = null;
    if (existsSync(to)) {
      if (body.update !== true) return c.json({ error: `${to} is already there` }, 409);
      if ((await installed(name)).installed !== 'behind')
        return c.json({ error: `${to} is already the same as Signal's` }, 409);
      // Kept, not deleted: it may carry an edit of yours. Beside skills/, so it isn't a skill.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      keptAt = join(dirname(carried.skillsDir), 'skill-backups', `${name}-${stamp}`);
      try {
        await mkdir(dirname(keptAt), { recursive: true });
        await rename(to, keptAt);
      } catch (e) {
        return c.json({ error: `couldn't move the old copy aside: ${(e as Error).message}` }, 500);
      }
    }
    try {
      await cp(from, to, {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: (src) => !isEval(relative(from, src)),
      });
    } catch (e) {
      return c.json({ error: `the copy failed: ${(e as Error).message}` }, 500);
    }
    return c.json<CarriedSkillInstalled>(
      { path: slashes(to), keptAt: keptAt && slashes(keptAt) },
      201,
    );
  });
};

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
    if (!theirs?.equals(await readFile(join(source, rel)))) out.push(slashes(rel));
  }
  return out;
}

const slashes = (p: string) => p.replaceAll('\\', '/');

const firstLine = (s: string): string | null =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 200) ?? null;
