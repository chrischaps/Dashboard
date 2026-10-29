import type { HandoffRoute, LaunchBody, PullRequest, SentReview } from '@signal/shared';
import { ordinal, reviewSessionName } from '@signal/shared';
import type { RunResult } from '../run.js';
import type { Claude } from './claude.js';
import { findAgent, parseBackgrounded, plain, type Launcher, type Planned } from './launch.js';

/**
 * Handing a review to the agent (#81). `handoffRoute` (shared/review.ts) decides who gets it;
 * this does it, with `claude` through #24's seam (an argument array, never a shell). The brief
 * is one argv entry, the way #22 passes a launch prompt.
 *
 * Measured on Claude Code 2.1.312: there's no command that types into a running session, but
 * `--bg --resume <id>` "continues that session in the background under the same ID, or starts a
 * copy and says so when the session is already running" (`claude --help`). So a live background
 * session is stopped first, and only when it's between turns.
 */
export interface HandoffDeps {
  claude: Claude;
  launcher: Pick<Launcher, 'launchPlanned'>;
  /** The project's checkout: where a session with no folder of its own is resumed. */
  projectPath: string;
}

export interface HandoffDone {
  ok: boolean;
  sessionId: string | null;
  url: string | null;
  /** `launch`: the new session's run, which PR focus follows while it waits for a slot (#133). */
  runId?: string | null;
  message: string;
  /** Each claude call, as run (the binary left out). */
  argv: string[][];
  exitCode: number;
}

/** The argv that resumes a session with the brief: `--bg --resume <uuid> <brief>`. */
export const resumeArgs = (sessionId: string, brief: string): string[] => [
  '--bg',
  '--resume',
  sessionId,
  brief,
];

/** A cloud session's follow-up (DESIGN.md §8): it answers `{ ok, session_id, url }`. */
export const cloudArgs = (sessionId: string, brief: string): string[] => [
  '-p',
  brief,
  '--cloud',
  sessionId,
  '--output-format',
  'json',
];

