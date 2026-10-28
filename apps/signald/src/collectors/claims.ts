import { existsSync } from 'node:fs';
import {
  issueKey,
  type Issue,
  type Project,
  type SignalEvent,
  type Snapshot,
} from '@signal/shared';
import { run, type RunResult } from '../run.js';
import type { Collector } from './collector.js';

/** A claim branch's tip, as `git ls-remote` reports it. */
export interface RemoteClaim {
  n: number;
  sha: string;
}

/** Who holds a claim and since when: the tip commit's message and committer time. */
export interface ClaimHolder {
  by: string;
  at: string;
}

export type Runner = (file: string, args: readonly string[]) => Promise<RunResult>;

export interface ClaimsOptions {
  /** How often repos that use claims are asked. */
  intervalMs?: number;
  /** How often every other repo is asked, to notice the first claim. */
  discoverMs?: number;
  /** Stands in for `run()` in tests. */
  runner?: Runner;
  log?: (message: string) => void;
}

const CLAIM_REF = /^([0-9a-f]{7,64})\s+refs\/heads\/claim\/issue-(\d+)$/;

/**
 * Claims (DESIGN.md §6, #8): agents on The Capitol take an issue by pushing `claim/issue-<n>`
 * to origin. Every 25 s this asks origin which claim branches exist, reads each new tip's
 * holder and time, and brings `issue.claimed_by` / `claimed_at` in line. A claim can vanish
 * between any two calls; that is a release, never an error. It only reads: `ls-remote` and
 * `gh api` change nothing, locally or on GitHub.
 */
export function claimsCollector(options: ClaimsOptions = {}): Collector {
  const runner = options.runner ?? run;
  const log = options.log ?? ((message) => console.log(`claims: ${message}`));
  // §6 asks for 30 s; 25 s leaves room for ls-remote and gh api inside that, at worst.
  const intervalMs = options.intervalMs ?? 25_000;
  const discoverMs = options.discoverMs ?? 10 * 60_000;
  return {
    name: 'claims',
    start(ctx) {
      // Holders by `project#n@sha`: a claim's commit never changes, so it's read once.
      const holders = new Map<string, ClaimHolder>();
      const lastAsked = new Map<string, number>();
      const usesClaims = new Set<string>();
      let polling: Promise<void> | undefined;
      let stopped = false;

      const pollProject = async (project: Project) => {
        const claims = await listClaims(project, runner);
        if (claims === null || stopped) return; // origin unreachable: keep what we know
        if (claims.length > 0) usesClaims.add(project.id);
        const found = new Map<number, ClaimHolder>();
        for (const claim of claims) {
          const cacheKey = `${issueKey(project.id, claim.n)}@${claim.sha}`;
          let holder = holders.get(cacheKey);
          if (!holder) {
            const read = await readHolder(project, claim, runner);
            if (read === 'released') continue;
            if (read === null) {
              // Couldn't read the commit (offline, no access): show the claim, retry next time.
              const known = ctx.snapshot().issues[issueKey(project.id, claim.n)];
              found.set(claim.n, {
                by: known?.claimedBy ?? 'unknown',
                at: known?.claimedAt ?? new Date().toISOString(),
              });
              continue;
            }
            holder = read;
            holders.set(cacheKey, holder);
          }
          found.set(claim.n, holder);
        }
        if (stopped) return;
        const events = diffClaims(ctx.snapshot(), project.id, found, new Date().toISOString());
        if (events.length > 0) ctx.publish(...events);
      };

      const poll = async () => {
        if (polling) return;
        polling = (async () => {
          const now = Date.now();
          const state = ctx.snapshot();
          const due = Object.values(state.projects).filter((p) => {
            if (p.hidden || !p.remote) return false;
            const hot = usesClaims.has(p.id) || looksLikeClaims(p, state);
            const asked = lastAsked.get(p.id);
            return asked === undefined || now - asked >= (hot ? intervalMs : discoverMs) - 1000;
          });
          for (const p of due) lastAsked.set(p.id, now);
          await Promise.all(
            due.map((p) => pollProject(p).catch((err: Error) => log(`${p.id}: ${err.message}`))),
          );
        })().finally(() => (polling = undefined));
        await polling;
      };

      void poll();
      const timer = setInterval(() => void poll(), Math.min(intervalMs, 5_000));
      return async () => {
        stopped = true;
        clearInterval(timer);
        await polling;
      };
    },
  };
}

/**
 * The events that make one project's claims match origin: `claim.taken` for a new or changed
 * holder, `claim.released` for an issue that holds a claim origin no longer has. It touches only
 * the claim fields. An issue the store doesn't know yet (GitHub's collector hasn't read it) gets
 * a stub row first, which the GitHub collector later fills in.
 */
