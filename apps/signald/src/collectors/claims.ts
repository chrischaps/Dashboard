import { existsSync } from 'node:fs';
import {
  issueKey,
  type ClaimStyle,
  type Issue,
  type Project,
  type SignalEvent,
  type Snapshot,
} from '@signal/shared';
import { run, type RunResult } from '../run.js';
import type { Collector } from './collector.js';
import { remoteProblem, timeoutProblem } from './problems.js';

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

/** How a repo claims an issue (`@signal/shared`'s `ClaimStyle`): its own claim tool decides. */
export type { ClaimStyle };

const CLAIM_REFS: Record<ClaimStyle, { glob: string; ref: RegExp; branch: (n: number) => string }> =
  {
    'claim-branch': {
      glob: 'refs/heads/claim/*',
      ref: /^([0-9a-f]{7,64})\s+refs\/heads\/claim\/issue-(\d+)$/,
      branch: (n) => `claim/issue-${n}`,
    },
    'issue-branch': {
      glob: 'refs/heads/issue-*',
      ref: /^([0-9a-f]{7,64})\s+refs\/heads\/issue-(\d+)$/,
      branch: (n) => `issue-${n}`,
    },
  };

/** The repo's claim tool says which style it uses: Soba's `tools/claim.py`, else The Capitol's. */
export function claimStyle(project: Pick<Project, 'path' | 'claimStyle'>): ClaimStyle {
  return (
    project.claimStyle ??
    (existsSync(`${project.path}/tools/claim.py`) ? 'issue-branch' : 'claim-branch')
  );
}

