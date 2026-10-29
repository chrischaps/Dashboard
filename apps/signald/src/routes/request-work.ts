import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rename } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import {
  REQUEST_WORK_SKILL,
  type RequestWorkInstalled,
  type RequestWorkStatus,
} from '@signal/shared';
import type { RunResult } from '../run.js';
import type { RouteModule } from './index.js';

/** Where the skill comes from and goes to. Tests point both at temp folders. */
export interface RequestWorkDeps {
  /** Signal's own copy: `skills/request-work` in this checkout. */
  source: string;
  /** `~/.claude/skills`, where Claude Code (and the skills collector) finds global skills. */
  skillsDir: string;
}

/** How long one `gh auth status` answer stands: the pane asks each time it opens. */
const GH_FRESH_MS = 60_000;

/** The eval and its fixtures stay with the repo: never installed, never compared. */
const isEval = (rel: string) => /^eval([\\/]|$)/.test(rel);

/**
 * The Request Work pane's two questions (#107), the ones the snapshot can't answer.
 *
 *   GET  /api/request-work/status    `RequestWorkStatus`: is `gh` signed in (the skill reads
 *                                    issues through it), can Signal install the skill, and is
 *                                    an installed copy behind Signal's (#101).
 *                                    Token required: it runs `gh` as the user.
 *   POST /api/request-work/install   copies `skills/request-work` to `~/.claude/skills`, once.
 *                                    409 if one is there already, unless the body says
 *                                    `{ "update": true }` and that copy is behind: then the
 *                                    old one moves to `~/.claude/skill-backups/` first.
 *
 * Install copies a fixed folder from this checkout to a fixed place; nothing in the request
 * names a path. The skills collector sees the new folder and the pane finds the skill there.
 */
export const requestWorkRoutes: RouteModule = (api, { gh, requireToken, requestWork }) => {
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

  const target = () => join(requestWork.skillsDir, REQUEST_WORK_SKILL);
  const hasSource = () => existsSync(join(requestWork.source, 'SKILL.md'));

  /** The installed copy against Signal's. Files only the installed copy has don't count. */
  const installed = async (): Promise<Pick<RequestWorkStatus, 'installed' | 'behind'>> => {
    if (!existsSync(target())) return { installed: 'none', behind: [] };
    if (!hasSource()) return { installed: 'unknown', behind: [] };
    const behind = await differing(requestWork.source, target());
    return { installed: behind.length ? 'behind' : 'current', behind };
  };

  api.get('/request-work/status', requireToken, async (c) => {
    const status: RequestWorkStatus = {
      ...(await ghStatus()),
      installable: hasSource() && !existsSync(target()),
      ...(await installed()),
    };
    return c.json(status);
  });

  api.post('/request-work/install', async (c) => {
    if (!hasSource())
      return c.json({ error: 'this Signal has no skills/request-work to copy' }, 404);
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { update?: unknown };
    const to = target();
    let keptAt: string | null = null;
    if (existsSync(to)) {
      if (body.update !== true) return c.json({ error: `${to} is already there` }, 409);
      if ((await installed()).installed !== 'behind')
        return c.json({ error: `${to} is already the same as Signal's` }, 409);
      // Kept, not deleted: it may carry an edit of yours. Beside skills/, so it isn't a skill.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      keptAt = join(
        dirname(requestWork.skillsDir),
        'skill-backups',
        `${REQUEST_WORK_SKILL}-${stamp}`,
      );
      try {
        await mkdir(dirname(keptAt), { recursive: true });
        await rename(to, keptAt);
      } catch (e) {
        return c.json({ error: `couldn't move the old copy aside: ${(e as Error).message}` }, 500);
      }
    }
    try {
      await cp(requestWork.source, to, {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: (src) => !isEval(relative(requestWork.source, src)),
      });
    } catch (e) {
      return c.json({ error: `the copy failed: ${(e as Error).message}` }, 500);
    }
    return c.json<RequestWorkInstalled>(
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
