import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { Project, Worktree } from '@signal/shared';
import { run, type RunResult } from '../run.js';
import { expandRoot, type ProjectConfig, type RegistryConfig } from './config.js';

/** One entry of `git worktree list --porcelain`. */
export interface PorcelainWorktree {
  path: string;
  head: string | null;
  /** `master`, not `refs/heads/master`; null when detached. */
  branch: string | null;
  bare: boolean;
  /** Its folder is gone but git still has its metadata (`git worktree prune` clears it). */
  prunable: boolean;
}

/** What one pass over the roots found. */
export interface RegistryScan {
  projects: Project[];
  worktrees: Worktree[];
  /** Folders under a root that weren't listed, and things in the config that matched nothing. */
  notes: string[];
  /**
   * #331: the folders git never answered for, and the first such command. What's missing from
   * this scan may only be missing because of them, so nothing should be removed for it.
   */
  unread?: { paths: string[]; result: RunResult };
}

/** How many git processes run at once. */
const PARALLEL = 8;

/**
 * Finds every repo in the roots' direct children and groups worktrees under the repo that owns
 * them. Grouping asks git (`worktree list --porcelain`, whose first entry is always the main
 * worktree), never the folder name: `TheCapitol-410` belongs to TheCapitol because git says so.
 * Only reads: it runs `git worktree list`, `git config --get` and `git symbolic-ref`.
 */
