// Shared between signald and the web UI: constants, the §7 model and the typed event schema.
// Imports here use .ts: vite.config.ts loads this package with plain Node, which needs them.

import type { ServedBuild } from './build.ts';

export * from './model.ts';
export * from './events.ts';
export * from './reduce.ts';
// The Vault tab (#20): note previews and search, over the daemon's /api/vault routes.
export * from './vault.ts';
// M4 (#24): skills and runs.
export * from './actions.ts';
// #209: releasing one stale claim from its Board card.
export * from './claims.ts';
// M4 (#23): attach, open in desktop, stop and remove a session.
export * from './sessions.ts';
// M4 (#26): skill runs with a JSON result.
export * from './skill-runs.ts';
// Launch (#22): the form's request and answer.
export * from './launch.ts';
// #104: pictures and long text for a skill's inputs.
export * from './uploads.ts';
// #247: phones paired over the tailnet.
export * from './devices.ts';
// #248: which Signal this is, and the other machines' from a phone.
export * from './peers.ts';

/** signald listens here, on 127.0.0.1 only (DESIGN.md §5). */
export const SIGNAL_HOST = '127.0.0.1';
export const SIGNAL_PORT = 4317;

/** In `pnpm dev`, signald proxies the UI from the Vite dev server on this port. */
export const VITE_DEV_PORT = 5173;

/**
 * The install token (DESIGN.md §5, #2). fetch sends it in this header on every POST;
 * EventSource can't set headers, so the SSE connect sends it as `?token=` instead. The
 * launch URL carries it the same way: `http://127.0.0.1:4317/?token=…`.
 */
export const TOKEN_HEADER = 'x-signal-token';
export const TOKEN_PARAM = 'token';

/** Response body of `GET /api/health`. */
export interface Health {
  ok: true;
  name: 'signald';
  version: string;
  mode: 'dev' | 'production';
  uptimeMs: number;
  /** The commit this signald runs, against `origin/main` (#126); null until the first read. */
  build: ServedBuild | null;
}
// Presentations: the pages that show each task's change, found where they're linked.
export * from './presentations.ts';
// PR focus (#79): one pull request in full, and its diff split into files and lines.
export * from './pulls.ts';
// Claude usage (#88): the session and weekly limits, from the status line.
export * from './usage.ts';
// #158: wiring the usage hook into Claude Code's status line from the empty meter.
export * from './statusline.ts';
// #126: the commit Signal is serving, and how it stands against main.
export * from './build.ts';
// #31: each collector's health, and how old the data on screen is.
export * from './sources.ts';
// #181: GitHub's hourly budget, and how much of it is Signal's.
export * from './quota.ts';
// Approve & merge (#80) and the PR actions #81 reuses: merge, update, ready, close, comment.
export * from './pr-actions.ts';
// Request changes (#81): line comments as one review, handed back to the agent.
export * from './review.ts';
// Sweep (#29): executing a plan by its hash, and the report.
export * from './sweep.ts';
// #277: Sweep on a closed issue's worktree, run by signald, and the drive's free space.
export * from './cleanup.ts';
export * from './room.ts';
// Request Work (#103): the proposal, its labels and the ticket body.
export * from './request-work.ts';
// Request Work (#107): the pane's status and install routes.
export * from './request-pane.ts';
// Setting Signal up: the folders it reads and the programs it runs.
export * from './setup.ts';
// #156: the skills Signal carries in skills/, installed from where a feature needs one.
export * from './carried-skills.ts';
// #216: a repo's vendored claims kit against Signal's, said on its Board.
export * from './claims-kit.ts';
// Decision memos (#68): the comment that writes up a needs-decision issue.
export * from './decision-memo.ts';
// Epics (#134): tracking issues, and when one is ready to close out.
export * from './epics.ts';
// #250: what tells a phone, and what it may say.
export * from './alerts.ts';
// #154: hiding a project from the UI, and bringing it back.
export * from './hidden.ts';
// #275: how far Signal trails GitHub, per source, against the targets spike #267 set.
export * from './lag.ts';
