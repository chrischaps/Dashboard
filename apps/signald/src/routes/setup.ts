import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type {
  KeptFolder,
  RootFolder,
  SetupBody,
  SetupError,
  SetupField,
  SetupStatus,
  SetupTool,
} from '@signal/shared';
import { expandRoot, guessRoots, loadRegistryConfig, writeSettings } from '../registry/config.js';
import { run, type RunResult } from '../run.js';
import type { RouteModule } from './index.js';

/** Runs a program for its version. Tests pass a fake. */
export interface SetupDeps {
  run?: (file: string, args: string[]) => Promise<RunResult>;
  /** Whose `~` it is, for tests. */
  userHome?: string;
}

/**
 * Setting Signal up on this machine. The remote gate refuses the POST, so a phone can't point
 * Signal at other folders.
 *
 *   GET  /api/setup         `SetupStatus`: the folders in force, and the likely ones not used yet.
 *                           Token required: it names folders.
 *   GET  /api/setup/tools   `SetupTool[]`: git, gh (and its sign-in) and claude. Token required.
 *   POST /api/setup         `SetupBody` → `SetupStatus`: writes this machine's config.local.json
 *                           and rescans. 400 with the field for a folder that isn't there; 409
 *                           when the file can't be used, and then it's left alone.
 */
export const setupRoutes: RouteModule = (api, { config, registry, requireToken, setup }) => {
  const spawn = setup?.run ?? ((file, args) => run(file, args));
  const home = setup?.userHome;

  const status = (): SetupStatus => {
    const { config: now, problems } = loadRegistryConfig(config.home, config.sharedConfigPath);
    const scanned = new Set(now.roots.map((r) => folderKey(r, home)));
    return {
      roots: now.roots.map((r) => rootFolder(r, home)),
      suggested: guessRoots(home)
        .filter((r) => !scanned.has(folderKey(r, home)))
        .map((r) => rootFolder(r, home))
        .filter((r) => r.repos > 0),
      vault: kept(now.vault, home),
      presentations: kept(now.presentations, home),
      path: join(config.home, 'config.local.json').replaceAll('\\', '/'),
      problems,
    };
  };

  api.get('/setup', requireToken, (c) => c.json<SetupStatus>(status()));

  api.get('/setup/tools', requireToken, async (c) => {
    const [git, gh, claude] = await Promise.all([
      version(spawn, 'git'),
      version(spawn, 'gh'),
      version(spawn, 'claude'),
    ]);
    if (gh.state === 'ok') {
      const auth = await spawn('gh', ['auth', 'status', '--hostname', 'github.com']);
      if (auth.exitCode !== 0) gh.state = 'signed-out';
    }
    return c.json<SetupTool[]>([git, gh, claude]);
  });

  api.post('/setup', async (c) => {
    const body = (await c.req.json().catch(() => null)) as SetupBody | null;
    const refuse = (error: string, field?: SetupField) =>
      c.json<SetupError>({ error, ...(field ? { field } : {}) }, 400);
    if (!body || typeof body !== 'object') return refuse('the body must be a JSON object');

    const settings: SetupBody = {};
    if (body.roots !== undefined) {
      if (!Array.isArray(body.roots) || !body.roots.every((r) => typeof r === 'string'))
        return refuse('roots must be a list of folders', 'roots');
      const roots = [...new Map(body.roots.map((r) => [folderKey(r, home), r.trim()])).values()];
      if (roots.length === 0) return refuse('Choose at least one folder.', 'roots');
      for (const root of roots) {
        const wrong = notAFolder(root, home);
        if (wrong) return refuse(wrong, 'roots');
      }
      settings.roots = roots;
    }
    for (const field of ['vault', 'presentations'] as const) {
      const value = body[field];
      if (value === undefined) continue;
      if (value !== null && typeof value !== 'string')
        return refuse(`${field} must be a folder, or null`, field);
      const path = value?.trim() || null;
      const wrong = path && notAFolder(path, home);
      if (wrong) return refuse(wrong, field);
      if (field === 'presentations' && path && !/(^|[\\/])Presentations[\\/]?$/i.test(path))
        return refuse(
          'Name the folder Presentations: that is how Signal knows a link to one.',
          field,
        );
      settings[field] = path;
    }

    const written = writeSettings(config.home, settings);
    if (!written.ok) return c.json<SetupError>({ error: written.error }, 409);
    registry?.reload();
    return c.json<SetupStatus>(status());
  });
};

/** One spelling per folder, so `~/dev` and `/home/me/dev/` are the same one. */
const folderKey = (path: string, home?: string): string => {
  const full = expandRoot(path.trim(), home).replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'linux' ? full : full.toLowerCase();
};

function rootFolder(path: string, home?: string): RootFolder {
  const dir = expandRoot(path, home);
  try {
    const repos = readdirSync(dir, { withFileTypes: true }).filter(
      (e) => e.isDirectory() && existsSync(join(dir, e.name, '.git')),
    ).length;
    return { path, exists: true, repos };
  } catch {
    return { path, exists: false, repos: 0 };
  }
}

const kept = (path: string | null, home?: string): KeptFolder | null =>
  path === null ? null : { path, exists: existsSync(expandRoot(path, home)) };

/** Why a path can't be used, or null when it's a folder. */
function notAFolder(path: string, home?: string): string | null {
  if (!/^~([\\/]|$)/.test(path) && !isAbsolute(path))
    return `Write the whole path, or start it with ~/ : ${path || '(empty)'}`;
  const found = statSync(expandRoot(path, home), { throwIfNoEntry: false });
  if (!found) return `There is no folder at ${path}`;
  return found.isDirectory() ? null : `${path} is a file, not a folder`;
}

async function version(
  spawn: NonNullable<SetupDeps['run']>,
  name: SetupTool['name'],
): Promise<SetupTool> {
  const out = await spawn(name, ['--version']);
  if (out.exitCode !== 0) return { name, state: 'missing', said: null };
  return { name, state: 'ok', said: /\d+(\.\d+)+/.exec(out.stdout)?.[0] ?? null };
}
