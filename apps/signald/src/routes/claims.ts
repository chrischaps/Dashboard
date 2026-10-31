import type { Context } from 'hono';
import {
  CLAIM_CHECK_PATH,
  CLAIM_TTL_MS,
  RELEASE_CLAIM_PATH,
  claimAge,
  issueKey,
  type ClaimCheck,
  type ClaimWork,
  type Project,
  type ReleaseClaimAnswer,
  type ReleaseClaimRefusal,
  type Snapshot,
} from '@signal/shared';
import { claimStyle, localRemote, readHolder, type Runner } from '../collectors/claims.js';
import type { RunResult } from '../run.js';
import type { RouteDeps, RouteModule } from './index.js';

/**
 * Releasing one stale claim from its Board card (#209).
 *
 *   GET  /api/claims/check?projectId=&n=   `ClaimCheck`: the claim as origin has it now, its
 *                                          holder and age, whether Signal may release it, and
 *                                          any work on `issue-<n>` or an open PR the next agent
 *                                          should continue from. The card's confirm reads it.
 *   POST /api/claims/release               `{ projectId, n, sha? }` → `ReleaseClaimAnswer`:
 *                                          deletes `claim/issue-<n>` on origin.
 *
 * CLAUDE.md lets anyone but the holder clear a claim only when it guards nothing: its issue is
 * closed, or it's past the 24 hours a claim lasts. So the release re-reads the claim from origin
 * at the click, refuses (409) one that is neither, and leases the delete on the tip it read
 * (`--force-with-lease`), as `issue.sh release` does: a holder who renews, or an agent who
 * steals, in between keeps the claim. A claim already gone from origin is answered as released.
 * Only `claim-branch` repos: an `issue-branch` repo's claim is its work branch (409).
 *
 * The release is recorded as a run of kind `action`, so it shows in the Stream, and comments on
 * the issue (who held it, for how long, where its work is) so the next agent finds the trail.
 * Nothing goes through a shell: git and gh with argument arrays, through `deps.claims.runner`.
 */
export const claimRoutes: RouteModule = (api, deps) => {
  api.get(CLAIM_CHECK_PATH.replace(/^\/api/, ''), deps.requireToken, async (c) => {
    const target = parseTarget(c.req.query('projectId'), c.req.query('n'), deps, true);
    if ('status' in target) return c.json({ error: target.error }, target.status);
    const read = await inspect(target.project, target.n, deps);
    if (read.kind === 'failed') return c.json({ error: read.error }, 502);
    if (read.kind === 'gone')
      return c.json({ error: `#${target.n} holds no claim on origin`, gone: true }, 404);
    return c.json<ClaimCheck>(read.check);
  });

  api.post(RELEASE_CLAIM_PATH.replace(/^\/api/, ''), deps.requireToken, (c) => release(c, deps));
};

type Target = { project: Project; n: number } | { status: 400 | 404 | 409; error: string };

/** `rawN` is a number from a POST body, or the digits of a GET's query. */
function parseTarget(projectId: unknown, rawN: unknown, deps: RouteDeps, query = false): Target {
  const n = query && typeof rawN === 'string' && /^\d{1,9}$/.test(rawN) ? Number(rawN) : rawN;
  if (typeof projectId !== 'string' || !Number.isInteger(n) || (n as number) <= 0)
    return { status: 400, error: 'projectId and n, a positive issue number' };
  const project = deps.store.snapshot().projects[projectId];
  if (!project) return { status: 404, error: `no project ${projectId}` };
  if (claimStyle(project) !== 'claim-branch')
    return {
      status: 409,
      error: `${project.name}'s claim is its work branch issue-${n as number}: release it with its own claim tool, so the work isn't lost`,
    };
  if (!project.remote) return { status: 409, error: `${project.name} has no origin` };
  return { project, n: n as number };
}

type Inspected =
  { kind: 'held'; check: ClaimCheck } | { kind: 'gone' } | { kind: 'failed'; error: string };

const said = (r: RunResult) =>
  (r.stderr.trim() || r.stdout.trim() || `exit ${r.exitCode}`).slice(0, 2000);

