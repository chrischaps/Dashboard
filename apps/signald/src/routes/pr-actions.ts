import type { Context } from 'hono';
import {
  MAX_REVIEW_TEXT,
  PR_VERBS,
  checkDrafts,
  handoffBrief,
  handoffRoute,
  heldAfterMerge,
  isCiRequest,
  isCommitSha,
  isFailing,
  isMergeMethod,
  mergeBlock,
  mergeFacts,
  pullKey,
  pullSession,
  reviewPayload,
  skipComment,
  skippableChecks,
  type HeldClaim,
  type MergePolicy,
  type PrActionRequest,
  type PrActionResult,
  type PrVerb,
  type Run,
} from '@signal/shared';
import { handOff, toSentReview } from '../actions/handoff.js';
import { launcher, type Launcher } from '../actions/launch.js';
import { budgetDeps } from './launch.js';
import { githubProjects } from '../collectors/github.js';
import type { RunResult } from '../run.js';
import type { RouteDeps, RouteModule } from './index.js';

/**
 * PR actions (#80, DESIGN.md §5 Security): what PR focus does to a pull request, each one `gh`
 * with an argument array, never a shell.
 *
 *   POST /api/pull/:owner/:repo/:n/merge    `{ headSha, body?, method? }` Approve & merge, pinned
 *                                           to the head PR focus showed; `body` is the approval
 *                                           note, posted as a comment first; `method` (#204)
 *                                           merges this one PR another way than the project's;
 *                                           `skipChecks` (#235) merges past failing or running
 *                                           checks, if they're all that stands in the way
 *   POST /api/pull/:owner/:repo/:n/update   update a branch that's behind its base
 *   POST /api/pull/:owner/:repo/:n/ready    a draft becomes ready for review
 *   POST /api/pull/:owner/:repo/:n/close    `{ comment? }` close it, saying why
 *   POST /api/pull/:owner/:repo/:n/comment  `{ body }` one comment
 *   POST /api/pull/:owner/:repo/:n/review   `{ headSha, summary, comments }` (#81) the drafted
 *                                           line comments as one COMMENT review, "Changes
 *                                           requested: …", pinned to `headSha`
 *   POST /api/pull/:owner/:repo/:n/handoff  `{ reviewId, interrupt? }` (#81) that review to the
 *                                           agent (`handoffRoute`, `actions/handoff.ts`)
 *
 * Every one needs the token, acts only on a project Signal polls, and is recorded as a run of
 * kind `action`, so it shows in the Stream. After any of them the PR's cached detail is
 * dropped, so the pane's reload asks GitHub. After a merge or close the repo is read again at
 * once (#228), so the Board's card leaves Review in a second or two, not at the next poll.
 *
 * Merging never releases `claim/issue-<n>`: only the claiming session may (CLAUDE.md). The
 * answer says who still holds it, and which session, so PR focus can say so.
 */
export const prActionRoutes: RouteModule = (api, deps) => {
  // #22's runner, for a review fixer that has to start fresh; made on the first handoff.
  let launch: Launcher | null = null;
  const launcherOf = () =>
    (launch ??= launcher({
      claude: deps.actions.claude,
      runs: deps.actions.runs,
      snapshot: () => deps.store.snapshot(),
      laptop: () => null,
      // #132: a review fixer waits for a slot like any launch; the launch route's drain starts it.
      ...budgetDeps(deps),
    }));
  for (const verb of PR_VERBS)
    api.post(`/pull/:owner/:repo/:n{[0-9]+}/${verb}`, deps.requireToken, (c) =>
      verb === 'review' || verb === 'handoff'
        ? requestChanges(c, verb, deps, launcherOf)
        : act(c, verb, deps),
    );
};

/** The longest comment Signal posts; GitHub's own limit is 65,536. */
const MAX_BODY = 60_000;

