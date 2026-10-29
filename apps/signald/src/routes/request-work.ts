import { existsSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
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

/**
 * The Request Work pane's two questions (#107), the ones the snapshot can't answer.
 *
 *   GET  /api/request-work/status    `RequestWorkStatus`: is `gh` signed in (the skill reads
 *                                    issues through it), and can Signal install the skill.
 *                                    Token required: it runs `gh` as the user.
 *   POST /api/request-work/install   copies `skills/request-work` to `~/.claude/skills`, once.
 *                                    409 if one is there already: an install never overwrites.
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

  api.get('/request-work/status', requireToken, async (c) => {
    const status: RequestWorkStatus = {
      ...(await ghStatus()),
      installable: hasSource() && !existsSync(target()),
    };
    return c.json(status);
  });

  api.post('/request-work/install', async (c) => {
    if (!hasSource())
      return c.json({ error: 'this Signal has no skills/request-work to copy' }, 404);
    const to = target();
    if (existsSync(to)) return c.json({ error: `${to} is already there` }, 409);
    try {
      // The skill and its scripts; the eval and its fixtures stay with the repo.
      await cp(requestWork.source, to, {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: (src) => !/[\\/]eval([\\/]|$)/.test(src.slice(requestWork.source.length)),
      });
    } catch (e) {
      return c.json({ error: `the copy failed: ${(e as Error).message}` }, 500);
    }
    return c.json<RequestWorkInstalled>({ path: to.replaceAll('\\', '/') }, 201);
  });
};

const firstLine = (s: string): string | null =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 200) ?? null;