/** Reads `claim/issue-<n>` and `issue-<n>` from origin, the holder, and any work to keep. */
async function inspect(project: Project, n: number, deps: RouteDeps): Promise<Inspected> {
  const { runner, now } = deps.claims;
  const claimRef = `refs/heads/claim/issue-${n}`;
  const workRef = `refs/heads/issue-${n}`;
  const listed = await call(runner, 'git', [
    '-C',
    project.path,
    'ls-remote',
    'origin',
    claimRef,
    workRef,
  ]);
  if (listed.exitCode !== 0) return { kind: 'failed', error: `origin: ${said(listed)}` };
  const tips = new Map<string, string>();
  for (const line of listed.stdout.split(/\r?\n/)) {
    const m = /^([0-9a-f]{7,64})\s+(\S+)$/.exec(line.trim());
    if (m) tips.set(m[2]!, m[1]!);
  }
  const sha = tips.get(claimRef);
  if (!sha) return { kind: 'gone' };

  const holder = await readHolder(project, { n, sha }, runner, 'claim-branch');
  if (holder === 'released') return { kind: 'gone' };
  if (holder === null) return { kind: 'failed', error: `couldn't read claim/issue-${n}'s commit` };

  const state = deps.store.snapshot();
  const ageMs = Math.max(0, now() - Date.parse(holder.at));
  const stale = ageMs > CLAIM_TTL_MS;
  const closed = state.issues[issueKey(project.id, n)]?.state === 'closed';
  const releasable = stale || closed;
  const work = await workOf(project, n, tips.has(workRef), state, runner);
  return {
    kind: 'held',
    check: {
      projectId: project.id,
      n,
      sha,
      by: holder.by,
      at: holder.at,
      ageMs,
      stale,
      closed,
      releasable,
      reason: releasable
        ? null
        : `${holder.by}'s claim is ${claimAge(ageMs)} old, under the 24h a claim lasts, and #${n} is open. Only Chris can say it's gone sooner: scripts/issue.sh claim ${n} --steal --override "<reason>"`,
      work,
    },
  };
}

/** `issue-<n>` on origin and the open PRs for #n: what the next agent should continue from. */
async function workOf(
  project: Project,
  n: number,
  hasIssueBranch: boolean,
  state: Snapshot,
  runner: Runner,
): Promise<ClaimWork[]> {
  const prs = Object.values(state.pulls).filter(
    (p) =>
      p.projectId === project.id && p.state === 'open' && (p.issueN === n || p.closes.includes(n)),
  );
  const branches = [
    ...new Set([...(hasIssueBranch ? [`issue-${n}`] : []), ...prs.map((p) => p.headRef)]),
  ];
  return Promise.all(
    branches.map(async (branch) => ({
      branch,
      ahead: await aheadOf(project, branch, runner),
      pr: prs.find((p) => p.headRef === branch)?.n ?? null,
    })),
  );
}

/** Commits on `branch` that origin's default branch (its HEAD) hasn't got; null when unread. */
async function aheadOf(project: Project, branch: string, runner: Runner): Promise<number | null> {
  const folder = localRemote(project.remote);
  const r = folder
    ? await call(runner, 'git', [
        '--git-dir',
        folder,
        'rev-list',
        '--count',
        `HEAD..refs/heads/${branch}`,
        '--',
      ])
    : await call(runner, 'gh', [
        'api',
        `repos/${project.id}/compare/HEAD...${encodeURIComponent(branch)}`,
        '--jq',
        '.ahead_by',
      ]);
  const count = r.exitCode === 0 ? Number(r.stdout.trim()) : NaN;
  return Number.isInteger(count) && count >= 0 ? count : null;
}