async function act(c: Context, verb: PrVerb, deps: RouteDeps) {
  const projectId = `${c.req.param('owner')}/${c.req.param('repo')}`;
  const n = Number(c.req.param('n'));
  if (!githubProjects(deps.store.snapshot()).includes(projectId))
    return c.json({ error: `${projectId} isn't a GitHub project Signal polls` }, 404);

  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as PrActionRequest;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const note = text(body.body);
  const comment = text(body.comment);
  if ([note, comment].some((t) => t && t.length > MAX_BODY))
    return c.json({ error: 'that comment is too long' }, 400);
  if (verb === 'merge' && !isCommitSha(body.headSha))
    return c.json({ error: 'merge needs the head commit PR focus showed, all 40 characters' }, 400);
  if (verb === 'comment' && !note) return c.json({ error: 'the comment is empty' }, 400);
  if (verb === 'merge' && body.method !== undefined && !isMergeMethod(body.method))
    return c.json({ error: 'method is squash, merge or rebase' }, 400);
  if (verb === 'merge' && body.skipChecks !== undefined && typeof body.skipChecks !== 'boolean')
    return c.json({ error: 'skipChecks is true or false' }, 400);

  // #204: one PR may merge another way than the project's (a subtree sync wants a merge commit).
  const project = deps.mergePolicy(projectId);
  const policy =
    verb === 'merge' && isMergeMethod(body.method) ? { ...project, method: body.method } : project;
  const known = deps.store.snapshot().pulls[pullKey(projectId, n)];
  const { runs } = deps.actions;
  const started = performance.now();
  const argv: string[][] = [];
  const gh = async (args: string[], input?: string): Promise<RunResult> => {
    argv.push(args);
    try {
      return await deps.gh(args, input === undefined ? undefined : { input });
    } catch (err) {
      return { stdout: '', stderr: (err as Error).message, exitCode: -1 };
    }
  };
  const record = runs.create({
    kind: 'action',
    args: ghArgs(verb, projectId, n, { policy, headSha: body.headSha, comment }),
    status: 'running',
    projectId,
    issueN: known?.issueN ?? null,
  });

  let noted = false;
  const answer = (
    out: RunResult,
    extra: { message?: string; refused?: boolean; skipped?: string[] } = {},
  ) => {
    const ok = out.exitCode === 0;
    const headMoved = verb === 'merge' && !ok && headMovedIn(out.stderr + out.stdout);
    const result: PrActionResult = {
      verb,
      ok,
      headMoved,
      message: extra.message ?? describe(verb, out, headMoved, policy),
      output: (out.stderr.trim() || out.stdout.trim()).slice(0, 4000),
      exitCode: out.exitCode,
      argv,
      noted,
      claim: verb === 'merge' && ok ? heldClaim(deps, projectId, n) : null,
      ...(extra.skipped?.length ? { skippedChecks: extra.skipped } : {}),
      ms: Math.round(performance.now() - started),
    };
    const finished: Run = runs.finish(record.id, ok ? 'done' : 'failed', result);
    return c.json({ run: finished, ...result }, ok ? 200 : headMoved || extra.refused ? 409 : 502);
  };

  // #235: Merge anyway. Read the PR again, whatever the pane believed: the skip goes through only
  // when checks are all that stands in the way, on the head Chris saw. Any doubt merges nothing.
  let skipped: string[] = [];
  if (verb === 'merge' && body.skipChecks === true) {
    deps.pulls.forget(projectId, n);
    const read = await deps.pulls.get(projectId, n);
    if (!read.ok)
      return answer(
        { stdout: '', stderr: read.error, exitCode: 1 },
        { message: `Couldn't read the PR again, so nothing was merged: ${read.error}` },
      );
    const refuse = (why: string) =>
      answer({ stdout: '', stderr: why, exitCode: 1 }, { refused: true });
    if (read.detail.headSha !== body.headSha)
      return refuse(`Head branch was modified: now ${read.detail.headSha}`);
    const block = mergeBlock(mergeFacts(read.detail));
    if (block && !block.skippable)
      return refuse(`Refused: ${block.beneath ?? block.why} Nothing was merged.`);
    // No block at all means the checks passed since the pane read them: an ordinary merge.
    if (block) skipped = skippableChecks(read.detail.checks).map((ch) => ch.name);
  }
  const skipping = skipped.length > 0;

  let out: RunResult;
  if (verb === 'merge' && note && !skipping) {
    // The approval goes on the record first; a failed note stops the merge rather than lose it.
    // An approval of a head that has since moved mustn't post, so the head is checked first.
    out = await gh(headArgs(projectId, n));
    const head = out.exitCode === 0 ? out.stdout.trim() : null;
    if (head && head !== body.headSha)
      out = { stdout: '', stderr: `Head branch was modified: now ${head}`, exitCode: 1 };
    else {
      out = await gh(ghArgs('comment', projectId, n, { policy }), note);
      noted = out.exitCode === 0;
    }
  } else out = { stdout: '', stderr: '', exitCode: 0 };
  if (out.exitCode === 0)
    out = await gh(
      ghArgs(verb, projectId, n, { policy, headSha: body.headSha, comment }),
      verb === 'comment' ? (note ?? '') : undefined,
    );

  // #235: a skip's comment says "Merged", so it goes up only after the merge did: branch
  // protection can still refuse, and a refused merge must leave nothing false on the PR. The
  // merge can't be taken back, so a comment that fails is said, and the run keeps the names.
  let unposted: string | null = null;
  if (skipping && out.exitCode === 0) {
    const posted = await gh(
      ghArgs('comment', projectId, n, { policy }),
      skipComment(skipped, note),
    );
    noted = posted.exitCode === 0;
    if (!noted)
      unposted = (posted.stderr || posted.stdout).trim() || `gh exited ${posted.exitCode}`;
  }
  deps.pulls.forget(projectId, n);

  const ok = out.exitCode === 0;
  // #228: the Board reads the store, which has the PR open until the repo is read again. A PR
  // merged or closed here asks for that read now (and once more a moment later, as GitHub can
  // still say open just after), rather than leave the card in Review until the next poll.
  if (ok && (verb === 'merge' || verb === 'close')) deps.github?.refresh(projectId, n);
  if (!skipping) return answer(out);
  if (!ok) {
    const said = describe(verb, out, headMovedIn(out.stderr + out.stdout), policy);
    return answer(out, {
      message: ruleRefusedIn(out.stderr + out.stdout)
        ? `${said}\nNothing was merged. Getting past this rule takes a repo admin override, which Signal doesn't use.`
        : said,
    });
  }
  return answer(out, {
    skipped,
    message: `${describe(verb, out, false, policy)} Checks skipped: ${skipped.join(', ')}.${
      unposted ? ` The comment naming them didn't post: ${unposted}` : ''
    }`,
  });
}

/**
 * The gh argv for a verb, the binary left out. `--repo` always names the project, so gh never
 * reads the daemon's own checkout, and with `--repo` `--delete-branch` deletes only the remote
 * branch. A comment's text never rides the argv: it goes in on stdin (`--body-file -`).
 */
export function ghArgs(
  verb: PrVerb,
  projectId: string,
  n: number,
  opts: { policy: MergePolicy; headSha?: unknown; comment?: string | null },
): string[] {
  const pr = [String(n), '--repo', projectId];
  switch (verb) {
    case 'merge':
      if (!isCommitSha(opts.headSha)) throw new Error('merge needs a full head commit');
      return [
        'pr',
        'merge',
        ...pr,
        `--${opts.policy.method}`,
        '--match-head-commit',
        opts.headSha,
        ...(opts.policy.deleteBranch ? ['--delete-branch'] : []),
      ];
    case 'update':
      return ['pr', 'update-branch', ...pr];
    case 'ready':
      return ['pr', 'ready', ...pr];
    case 'close':
      // `--comment=` keeps a comment that starts with `-` a value, never a flag.
      return ['pr', 'close', ...pr, ...(opts.comment ? [`--comment=${opts.comment}`] : [])];
    case 'comment':
      return ['pr', 'comment', ...pr, '--body-file', '-'];
    case 'review':
      // The review (summary, line comments, commit) is JSON on stdin, never on the argv.
      return ['api', '--method', 'POST', `repos/${projectId}/pulls/${n}/reviews`, '--input', '-'];
    case 'handoff':
      throw new Error('handoff runs claude, not gh');
  }
}

/** The PR's head commit right now, one line: checked before an approval note goes up. */
export const headArgs = (projectId: string, n: number): string[] => [
  'pr',
  'view',
  String(n),
  '--repo',
  projectId,
  '--json',
  'headRefOid',
  '--jq',
  '.headRefOid',
];

/**
 * GitHub's words when `--match-head-commit` no longer matches: "Head branch was modified.
 * Review and try the merge again." (mergePullRequest), or, from the REST API, "Head branch
 * was modified" / "sha … does not match".
 */
export const headMovedIn = (text: string): boolean =>
  /head branch was modified|expected head sha|head sha .*(didn'?t|does not) match|sha .* does not match/i.test(
    text,
  );

/**
 * GitHub's (and gh's) words when a repo rule stops a merge: branch protection, a ruleset, a
 * required check or review. Only an admin override gets past those, and Signal doesn't use one.
 */
export const ruleRefusedIn = (text: string): boolean =>
  /base branch policy|branch protection|protected branch|required status check|status checks? (?:is|are) (?:required|expected)|rule violation|approving review/i.test(
    text,
  );

function describe(verb: PrVerb, out: RunResult, headMoved: boolean, policy: MergePolicy) {
  if (headMoved)
    return 'Refused: a commit was pushed after this pane read the PR. Nothing was merged or posted; the pane has reloaded with the new head.';
  const said = (out.exitCode === 0 ? out.stdout || out.stderr : out.stderr || out.stdout).trim();
  if (out.exitCode !== 0) return said || `gh exited ${out.exitCode}`;
  const done: Record<PrVerb, string> = {
    merge: `Merged (${policy.method}).`,
    update: 'Branch updated from its base.',
    ready: 'Marked ready for review.',
    close: 'Closed.',
    comment: 'Comment posted.',
    review: 'Review posted.',
    handoff: 'Handed to the agent.',
  };
  return said ? `${done[verb]} ${said}`.slice(0, 2000) : done[verb];
}

/**
 * The PR's issue, if its claim is still held, and the session holding it. The snapshot still
 * has the PR as open here (the collector hasn't polled since), so it's asked as merged.
 */
function heldClaim(deps: RouteDeps, projectId: string, n: number): HeldClaim | null {
  const snap = deps.store.snapshot();
  const pr = snap.pulls[pullKey(projectId, n)];
  if (!pr) return null;
  const held = heldAfterMerge({ ...pr, state: 'merged' }, snap.issues);
  if (!held) return null;
  const s = pullSession(pr, snap.sessions, snap.worktrees);
  return {
    ...held,
    session: s ? { sessionId: s.sessionId, name: s.name, status: s.status, kind: s.kind } : null,
  };
}

// --- Request changes (#81) -----------------------------------------------------------------

/** A review's own JSON and its line comments: `gh api` reads, no body. */
export const reviewReadArgs = (projectId: string, n: number, id: number): string[][] => [
  ['api', `repos/${projectId}/pulls/${n}/reviews/${id}`],
  // Newest first, so a long PR's first page has this review's; filtered by review in toSentReview.
  ['api', `repos/${projectId}/pulls/${n}/comments?per_page=100&sort=created&direction=desc`],
];

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * `review` posts the drafted line comments as one COMMENT review (GitHub refuses REQUEST_CHANGES
 * on your own PR), pinned to the commit PR focus showed, and answers each comment's link.
 * `handoff` reads that review back from GitHub, so the brief quotes what was actually posted,
 * and gives it to the agent the way `handoffRoute` picks.
 */
async function requestChanges(
  c: Context,
  verb: 'review' | 'handoff',
  deps: RouteDeps,
  launcherOf: () => Launcher,
) {
  const projectId = `${c.req.param('owner')}/${c.req.param('repo')}`;
  const n = Number(c.req.param('n'));
  const snap = deps.store.snapshot();
  if (!githubProjects(snap).includes(projectId))
    return c.json({ error: `${projectId} isn't a GitHub project Signal polls` }, 404);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as PrActionRequest;
  const known = snap.pulls[pullKey(projectId, n)];

  const { runs } = deps.actions;
  const started = performance.now();
  const argv: string[][] = [];
  const gh = async (args: string[], input?: string): Promise<RunResult> => {
    argv.push(args);
    try {
      return await deps.gh(args, input === undefined ? undefined : { input });
    } catch (err) {
      return { stdout: '', stderr: (err as Error).message, exitCode: -1 };
    }
  };
  const said = (r: RunResult) =>
    (r.exitCode === 0 ? r.stdout : r.stderr || r.stdout).trim() || `gh exited ${r.exitCode}`;
  const answer = (record: Run, ok: boolean, message: string, extra: Partial<PrActionResult>) => {
    const result: PrActionResult = {
      verb,
      ok,
      headMoved: false,
      message,
      output: message.slice(0, 4000),
      exitCode: ok ? 0 : 1,
      argv,
      noted: false,
      claim: null,
      ms: Math.round(performance.now() - started),
      ...extra,
    };
    const finished = runs.finish(record.id, ok ? 'done' : 'failed', result);
    return c.json({ run: finished, ...result }, ok ? 200 : 502);
  };

  if (verb === 'review') {
    if (!isCommitSha(body.headSha))
      return c.json(
        { error: 'a review needs the head commit PR focus showed, all 40 characters' },
        400,
      );
    const summary = typeof body.summary === 'string' ? body.summary : '';
    const checked = checkDrafts(body.comments, summary);
    if (!checked.ok) return c.json({ error: checked.error }, 400);
    if (summary.length > MAX_REVIEW_TEXT) return c.json({ error: 'the summary is too long' }, 400);

    const args = ghArgs('review', projectId, n, { policy: deps.mergePolicy(projectId) });
    const record = runs.create({
      kind: 'action',
      args,
      status: 'running',
      projectId,
      issueN: known?.issueN ?? null,
    });
    const posted = await gh(
      args,
      JSON.stringify(reviewPayload(body.headSha, summary, checked.drafts)),
    );
    deps.pulls.forget(projectId, n);
    if (posted.exitCode !== 0)
      return answer(record, false, said(posted), { exitCode: posted.exitCode });
    const json = parse(posted.stdout) as { id?: number } | null;
    const id = typeof json?.id === 'number' ? json.id : null;
    // The review is up; its comments' links are a second read, and the review stands without them.
    const listed = id !== null ? await gh(reviewReadArgs(projectId, n, id)[1]!) : null;
    const review = toSentReview(json, listed?.exitCode === 0 ? parse(listed.stdout) : []);
    const count = review?.comments.length ?? checked.drafts.length;
    return answer(
      record,
      true,
      count === 0
        ? `Review posted, on ${body.headSha.slice(0, 7)}.`
        : `Review posted with ${count} line comment${count === 1 ? '' : 's'}, on ${body.headSha.slice(0, 7)}.`,
      { review },
    );
  }

  // handoff
  if (!Number.isInteger(body.reviewId) || (body.reviewId as number) <= 0)
    return c.json({ error: 'handoff needs the review to hand over (reviewId)' }, 400);
  if (!known) return c.json({ error: `Signal hasn't seen ${projectId}#${n} yet` }, 404);
  const project = snap.projects[projectId]!;
  const [one, all] = reviewReadArgs(projectId, n, body.reviewId as number);
  const read = await gh(one!);
  const listed = read.exitCode === 0 ? await gh(all!) : null;
  const review =
    read.exitCode === 0
      ? toSentReview(parse(read.stdout), listed?.exitCode === 0 ? parse(listed.stdout) : [])
      : null;
  const route = handoffRoute(known, snap, { interrupt: body.interrupt === true });
  const record = runs.create({
    kind: 'action',
    args: [
      'handoff',
      route.how,
      'sessionId' in route ? route.sessionId : (route.cwd ?? 'new worktree'),
    ],
    status: 'running',
    projectId,
    issueN: known.issueN,
  });
  if (!review) return answer(record, false, `Couldn't read the review back: ${said(read)}`, {});

  // Request CI fix (#142): the brief names each failing check and its log, read from the PR.
  const detail = isCiRequest(review.body) ? await deps.pulls.get(projectId, n) : null;
  const failing = detail?.ok ? detail.detail.checks.filter((ch) => isFailing(ch.outcome)) : [];
  const brief = handoffBrief(known, review, route.how, failing);
  const done = await handOff(route, brief, known, {
    claude: deps.actions.claude,
    launcher: launcherOf(),
    projectPath: project.path,
  });
  argv.push(...done.argv);
  return answer(record, done.ok, done.message, {
    exitCode: done.exitCode,
    review,
    handoff: { route, brief, sessionId: done.sessionId, url: done.url, runId: done.runId ?? null },
  });
}