export async function scanRegistry(config: RegistryConfig, home?: string): Promise<RegistryScan> {
  const notes: string[] = [];
  const roots = config.roots.map((root) => expandRoot(root, home));

  // Main checkouts (a `.git` folder) first, then linked worktrees (a `.git` file) whose repo
  // might live outside the roots.
  const mains: string[] = [];
  const linked: string[] = [];
  for (const root of roots) {
    for (const child of listDirs(root)) {
      const kind = gitKind(`${root}/${child}`);
      if (kind === 'dir') mains.push(`${root}/${child}`);
      else if (kind === 'file') linked.push(`${root}/${child}`);
    }
  }

  const groups = new Map<string, PorcelainWorktree[]>();
  const covered = new Set<string>();
  let unread: RegistryScan['unread'];
  const late = (path: string, result: RunResult) => {
    unread ??= { paths: [], result };
    unread.paths.push(path);
  };
  const group = async (dir: string) => {
    if (covered.has(key(dir))) return;
    // Every lane has waited out a limit: git hangs everywhere, so the rest aren't asked.
    if (unread && unread.paths.length >= PARALLEL) return late(dir, unread.result);
    const result = await run('git', ['-C', dir, 'worktree', 'list', '--porcelain']);
    if (result.timedOut) return late(dir, result);
    if (result.exitCode !== 0) {
      notes.push(`${dir}: git worktree list failed (${firstLine(result.stderr)})`);
      return;
    }
    const entries = parsePorcelain(result.stdout);
    const main = entries[0];
    if (!main || main.bare) {
      notes.push(`${dir}: a bare repo, skipped`);
      return;
    }
    if (groups.has(key(main.path))) return;
    groups.set(key(main.path), entries);
    for (const entry of entries) covered.add(key(entry.path));
  };
  await pool(mains, group);
  await pool(linked, group);

  const read = await pool([...groups.values()], async (entries) => {
    const main = entries[0]!;
    if (unread && unread.paths.length >= PARALLEL) return void late(main.path, unread.result);
    const [remote, originHead] = await Promise.all([
      run('git', ['-C', main.path, 'config', '--get', 'remote.origin.url']),
      run('git', ['-C', main.path, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    ]);
    // Without its remote a repo goes by its folder's name: a project that isn't there.
    const hung = [remote, originHead].find((r) => r.timedOut);
    if (hung) return void late(main.path, hung);
    return {
      entries,
      remote: remote.exitCode === 0 ? remote.stdout.trim() || null : null,
      // `origin/main` → `main`; a repo without a remote counts its main checkout's branch.
      defaultBranch:
        originHead.exitCode === 0 ? originHead.stdout.trim().replace(/^[^/]+\//, '') : main.branch,
    };
  });

  const found = read.filter((clone) => clone !== undefined);

  // One project per remote: two clones of the same repo, under any folder names, are one
  // project. A repo with no remote is known by its folder.
  const byId = new Map<string, { remote: string | null; clones: typeof found }>();
  for (const clone of found.sort((a, b) => a.entries[0]!.path.localeCompare(b.entries[0]!.path))) {
    const folder = basename(clone.entries[0]!.path);
    const fromRemote = repoId(clone.remote);
    let id = fromRemote ?? folder.toLowerCase();
    if (!fromRemote) for (let n = 2; byId.has(id); n++) id = `${folder.toLowerCase()}-${n}`;
    const project = byId.get(id) ?? { remote: clone.remote, clones: [] };
    project.clones.push(clone);
    byId.set(id, project);
  }

  const projects: Project[] = [];
  const worktrees: Worktree[] = [];
  const byLabel = new Map<string, Project>();
  const configFor = (labels: string[]) => {
    const settings: ProjectConfig = {};
    for (const [repo, value] of Object.entries(config.projects))
      if (labels.includes(repo.toLowerCase())) Object.assign(settings, value);
    return settings;
  };
  for (const [id, { remote, clones }] of byId) {
    const folders = clones.map((c) => basename(c.entries[0]!.path));
    if (clones.length > 1)
      notes.push(`${id} is cloned ${clones.length} times: ${folders.join(', ')}`);
    // Config keyed by folder applies first, so a key on the id wins over it.
    const settings = { ...configFor(folders.map((f) => f.toLowerCase())), ...configFor([id]) };
    const name = settings.name ?? folders[0]!;
    const project: Project = {
      id,
      name,
      path: clones[0]!.entries[0]!.path,
      remote,
      aliases: settings.vaultPrefixes ?? [name],
      hidden: false,
      links: [],
    };
    // #209: Soba's claim is its work branch, so the Board offers no Release there.
    if (existsSync(`${project.path}/tools/claim.py`)) project.claimStyle = 'issue-branch';
    projects.push(project);
    for (const label of [id, name, ...folders]) byLabel.set(label.toLowerCase(), project);

    for (const { entries, defaultBranch } of clones)
      for (const entry of entries) {
        if (entry.prunable) {
          notes.push(`${entry.path}: listed by ${id} but its folder is gone (prunable)`);
          continue;
        }
        worktrees.push({
          path: entry.path,
          projectId: id,
          branch: entry.branch,
          issueN: issueNumber(entry),
          // Dirty and unmerged counts, size and mtime belong to the git and disk collectors.
          dirtyCount: 0,
          unmergedCount: 0,
          onDefault: entry.branch !== null && entry.branch === defaultBranch,
          sizeBytes: null,
          mtime: null,
        });
      }
  }

  for (const label of config.hidden) {
    const project = byLabel.get(label.toLowerCase());
    if (project) project.hidden = true;
    else notes.push(`hidden: "${label}" matches no repo`);
  }
  for (const [a, b] of config.links) {
    const pa = byLabel.get(a.toLowerCase());
    const pb = byLabel.get(b.toLowerCase());
    if (!pa || !pb) {
      notes.push(`links: "${!pa ? a : b}" matches no repo`);
      continue;
    }
    if (!pa.links.includes(pb.id)) pa.links.push(pb.id);
    if (!pb.links.includes(pa.id)) pb.links.push(pa.id);
  }
  for (const repo of Object.keys(config.projects))
    if (!byLabel.has(repo.toLowerCase())) notes.push(`projects: "${repo}" matches no repo`);
  for (const project of projects) project.links.sort();

  return { projects, worktrees, notes, ...(unread ? { unread } : {}) };
}

export function parsePorcelain(stdout: string): PorcelainWorktree[] {
  const entries: PorcelainWorktree[] = [];
  for (const block of stdout.replaceAll('\r\n', '\n').split(/\n\n+/)) {
    const entry: PorcelainWorktree = {
      path: '',
      head: null,
      branch: null,
      bare: false,
      prunable: false,
    };
    for (const line of block.split('\n')) {
      const space = line.indexOf(' ');
      const field = space < 0 ? line : line.slice(0, space);
      const value = space < 0 ? '' : line.slice(space + 1);
      if (field === 'worktree') entry.path = value.replaceAll('\\', '/');
      else if (field === 'HEAD') entry.head = value;
      else if (field === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
      else if (field === 'bare') entry.bare = true;
      else if (field === 'prunable') entry.prunable = true;
    }
    if (entry.path) entries.push(entry);
  }
  return entries;
}

/**
 * The issue a worktree is for: `issue-325` or `issue/325` in the branch; else the issue in a
 * name Signal's launcher made (`signal-804-6951`, below); else a trailing number of up to five
 * digits on the folder (`TheCapitol-410`). Other numbers in a branch, like `m0-3`, aren't
 * issues, and neither is a session worktree's random suffix (`m0-3-store-253489`).
 */
export function issueNumber(entry: Pick<PorcelainWorktree, 'path' | 'branch'>): number | null {
  const fromBranch = entry.branch?.match(/(?:^|\/)issue[-/_]?(\d+)/i);
  if (fromBranch) return Number(fromBranch[1]);
  const folder = basename(entry.path);
  const launched = launchedIssues(folder) ?? launchedIssues(entry.branch ?? '');
  if (launched) return launched.length === 1 ? launched[0]! : null;
  const fromFolder = folder.match(/-(\d{1,5})$/);
  return fromFolder ? Number(fromFolder[1]) : null;
}

/**
 * #310: the issues in a worktree name from `worktreeName()` (actions/launch.ts): `signal-`, the
 * issue numbers, and four random hex digits, the branch with `worktree-` in front. The suffix
 * can be all digits (`signal-804-6951`), which the trailing-number rule read as #6951, so a
 * `signal-` name is read only this way. Null when the name isn't one; empty for a skill's
 * worktree (`signal-sweep-ab12`), which serves no issue.
 */
function launchedIssues(name: string): number[] | null {
  const m = /^(?:worktree-)?signal-(.+)-[0-9a-f]{4}$/i.exec(name);
  if (!m) return null;
  const parts = m[1]!.split('-');
  return parts.every((p) => /^\d+$/.test(p)) ? parts.map(Number) : [];
}

/**
 * A project's id: the `owner/repo` of its remote, lower-cased, whatever the URL's form:
 * `https://github.com/chrischaps/Soba.git` and `git@github.com:chrischaps/Soba` are both
 * `chrischaps/soba`. A remote that's a local path has no owner, so it gives null.
 */
export function repoId(remote: string | null): string | null {
  const path = remote
    ?.trim()
    .match(/^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?[^/]+\/|[^@/\\]+@[^:/\\]+:)(.+)$/i)?.[1];
  const parts = path
    ?.replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean);
  return parts && parts.length >= 2 ? parts.slice(-2).join('/').toLowerCase() : null;
}

/** Paths compare without case on Windows, where `C:/Users` and `c:/users` are one folder. */
export function key(path: string): string {
  const normal = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normal.toLowerCase() : normal;
}

/** The names of a folder's subfolders, or none if it can't be read. */
export function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function gitKind(dir: string): 'dir' | 'file' | null {
  try {
    const stat = statSync(`${dir}/.git`);
    return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : null;
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

async function pool<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, lane));
  return results;
}