async function release(c: Context, deps: RouteDeps) {
  const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const target = parseTarget(body.projectId, body.n, deps);
  if ('status' in target) return c.json({ error: target.error }, target.status);
  const { project, n } = target;
  if (
    body.sha !== undefined &&
    (typeof body.sha !== 'string' || !/^[0-9a-f]{7,64}$/.test(body.sha))
  )
    return c.json({ error: 'sha, if given, is the claim tip the confirm showed' }, 400);

  const { runs } = deps.actions;
  const claimRef = `refs/heads/claim/issue-${n}`;
  const record = (args: string[]) =>
    runs.create({ kind: 'action', args, status: 'running', projectId: project.id, issueN: n });

  const read = await inspect(project, n, deps);
  if (read.kind === 'failed') return c.json({ error: read.error }, 502);
  if (read.kind === 'gone') {
    forget(deps, project.id, n);
    const run = runs.finish(record(['ls-remote', 'origin', claimRef]).id, 'done', {
      already: true,
    });
    return c.json<ReleaseClaimAnswer>({
      run,
      released: false,
      already: true,
      check: null,
      message: `#${n}'s claim was already gone from origin.`,
    });
  }
  const { check } = read;
  if (body.sha !== undefined && body.sha !== check.sha)
    return c.json<ReleaseClaimRefusal>(
      {
        error: `${check.by} renewed or took #${n}'s claim since you looked; nothing was released`,
        check,
      },
      409,
    );
  if (!check.releasable) return c.json<ReleaseClaimRefusal>({ error: check.reason!, check }, 409);

  // Leased on the tip just read: a renew or steal since then makes git refuse the delete.
  const args = ['push', `--force-with-lease=${claimRef}:${check.sha}`, 'origin', `:${claimRef}`];
  const run = record(args);
  const pushed = await call(deps.claims.runner, 'git', ['-C', project.path, ...args]);
  if (pushed.exitCode !== 0) {
    const error = /stale info|rejected|fetch first/i.test(pushed.stderr)
      ? `#${n}'s claim changed on origin as it was released; nothing was released`
      : `git push: ${said(pushed)}`;
    runs.finish(run.id, 'failed', { error, check });
    return c.json<ReleaseClaimRefusal>({ error, check }, /changed/.test(error) ? 409 : 502);
  }

  forget(deps, project.id, n);
  // The trail, as CLAUDE.md asks of a steal; best effort: the claim is gone either way.
  const noted = localRemote(project.remote) ? null : await note(project, check, deps.claims.runner);
  const message = `Released #${n}'s claim, held by ${check.by} for ${claimAge(check.ageMs)}.`;
  const finished = runs.finish(run.id, 'done', { released: true, check, noted });
  return c.json<ReleaseClaimAnswer>({
    run: finished,
    released: true,
    already: false,
    check,
    message,
  });
}

/** The card leaves now, not at the next claims poll, which will agree. */
function forget(deps: RouteDeps, projectId: string, n: number) {
  if (deps.store.snapshot().issues[issueKey(projectId, n)]?.claimedBy)
    deps.store.publish({ kind: 'claim.released', projectId, n });
}

/** A comment on the issue saying what was released and where its work is; drops `claimed`. */
async function note(project: Project, check: ClaimCheck, runner: Runner): Promise<string | null> {
  await call(runner, 'gh', [
    'api',
    '-X',
    'DELETE',
    `repos/${project.id}/issues/${check.n}/labels/claimed`,
  ]);
  const r = await call(runner, 'gh', [
    'issue',
    'comment',
    String(check.n),
    '--repo',
    project.id,
    `--body=${releaseComment(check)}`,
  ]);
  return r.exitCode === 0 ? null : said(r);
}

/** What the issue is told when Signal releases its claim. */
export function releaseComment(check: ClaimCheck): string {
  const why = check.closed ? 'its issue is closed' : `it was ${claimAge(check.ageMs)} old`;
  const work = check.work.map(
    (w) =>
      `\`${w.branch}\`${w.ahead != null ? ` (${w.ahead} commit${w.ahead === 1 ? '' : 's'} not on the default branch)` : ''}${w.pr ? `, PR #${w.pr}` : ''}`,
  );
  return [
    `Released \`${check.by}\`'s claim from Signal: ${why}.`,
    work.length
      ? `Its work is still on origin: ${work.join('; ')}. Whoever claims #${check.n} next should continue from it.`
      : `No \`issue-${check.n}\` branch or open PR was on origin.`,
  ].join(' ');
}

async function call(runner: Runner, file: string, args: string[]): Promise<RunResult> {
  try {
    return await runner(file, args);
  } catch (err) {
    return { stdout: '', stderr: (err as Error).message, exitCode: -1 };
  }
}