export async function handOff(
  route: HandoffRoute,
  brief: string,
  pr: PullRequest,
  deps: HandoffDeps,
): Promise<HandoffDone> {
  const argv: string[][] = [];
  const claude = async (args: string[], options?: Parameters<Claude>[1]): Promise<RunResult> => {
    argv.push(args);
    try {
      return await deps.claude(args, options);
    } catch (err) {
      return { stdout: '', stderr: (err as Error).message, exitCode: -1 };
    }
  };
  const said = (r: RunResult) =>
    plain(r.stderr)
      .replace(/^Starting background service…\s*/m, '')
      .trim() ||
    plain(r.stdout).trim() ||
    `claude exited with ${r.exitCode}`;

  switch (route.how) {
    case 'copy':
      return {
        ok: true,
        sessionId: route.sessionId,
        url: null,
        message: `Not sent: ${route.why}`,
        argv,
        exitCode: 0,
      };

    case 'resume': {
      const short = route.sessionId.slice(0, 8);
      if (route.stopFirst) {
        // A session that has already finished may say it isn't running; the resume decides.
        await claude(['stop', short]);
      }
      let cwd = route.cwd;
      if (!cwd) {
        const listed = await claude(['agents', '--json', '--all'], { cwd: deps.projectPath });
        cwd = listed.exitCode === 0 ? (findAgent(listed.stdout, short)?.cwd ?? null) : null;
      }
      const r = await claude(resumeArgs(route.sessionId, brief), {
        cwd: cwd ?? deps.projectPath,
        handsOff: true,
      });
      const bg = r.exitCode === 0 ? parseBackgrounded(r.stdout) : null;
      if (!bg)
        return {
          ok: false,
          sessionId: null,
          url: null,
          message: said(r),
          argv,
          exitCode: r.exitCode,
        };
      const copy = bg.shortId !== short;
      return {
        ok: true,
        sessionId: copy ? null : route.sessionId,
        url: null,
        message: copy
          ? `claude started a copy (${bg.shortId}) because ${route.name} was still running. Both have the review; stop one.`
          : `${route.name} resumed in the background with the review (${short}).`,
        argv,
        exitCode: 0,
      };
    }

    case 'cloud': {
      const r = await claude(cloudArgs(route.sessionId, brief), { cwd: deps.projectPath });
      let answer: { ok?: boolean; session_id?: string; url?: string } = {};
      try {
        answer = JSON.parse(plain(r.stdout)) as typeof answer;
      } catch {
        // Not JSON: claude's own words say what happened.
      }
      const ok = r.exitCode === 0 && answer.ok !== false;
      return {
        ok,
        sessionId: answer.session_id ?? route.sessionId,
        url: answer.url ?? route.url,
        message: ok ? 'Sent to the cloud session as a follow-up.' : said(r),
        argv,
        exitCode: r.exitCode,
      };
    }

    case 'launch': {
      const body: LaunchBody = {
        projectId: pr.projectId,
        issues: pr.issueN !== null ? [pr.issueN] : [],
        skillId: null,
        brief: '',
        model: 'opus',
        mode: 'auto',
        target: route.cwd ? 'checkout' : 'worktree',
        perIssue: true,
        present: false,
      };
      const p: Planned = {
        issues: body.issues,
        name: route.name || reviewSessionName(pr),
        prompt: brief,
        worktree: route.cwd ? null : `signal-review-${pr.n}-${Date.now().toString(36).slice(-4)}`,
        cwd: route.cwd,
      };
      const out = await deps.launcher.launchPlanned(body, p);
      argv.push(out.run.args);
      return {
        ok: out.ok,
        sessionId: out.run.sessionId,
        url: null,
        runId: out.run.id,
        message: out.queued
          ? `Every slot on this machine is taken (agentBudget), so "${p.name}" is queued, ` +
            `${ordinal(out.queued.position)}; it starts with the review when a slot frees.`
          : out.ok
            ? `A new session, "${p.name}", started ${route.cwd ? `in ${route.cwd}` : 'in a new worktree'} with the review.`
            : (out.error ?? 'the launch failed'),
        argv,
        exitCode: out.ok ? 0 : 1,
      };
    }
  }
}

/** A review and its line comments, as GitHub's REST API answers them. */
interface ReviewJson {
  id: number;
  html_url: string;
  commit_id: string;
  body: string | null;
}
interface ReviewCommentJson {
  id: number;
  pull_request_review_id: number | null;
  path: string;
  line: number | null;
  original_line?: number | null;
  start_line?: number | null;
  original_start_line?: number | null;
  body: string;
  html_url: string;
}

/**
 * `review` and the PR's line comments → `SentReview`; null when it isn't one. The comments come
 * from the PR's list (`GET …/pulls/{n}/comments`), kept to this review's: the review's own list
 * (`…/reviews/{id}/comments`) leaves out the line numbers (measured on Dashboard#95, 2026-10-29).
 * Oldest first, as they were written.
 */
export function toSentReview(review: unknown, comments: unknown): SentReview | null {
  const r = review as Partial<ReviewJson> | null;
  if (!r || typeof r.id !== 'number' || typeof r.html_url !== 'string') return null;
  const list = Array.isArray(comments) ? (comments as ReviewCommentJson[]) : [];
  return {
    id: r.id,
    url: r.html_url,
    commitId: r.commit_id ?? '',
    body: r.body ?? '',
    comments: list
      .filter((c) => c.pull_request_review_id === r.id)
      .sort((a, b) => a.id - b.id)
      .map((c) => ({
        path: c.path,
        line: c.line ?? c.original_line ?? null,
        startLine: c.start_line ?? c.original_start_line ?? null,
        body: c.body,
        url: c.html_url,
      })),
  };
}
