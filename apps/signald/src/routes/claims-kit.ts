import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CLAIMS_KIT_BRANCH_PREFIX,
  CLAIMS_KIT_FILES,
  CLAIMS_KIT_INSTALL_PATH,
  gapText,
  installSubject,
  type ClaimsKitCommand,
  type ClaimsKitGap,
  type ClaimsKitInstallAnswer,
  type ClaimsKitInstallRefusal,
  type ClaimsKitPending,
  type ClaimsKitStatus,
  type Project,
} from '@signal/shared';
import { findGitBash } from '../git-bash.js';
import { run, type RunResult } from '../run.js';
import type { RouteDeps, RouteModule } from './index.js';

/**
 * A repo's claims kit against Signal's (#216), and the install that brings it up (#225).
 *
 *   GET  /api/claims-kit?projectId=<owner/repo>[&fetch=1]   `ClaimsKitStatus`. Token required.
 *   POST /api/claims-kit/install  { projectId }             `ClaimsKitInstallAnswer`.
 *
 * The kit is `skills/setup-claims/kit` in the checkout signald runs from (beside the skills it
 * carries, `carried.source`). Only a repo with `scripts/issue.sh` is compared, the same test
 * the claims collector uses; Soba's `tools/claim.py` is its own tool and reads `none`.
 *
 * It compares for presence, not bytes, so a repo's own edits don't keep it `behind`: each of
 * the commands the kit's `issue.sh` dispatches must have a case in the repo's, and the guard
 * and the release-claim workflow must exist.
 *
 * #216 left the install to Chris, as a command to copy, so that nothing changed another repo
 * without him. #225 runs it, because the shell was the obstacle and not the review: the install
 * is a confirmed action on the Board, it runs in a throwaway worktree (his checkout's files and
 * branch stay as they are), and its change goes up as a `claims-kit/<time>` branch and a PR he
 * reads and merges. See `installKit`.
 */
export const claimsKitRoutes: RouteModule = (api, deps) => {
  const { store, requireToken, carried } = deps;
  const kit = join(carried.source, 'setup-claims', 'kit');
  const install = join(carried.source, 'setup-claims', 'install.sh');
  const io = kitIO(deps);

  api.get('/claims-kit', requireToken, async (c) => {
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'say which project: ?projectId=<owner/repo>' }, 400);
    const project = store.snapshot().projects[projectId];
    if (!project) return c.json({ error: `no project ${projectId}` }, 404);
    // Best effort: offline, the answer is as of the last fetch, which is what it always was.
    if (c.req.query('fetch') === '1' && project.remote) await fetchOrigin(project.path, io);
    const status = await claimsKitStatus(projectId, project.path, kit, slashes(install));
    return c.json<ClaimsKitStatus>({ ...status, pending: pendingInstall(deps, status) });
  });

  // Two presses, or two tabs, never install into one repo at once.
  const busy = new Set<string>();
  api.post(CLAIMS_KIT_INSTALL_PATH.replace(/^\/api/, ''), async (c) => {
    const body = (await c.req.json().catch(() => null)) as unknown;
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
    const projectId = (body as { projectId?: unknown } | null)?.projectId;
    if (typeof projectId !== 'string' || keys.length !== 1)
      return c.json<ClaimsKitInstallRefusal>(
        {
          error:
            'send { projectId } and nothing else: Signal finds the repo from its registry, never from a path',
        },
        400,
      );
    const project = store.snapshot().projects[projectId];
    if (!project) return c.json<ClaimsKitInstallRefusal>({ error: `no project ${projectId}` }, 404);
    if (!project.remote)
      return c.json<ClaimsKitInstallRefusal>(
        { error: `${project.name} has no origin to open a PR on` },
        409,
      );
    if (busy.has(project.id))
      return c.json<ClaimsKitInstallRefusal>(
        { error: `an install into ${project.name} is running already` },
        409,
      );
    busy.add(project.id);
    try {
      const done = await installKit(project, { kit, install, io, deps });
      return 'error' in done
        ? c.json<ClaimsKitInstallRefusal>(
            { error: done.error, ...(done.pending ? { pending: done.pending } : {}) },
            done.status,
          )
        : c.json<ClaimsKitInstallAnswer>(done);
    } finally {
      busy.delete(project.id);
    }
  });
};

/**
 * How the install reaches git, bash and gh: argument arrays, never a shell (#2). Tests swap any
 * of them, to stub the PR or to stand in a folder for origin.
 */
export interface KitIO {
  /** git; `env` adds to signald's. */
  git: (args: readonly string[], env?: Record<string, string>) => Promise<RunResult>;
  /** `bash <args>`: Git Bash's `bash.exe` by its full path on Windows, never WSL's (#224). */
  bash: (args: readonly string[]) => Promise<RunResult>;
  gh: (args: string[]) => Promise<RunResult>;
  now: () => number;
}

