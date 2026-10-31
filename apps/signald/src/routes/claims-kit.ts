import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CLAIMS_KIT_FILES,
  type ClaimsKitCommand,
  type ClaimsKitGap,
  type ClaimsKitStatus,
} from '@signal/shared';
import { findGitBash } from '../git-bash.js';
import { run, type RunResult } from '../run.js';
import type { RouteModule } from './index.js';

/**
 * A repo's claims kit against Signal's (#216).
 *
 *   GET /api/claims-kit?projectId=<owner/repo>   `ClaimsKitStatus`. Token required.
 *
 * The kit is `skills/setup-claims/kit` in the checkout signald runs from (beside the skills it
 * carries, `carried.source`). Only a repo with `scripts/issue.sh` is compared, the same test
 * the claims collector uses; Soba's `tools/claim.py` is its own tool and reads `none`.
 *
 * It compares for presence, not bytes, so a repo's own edits don't keep it `behind`: each of
 * the commands the kit's `issue.sh` dispatches must have a case in the repo's, and the guard
 * and the release-claim workflow must exist. It only reads; the install stays Chris's to run.
 */
export const claimsKitRoutes: RouteModule = (api, { store, requireToken, carried }) => {
  const kit = join(carried.source, 'setup-claims', 'kit');
  const install = join(carried.source, 'setup-claims', 'install.sh');

  api.get('/claims-kit', requireToken, async (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'say which project: ?projectId=<owner/repo>' }, 400);
    const project = store.snapshot().projects[projectId];
    if (!project) return c.json({ error: `no project ${projectId}` }, 404);
    return c.json<ClaimsKitStatus>(
      await claimsKitStatus(projectId, project.path, kit, slashes(install)),
    );
  });
};

/**
 * The repo at `repo` against the kit at `kit`; `install` is install.sh's path, for the commands,
 * and `host` the machine they run on (signald's: the paths in them are its paths).
 */
export async function claimsKitStatus(
  projectId: string,
  repo: string,
  kit: string,
  install: string,
  git: Git = (args) => run('git', args),
  host: Host = thisHost(),
): Promise<ClaimsKitStatus> {
  const none = (kitState: ClaimsKitStatus['kit'], from: string | null = null): ClaimsKitStatus => ({
    projectId,
    kit: kitState,
    from,
    gaps: [],
    command: null,
    commands: [],
    commandNote: null,
  });
  const source = await kitSource(repo, git);
  if (!source) return none('none');
  const ours = await readFile(join(kit, 'scripts', 'issue.sh'), 'utf8').catch(() => null);
  if (ours === null) return none('unknown', source.from);

  const gaps: ClaimsKitGap[] = [];
  const lacking = dispatched(ours).filter((cmd) => !hasCase(source.tool, cmd));
  if (lacking.length) gaps.push({ file: CLAIMS_KIT_FILES.tool, commands: lacking });
  for (const file of [CLAIMS_KIT_FILES.guard, CLAIMS_KIT_FILES.workflow])
    if (!(await source.has(file))) gaps.push({ file, commands: [] });

  if (!gaps.length) return none('current', source.from);
  const onlyWorkflow = gaps.length === 1 && gaps[0]!.file === CLAIMS_KIT_FILES.workflow;
  const { commands, note } = installCommands(install, repo, host);
  return {
    projectId,
    kit: onlyWorkflow ? 'missing-workflow' : 'behind',
    from: source.from,
    gaps,
    command: commands.find((c) => c.runsIn === 'bash')!.command,
    commands,
    commandNote: note,
  };
}

/** The machine an install command is for: its platform, and Git Bash's `bash.exe` there. */
export interface Host {
  platform: NodeJS.Platform;
  /** Null: none found, or not Windows. */
  gitBash: string | null;
}

const thisHost = (): Host => ({ platform: process.platform, gitBash: findGitBash() });

/**
 * `install.sh <repo>`, written for each shell (#224). bash takes both paths with `/`, which
 * Git Bash reads as well as any other. PowerShell and cmd can't run a `.sh`, and a bare `bash`
 * there is WSL's or nothing, so on Windows they call Git Bash's `bash.exe` by its full path:
 * PowerShell through `&` with literal single-quoted paths (no `$` or backtick expands in them),
 * cmd with plain double quotes. Without a Git Bash there is only the bash line, and a note.
 */