/**
 * Claims (DESIGN.md §6, #8): agents take an issue by pushing a branch to origin, in the repo's
 * own `ClaimStyle` (`claim/issue-<n>` on The Capitol, `issue-<n>` on Soba). Every 25 s this asks origin which claim branches exist, reads each new tip's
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

      /**
       * Polls one project; returns the failed `ls-remote`, or null when origin answered. A read
       * of a holder that never came back (#331) is returned too, and the project's other new
       * claims aren't asked about until the next poll.
       */
      const pollProject = async (project: Project): Promise<RunResult | null> => {
        const style = claimStyle(project);
        let failed: RunResult | null = null;
        let late: RunResult | null = null;
        const hears = (r: RunResult) => {
          if (r.timedOut) late = r;
        };
        const claims = await listClaims(project, runner, style, (r) => (failed = r));
        if (claims === null) return failed; // origin unreachable: keep what we know
        if (stopped) return null;
        if (claims.length > 0) usesClaims.add(project.id);
        const found = new Map<number, ClaimHolder>();
        for (const claim of claims) {
          const cacheKey = `${issueKey(project.id, claim.n)}@${claim.sha}`;
          let holder = holders.get(cacheKey);
          if (!holder) {
            const read = late ? null : await readHolder(project, claim, runner, style, hears);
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
        if (stopped) return null;
        const events = diffClaims(ctx.snapshot(), project.id, found, new Date().toISOString());
        if (events.length > 0) ctx.publish(...events);
        return late;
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
          const failures = await Promise.all(
            due.map((p) =>
              pollProject(p).catch((err: Error) => {
                log(`${p.id}: ${err.message}`);
                return null;
              }),
            ),
          );
          // #31: claims read as well as the best origin this round. With no repo using claims
          // yet, origins are only asked every discoverMs.
          if (due.length > 0 && !stopped) {
            const health = ctx.health('claims', usesClaims.size > 0 ? intervalMs : discoverMs);
            const failed = failures.filter((f) => f !== null);
            if (failed.length < due.length) health.ok();
            else health.fail(remoteProblem(failed[0]!));
            // #331: one that hung is said even when the others answered, and whose it was.
            const at = failures.findIndex((f) => f?.timedOut);
            if (at >= 0 && failed.length < due.length)
              health.fail(timeoutProblem(failures[at]!, due[at]!.id));
          }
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
    if (!issue)
      events.push({ kind: 'issue.updated', issue: stubIssue(projectId, n, at), local: true });
    if (issue?.claimedBy === holder.by && issue.claimedAt === holder.at) continue;
    events.push({ kind: 'claim.taken', projectId, n, by: holder.by, at: holder.at });
  }
  for (const issue of Object.values(state.issues))
    if (issue.projectId === projectId && issue.claimedBy !== null && !claims.has(issue.n))
      events.push({ kind: 'claim.released', projectId, n: issue.n });
  return events;
}

/** `ls-remote` output → claims. Empty output means there are none, which is fine. */
export function parseLsRemote(stdout: string, style: ClaimStyle = 'claim-branch'): RemoteClaim[] {
  const claims: RemoteClaim[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.trim().match(CLAIM_REFS[style].ref);
    if (m) claims.push({ sha: m[1]!, n: Number(m[2]) });
  }
  return claims;
}

/**
 * The holder from a claim commit's message: its `agent: <host>-<time>-<rand>` trailer, as
 * `scripts/issue.sh` writes it under a `claim #N` subject; the machine in `tools/claim.py`'s
 * "Claim #N from <machine> at <time>"; else the subject.
 */
export function holderFrom(message: string): string {
  const agent = message.match(/^agent:[ \t]*(\S.*?)\s*$/im)?.[1];
  return (
    agent ?? claimPyMachine(message) ?? (message.trim().split(/\r?\n/)[0]?.trim() || 'unknown')
  );
}

/** The machine in a `tools/claim.py` claim commit's subject; null for any other message. */
function claimPyMachine(message: string): string | null {
  return message.match(/^Claim #\d+ from (\S+) at \S+/)?.[1] ?? null;
}

/**
 * The machine and time from `tools/claim.py`'s claim comment, the latest if there are several:
 * "Claimed on <date> by an agent on `<machine>`, on branch `issue-<n>`. …".
 */
export function holderFromComments(
  comments: readonly { body?: string; created_at?: string }[],
): ClaimHolder | null {
  for (const c of [...comments].reverse()) {
    const machine = c.body?.match(/^Claimed on .*? by an agent on `([^`]+)`/)?.[1];
    if (machine && c.created_at) return { by: machine, at: new Date(c.created_at).toISOString() };
  }
  return null;
}

/** Origin's claim branches, or null when origin couldn't be asked. */
export async function listClaims(
  project: Project,
  runner: Runner,
  style: ClaimStyle = 'claim-branch',
  /** Hears the failed `ls-remote`, for what the screen should say (#31). */
  onFail?: (result: RunResult) => void,
): Promise<RemoteClaim[] | null> {
  const r = await runner('git', [
    '-C',
    project.path,
    'ls-remote',
    'origin',
    CLAIM_REFS[style].glob,
  ]);
  if (r.exitCode === 0) return parseLsRemote(r.stdout, style);
  onFail?.(r);
  return null;
}

/**
 * Who holds a claim: `gh api repos/:r/commits/<branch>` for GitHub, or the commit itself
 * when origin is a folder on this machine. `'released'` when the branch is gone (GitHub's 422),
 * null when it couldn't be read. Once work is pushed over an `issue-branch` claim's commit, only
 * the issue's claim comment still names the holder, so that is read instead.
 */
export async function readHolder(
  project: Project,
  claim: RemoteClaim,
  runner: Runner,
  style: ClaimStyle = 'claim-branch',
  /** Hears a read that failed, before `null` is returned for it. */
  onFail?: (result: RunResult) => void,
): Promise<ClaimHolder | 'released' | null> {
  const branch = CLAIM_REFS[style].branch(claim.n);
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
    if (r.timedOut) {
      onFail?.(r);
      return null;
    }
    if (r.exitCode !== 0) return 'released';
    const [at, message = ''] = r.stdout.split('\0');
    return { by: holderFrom(message), at: new Date(at!.trim()).toISOString() };
  }
  if (!isGitHub(project.remote)) return null;
  const r = await runner('gh', ['api', `repos/${project.id}/commits/${branch}`]);
  if (r.exitCode !== 0) {
    if (/HTTP 422/.test(r.stderr)) return 'released';
    onFail?.(r);
    return null;
  }
  try {
    const body = JSON.parse(r.stdout) as {
      commit?: { message?: string; committer?: { date?: string } };
    };
    const at = body.commit?.committer?.date;
    if (!at) return null;
    const message = body.commit?.message ?? '';
    if (style === 'issue-branch' && !claimPyMachine(message)) {
      const commented = await claimComment(project, claim.n, runner);
      return commented ?? { by: 'unknown', at: new Date(at).toISOString() };
    }
    return { by: holderFrom(message), at: new Date(at).toISOString() };
  } catch {
    return null;
  }
}

/** The issue's latest claim comment, for an `issue-branch` claim with work pushed over it. */
async function claimComment(
  project: Project,
  n: number,
  runner: Runner,
): Promise<ClaimHolder | null> {
  const r = await runner('gh', ['api', `repos/${project.id}/issues/${n}/comments?per_page=100`]);
  if (r.exitCode !== 0) return null;
  try {
    return holderFromComments(JSON.parse(r.stdout) as { body?: string; created_at?: string }[]);
  } catch {
    return null;
  }
}

/** A repo that is set up for claims before any claim has been seen. */
function looksLikeClaims(project: Project, state: Snapshot): boolean {
  return (
    existsSync(`${project.path}/.git/agent-claims`) ||
    existsSync(`${project.path}/scripts/issue.sh`) ||
    existsSync(`${project.path}/tools/claim.py`) ||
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