function kitIO(deps: RouteDeps): KitIO {
  const given = deps.claimsKit ?? {};
  return {
    git: given.git ?? ((args, env) => run('git', args, env ? { env } : {})),
    bash:
      given.bash ??
      ((args) => {
        const exe = process.platform === 'win32' ? findGitBash() : 'bash';
        return exe
          ? run(exe, args)
          : Promise.resolve({
              stdout: '',
              stderr:
                "can't find Git Bash: install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH",
              exitCode: -1,
              missing: true,
            });
      }),
    gh: given.gh ?? ((args) => deps.gh(args)),
    now: given.now ?? Date.now,
  };
}

/** An open PR from a `claims-kit/` branch in this repo, while the kit is behind. */
function pendingInstall(deps: RouteDeps, status: ClaimsKitStatus): ClaimsKitPending | null {
  if (status.kit !== 'behind' && status.kit !== 'missing-workflow') return null;
  const pr = Object.values(deps.store.snapshot().pulls)
    .filter(
      (p) =>
        p.projectId === status.projectId &&
        p.state === 'open' &&
        p.headRef.startsWith(CLAIMS_KIT_BRANCH_PREFIX),
    )
    .sort((a, b) => b.n - a.n)[0];
  return pr ? { n: pr.n, url: pr.url, branch: pr.headRef } : null;
}

type Refused = { error: string; status: 409 | 502; pending?: ClaimsKitPending };

/**
 * The install, from fetch to PR. Every step names what failed; whatever happens, the worktree
 * and its local branch are removed, so the checkout is left exactly as it was.
 *
 *  1. `git fetch origin`, then origin's default branch: `origin/HEAD`, or ls-remote's answer.
 *  2. The status again, from what was just fetched: only a kit that is behind is installed,
 *     and not while an install PR is open.
 *  3. `git worktree add -b claims-kit/<time> <signal home>/claims-kit/<repo>-<time>
 *     origin/<base>`, with LFS's smudge skipped: the install touches none of those files.
 *  4. `install.sh <worktree>`, with no options, so the repo's `scripts/issue.conf` stays as it
 *     is (base, land mode, verify differ per repo). It commits nothing itself.
 *  5. `git add -A`, commit (subject from the gaps), push the branch, `gh pr create`.
 */