export function installCommands(
  install: string,
  repo: string,
  host: Host,
): { commands: ClaimsKitCommand[]; note: string | null } {
  const args = [slashes(install), slashes(repo)];
  const bash: ClaimsKitCommand = {
    runsIn: 'bash',
    command: ['bash', ...args.map(dq)].join(' '),
  };
  if (host.platform !== 'win32') return { commands: [bash], note: null };
  if (!host.gitBash)
    return {
      commands: [bash],
      note:
        "Signal can't find Git Bash here, so this runs only in a shell with bash on the PATH. " +
        'Install Git for Windows (or set CLAUDE_CODE_GIT_BASH_PATH) for a PowerShell or cmd line.',
    };
  const exe = host.gitBash;
  return {
    commands: [
      { runsIn: 'powershell', command: ['&', sq(exe), ...args.map(sq)].join(' ') },
      { runsIn: 'cmd', command: [dq(exe), ...args.map(dq)].join(' ') },
      bash,
    ],
    note: null,
  };
}

/** PowerShell's literal string: nothing inside expands, and a `'` is written twice. */
const sq = (s: string) => `'${s.replaceAll("'", "''")}'`;
const dq = (s: string) => `"${s}"`;

export type Git = (args: readonly string[]) => Promise<RunResult>;

interface KitSource {
  /** `origin/main`, or `working tree`. */
  from: string;
  /** Its `scripts/issue.sh`. */
  tool: string;
  has(file: string): Promise<boolean>;
}

/**
 * Where to read the repo's kit. Origin's default branch, as last fetched, when it carries
 * `scripts/issue.sh`: that is what every fresh worktree starts from, and the only place GitHub
 * runs the release-claim workflow from. A main checkout left behind it would hide the kit
 * (Flint's sat 145 commits behind the very push that vendored it). Otherwise the working tree:
 * a repo with no origin, or one whose install hasn't merged yet. Null: neither has the tool.
 */
async function kitSource(repo: string, git: Git): Promise<KitSource | null> {
  const at = (args: string[]) => git(['-C', repo, ...args]).catch(() => null);
  const head = await at(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  const ref = head?.exitCode === 0 ? head.stdout.trim() : '';
  if (ref) {
    const tool = await at(['show', `${ref}:${CLAIMS_KIT_FILES.tool}`]);
    if (tool?.exitCode === 0)
      return {
        from: ref,
        tool: tool.stdout,
        has: async (file) => (await at(['cat-file', '-e', `${ref}:${file}`]))?.exitCode === 0,
      };
  }
  const tool = await readFile(join(repo, CLAIMS_KIT_FILES.tool), 'utf8').catch(() => null);
  if (tool === null) return null;
  return { from: 'working tree', tool, has: async (file) => existsSync(join(repo, file)) };
}

/**
 * The commands `issue.sh` dispatches: the arms of its top-level `case ${1:-} in … esac`, the
 * last one in the file. `list) cmd_list ;;` gives `list`; `a|b)` gives both.
 */
export function dispatched(script: string): string[] {
  const blocks = [...script.matchAll(/^case \$\{1:-\} in\s*$([\s\S]*?)^esac\b/gm)];
  const body = blocks.at(-1)?.[1] ?? '';
  const out: string[] = [];
  for (const [, arm] of body.matchAll(/^\s*([a-z][\w|-]*)\)/gm))
    for (const name of arm!.split('|')) if (name && !out.includes(name)) out.push(name);
  return out;
}

/** True when `script` has a case arm for `cmd`, alone or among others (`reap|sweep)`). */
function hasCase(script: string, cmd: string): boolean {
  const word = cmd.replace(/[-]/g, '\\-');
  return new RegExp(`^\\s*(?:[\\w-]+\\|)*${word}(?:\\|[\\w-]+)*\\)`, 'm').test(script);
}

const slashes = (p: string) => p.replaceAll('\\', '/');
