// --- The usage hook in Claude Code's status line (#158) -------------------------------------
//
// The usage meter (#88) reads what `scripts/usage-hook.sh` saves from Claude Code's status line.
// Spike #157 chose how Signal puts it there: signald copies the hook to `<home>/usage-hook.sh`
// on each start, and one click on the empty meter writes `statusLine` in
// `~/.claude/settings.json`, and nothing else. An existing status line is wrapped whole, as one
// quoted string, so it runs and prints as before. The file is backed up first, and undo puts
// back only that one key. Where Signal can't do it safely it does nothing and says what to paste.

/** `GET` → `StatusLineStatus`. Token required: it reads your settings. */
export const STATUSLINE_PATH = '/api/statusline';
/** `POST` → 200 `StatusLineResult`, or 409 `{ error, status }` when Signal refuses. */
export const STATUSLINE_WIRE_PATH = '/api/statusline/wire';
/** `POST` → 200 `StatusLineResult`, or 409 `{ error, status }` when the line isn't Signal's. */
export const STATUSLINE_UNWIRE_PATH = '/api/statusline/unwire';

export interface StatusLineStatus {
  /**
   * `unwired`: one click wires it. `wired`: the status line calls the hook as Signal wrote it.
   * `by-hand`: the command already names `usage-hook.sh`, so Signal leaves it alone.
   * `refused`: Signal won't write this file (`why` says so, `paste` is the line to use instead).
   */
  state: 'unwired' | 'wired' | 'by-hand' | 'refused';
  /** The settings file Signal reads and writes, with `/`. */
  settingsPath: string;
  /** The hook as the status line calls it: `~/.signal/usage-hook.sh`, or an absolute path. */
  hook: string;
  /** The status line command there now, or null when none is set. */
  command: string | null;
  /** For `unwired`: the status line it would wrap, or null when it would add one. */
  wraps: string | null;
  /** For `refused`: why, in a sentence. */
  why: string | null;
  /** For `refused`, when there is one: the `"statusLine": …` line to put in the file by hand. */
  paste: string | null;
  /** True when Signal wrote the line there now, so undo can put back what was there. */
  canUnwire: boolean;
  /**
   * Places the hook won't run even when wired, because a higher level sets its own status line:
   * a registered project's `.claude/settings.json` or `.claude/settings.local.json`, or the
   * machine's managed settings. Each with `/`. Signal never edits these.
   */
  overrides: StatusLineOverride[];
}

export interface StatusLineOverride {
  /** The project's name, or `managed settings`. */
  where: string;
  /** The file that sets `statusLine`, with `/`. */
  file: string;
}

export interface StatusLineResult {
  /** False when there was nothing to do: a second click, or an undo with nothing to undo. */
  changed: boolean;
  /** What happened, in a line, for the meter to show. */
  said: string;
  /** Where the whole file was copied before the write, with `/`; null with no file or no write. */
  backup: string | null;
  status: StatusLineStatus;
}