export async function installKit(
  project: Project,
  { kit, install, io, deps }: { kit: string; install: string; io: KitIO; deps: RouteDeps },
): Promise<ClaimsKitInstallAnswer | Refused> {
  const at = (args: string[], env?: Record<string, string>) =>
    io.git(['-C', project.path, ...args], env).catch(failed);
  const fetched = await fetchOrigin(project.path, io);
  if (fetched.exitCode !== 0) return { error: `git fetch: ${said(fetched)}`, status: 502 };
  const base = await defaultBranch(at);
  if (!base)
    return { error: `couldn't read ${project.name}'s default branch from origin`, status: 502 };

  const status = await claimsKitStatus(project.id, project.path, kit, slashes(install), (args) =>
    io.git(args),
  );
  if (status.kit !== 'behind' && status.kit !== 'missing-workflow')
    return {
      error:
        status.kit === 'current'
          ? `${project.name}'s claims kit is current on ${status.from}: nothing to install`
          : `${project.name} has no claims kit to bring up to date (${status.kit}); install.sh updates a kit, it doesn't choose one`,
      status: 409,
    };
  const pending = pendingInstall(deps, status);
  if (pending)
    return {
      error: `PR #${pending.n} already brings ${project.name}'s claims kit up to date; merge or close it first`,
      status: 409,
      pending,
    };

  const stamp = timeStamp(io.now());
  const branch = `${CLAIMS_KIT_BRANCH_PREFIX}${stamp}`;
  const tree = join(
    deps.config.home,
    'claims-kit',
    `${project.name.replace(/[^\w.-]/g, '-')}-${stamp}`,
  );
  const args = ['claims-kit', 'install', project.id, branch];
  const record = deps.actions.runs.create({
    kind: 'action',
    args,
    status: 'running',
    projectId: project.id,
  });
  const fail = (error: string): Refused => {
    deps.actions.runs.finish(record.id, 'failed', { error, branch });
    return { error, status: 502 };
  };

  const added = await at(
    ['worktree', 'add', '--quiet', '--no-track', '-b', branch, tree, `origin/${base}`],
    { GIT_LFS_SKIP_SMUDGE: '1' },
  );
  if (added.exitCode !== 0) {
    await at(['branch', '-D', branch]);
    return fail(`git worktree add: ${said(added)}`);
  }
  try {
    const ran = await io.bash([slashes(install), slashes(tree)]).catch(failed);
    if (ran.exitCode !== 0) return fail(`install.sh: ${said(ran)}`);
    const inTree = (more: string[]) => io.git(['-C', tree, ...more]).catch(failed);
    await inTree(['add', '-A']);
    const listed = await inTree(['diff', '--cached', '--name-only']);
    const changed = listed.stdout.split(/\r?\n/).filter(Boolean);
    if (!changed.length) return fail('install.sh ran and changed nothing; check again');

    const subject = installSubject(status.gaps);
    const committed = await inTree(['commit', '--quiet', '-m', subject, '-m', commitBody(status)]);
    if (committed.exitCode !== 0) return fail(`git commit: ${said(committed)}`);
    const pushed = await inTree(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`]);
    if (pushed.exitCode !== 0) return fail(`git push: ${said(pushed)}`);

    const opened = await io
      .gh([
        'pr',
        'create',
        '--repo',
        project.id,
        '--base',
        base,
        '--head',
        branch,
        '--title',
        subject,
        '--body',
        prBody(status, changed),
      ])
      .catch(failed);
    const url = opened.exitCode === 0 ? /https:\/\/\S+\/pull\/\d+/.exec(opened.stdout)?.[0] : null;
    const pr = url ? { n: Number(url.split('/').at(-1)), url } : null;
    const message = pr
      ? `Opened PR #${pr.n} with ${changed.length} file${changed.length === 1 ? '' : 's'} from install.sh. Review it and merge; the note goes once origin has it.`
      : `Pushed ${branch}, but couldn't open its PR (${said(opened)}). Open it by hand.`;
    const finished = deps.actions.runs.finish(record.id, 'done', { branch, base, changed, pr });
    return { run: finished, branch, base, changed, pr, message };
  } finally {
    // The branch lives on origin now, or nowhere; the checkout keeps neither.
    await at(['worktree', 'remove', '--force', tree]);
    await at(['branch', '-D', branch]);
  }
}

/**
 * `git fetch origin` in the checkout, and `origin/HEAD` set when it never was, so the status
 * reads origin's default branch rather than a working tree that may never pull. Neither touches
 * the checkout's files or branch: they move remote-tracking refs only.
 */
async function fetchOrigin(repo: string, io: KitIO): Promise<RunResult> {
  const at = (args: string[]) => io.git(['-C', repo, ...args]).catch(failed);
  const fetched = await at(['fetch', '--quiet', 'origin']);
  if (
    fetched.exitCode === 0 &&
    (await at(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])).exitCode !== 0
  )
    await at(['remote', 'set-head', 'origin', '--auto']);
  return fetched;
}

/** `main`, from `origin/HEAD`, or from origin itself when the checkout never set it. */
async function defaultBranch(at: (args: string[]) => Promise<RunResult>): Promise<string | null> {
  const head = await at(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  if (head.exitCode === 0 && head.stdout.trim().startsWith('origin/'))
    return head.stdout.trim().slice('origin/'.length);
  const listed = await at(['ls-remote', '--symref', 'origin', 'HEAD']);
  return /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(listed.stdout)?.[1] ?? null;
}

const failed = (err: unknown): RunResult => ({
  stdout: '',
  stderr: (err as Error).message,
  exitCode: -1,
});

const said = (r: RunResult) =>
  (r.stderr.trim() || r.stdout.trim() || `exit ${r.exitCode}`).slice(0, 2000);

/** `20261031-174502`, UTC: unique per second, and sorts. */
const timeStamp = (ms: number) =>
  new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function commitBody(status: ClaimsKitStatus): string {
  return [
    `From Signal's Board: this repo's copy of the claims kit, on ${status.from}, lacked ${status.gaps.map(gapText).join('; ')}.`,
    'install.sh ran with no options, so scripts/issue.conf is kept as it was.',
  ].join('\n\n');
}

function prBody(status: ClaimsKitStatus, changed: string[]): string {
  return [
    `Signal's Board said this repo's claims kit is behind the kit in \`skills/setup-claims\` (chrischaps/Dashboard), and **Install…** was pressed there.`,
    '',
    `What \`${status.from}\` lacked:`,
    ...status.gaps.map((g) => `- ${gapText(g)}`),
    '',
    '`install.sh` ran in a fresh worktree off the default branch, with no options, so `scripts/issue.conf` (base, land mode, verify) is kept as it was. It also refreshes the hooks in `.claude/settings.json` and the "Claiming issues" section of `CLAUDE.md` (between its markers), and adds the `next-issue` and `close-epic` skills where the repo has none of its own. Changed:',
    ...changed.map((f) => `- \`${f}\``),
    '',
    'Review the diff and merge it when it reads right. Once origin has it, the Board note goes away.',
    '',
    '🤖 Opened by Signal (#225)',
  ].join('\n');
}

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
    pending: null,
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
    pending: null,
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