export function diffClaims(
  state: Snapshot,
  projectId: string,
  claims: ReadonlyMap<number, ClaimHolder>,
  at: string,
): SignalEvent[] {
  const events: SignalEvent[] = [];
  for (const [n, holder] of claims) {
    const issue = state.issues[issueKey(projectId, n)];
    if (!issue) events.push({ kind: 'issue.updated', issue: stubIssue(projectId, n, at) });
    if (issue?.claimedBy === holder.by && issue.claimedAt === holder.at) continue;
    events.push({ kind: 'claim.taken', projectId, n, by: holder.by, at: holder.at });
  }
  for (const issue of Object.values(state.issues))
    if (issue.projectId === projectId && issue.claimedBy !== null && !claims.has(issue.n))
      events.push({ kind: 'claim.released', projectId, n: issue.n });
  return events;
}

/** `ls-remote` output → claims. Empty output means there are none, which is fine. */
export function parseLsRemote(stdout: string): RemoteClaim[] {
  const claims: RemoteClaim[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.trim().match(CLAIM_REF);
    if (m) claims.push({ sha: m[1]!, n: Number(m[2]) });
  }
  return claims;
}

/**
 * The holder from a claim commit's message: its `agent: <host>-<time>-<rand>` trailer, as
 * `scripts/issue.sh` writes it under a `claim #N` subject; the subject if there is none.
 */
export function holderFrom(message: string): string {
  const agent = message.match(/^agent:[ \t]*(\S.*?)\s*$/im)?.[1];
  return agent ?? (message.trim().split(/\r?\n/)[0]?.trim() || 'unknown');
}

/** Origin's claim branches, or null when origin couldn't be asked. */
export async function listClaims(project: Project, runner: Runner): Promise<RemoteClaim[] | null> {
  const r = await runner('git', ['-C', project.path, 'ls-remote', 'origin', 'refs/heads/claim/*']);
  return r.exitCode === 0 ? parseLsRemote(r.stdout) : null;
}

/**
 * Who holds a claim: `gh api repos/:r/commits/claim/issue-N` for GitHub, or the commit itself
 * when origin is a folder on this machine. `'released'` when the branch is gone (GitHub's 422),
 * null when it couldn't be read.
 */
export async function readHolder(
  project: Project,
  claim: RemoteClaim,
  runner: Runner,
): Promise<ClaimHolder | 'released' | null> {
  const branch = `claim/issue-${claim.n}`;
  const folder = localRemote(project.remote);
  if (folder) {
    const r = await runner('git', [
      '--git-dir',
      folder,
      'log',
      '-1',
      '--format=%cI%x00%B',
      `refs/heads/${branch}`,
      '--',
    ]);
    if (r.exitCode !== 0) return 'released';
    const [at, message = ''] = r.stdout.split('\0');
    return { by: holderFrom(message), at: new Date(at!.trim()).toISOString() };
  }
  if (!isGitHub(project.remote)) return null;
  const r = await runner('gh', ['api', `repos/${project.id}/commits/${branch}`]);
  if (r.exitCode !== 0) return /HTTP 422/.test(r.stderr) ? 'released' : null;
  try {
    const body = JSON.parse(r.stdout) as {
      commit?: { message?: string; committer?: { date?: string } };
    };
    const at = body.commit?.committer?.date;
    if (!at) return null;
    return { by: holderFrom(body.commit?.message ?? ''), at: new Date(at).toISOString() };
  } catch {
    return null;
  }
}

/** A repo that is set up for claims before any claim has been seen. */
function looksLikeClaims(project: Project, state: Snapshot): boolean {
  return (
    existsSync(`${project.path}/.git/agent-claims`) ||
    existsSync(`${project.path}/scripts/issue.sh`) ||
    Object.values(state.issues).some((i) => i.projectId === project.id && i.claimedBy !== null)
  );
}

function isGitHub(remote: string | null): boolean {
  return remote !== null && /github\.com[:/]/i.test(remote);
}

/** The folder of a `file://` or plain-path remote; null for anything on a network. */
export function localRemote(remote: string | null): string | null {
  if (!remote) return null;
  if (/^file:\/\//i.test(remote))
    return decodeURI(remote.replace(/^file:\/\/(localhost)?/i, '')).replace(/^\/([a-z]:)/i, '$1');
  if (/^([a-z]:)?[\\/]/i.test(remote) || remote.startsWith('.')) return remote;
  return null;
}

function stubIssue(projectId: string, n: number, at: string): Issue {
  return {
    projectId,
    n,
    title: `#${n}`,
    state: 'open',
    labels: [],
    updatedAt: at,
    claimedBy: null,
    claimedAt: null,
  };
}
