// Session control (#23): what the Sessions tab asks signald to do to a `claude --bg` session,
// and what comes back. The daemon half is apps/signald/src/routes/sessions.ts.

import type { Run } from './actions.ts';

/**
 * `attach` opens Windows Terminal on `claude attach`; `desktop` stops the background job and
 * opens the same conversation in the Claude app; `stop` and `remove` are `claude stop` / `rm`.
 */
export type SessionVerb = 'attach' | 'desktop' | 'stop' | 'remove';

/** The body of `POST /api/sessions/:sessionId/:verb` (also stored as the run's `result`). */
export interface SessionActionResult {
  verb: SessionVerb;
  /** Exit 0. */
  ok: boolean;
  /** rm exited 1 and kept the worktree (uncommitted or unpushed work): it needs you. */
  kept: boolean;
  /** For unpushed commits, the one-time value to pass back as `{ discard }`. */
  discard: string | null;
  /** The worktree claude named (retained by stop, removed or kept by rm), if it named one. */
  worktree: string | null;
  exitCode: number;
  /** What to show: stdout when it worked or kept, else stderr. */
  message: string;
  stdout: string;
  stderr: string;
  /** Wall time of the claude (and terminal, link) calls. */
  ms: number;
}

export type SessionActionResponse = SessionActionResult & { run: Run };

/** Where the UI posts a verb (token required). */
export const sessionActionPath = (sessionId: string, verb: SessionVerb): string =>
  `/api/sessions/${encodeURIComponent(sessionId)}/${verb}`;
