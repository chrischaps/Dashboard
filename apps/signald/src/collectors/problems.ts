import type { SourceProblem } from '@signal/shared';
import type { RunResult } from '../run.js';

// What a failed read means to Chris (#31): one line, and the fix. Each collector reads its
// tool's stderr through one of these, so the screen never shows a blank pane for a failure.

const OFFLINE =
  /could not resolve host|error connecting to|unable to access|network is unreachable|timed? ?out|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|no such host|connection (refused|reset|closed)|dial tcp|connectex|proxyconnect|no connection could be made/i;

/**
 * A command signald ended because it never came back (#331), and whose it was when only one
 * project's did. Asked first: its words, "timed out", would read as being offline.
 */
export function timeoutProblem(result: RunResult, whose?: string): SourceProblem {
  return {
    code: 'timeout',
    message: `${whose ? `${whose}: ` : ''}${result.stderr}`,
    hint: 'Signal ended it, keeps what it had and tries again on its own. If it keeps happening, run the command in a terminal to see what it waits for.',
  };
}

/** A `gh` call that failed. */
export function ghProblem(result: RunResult): SourceProblem {
  if (result.timedOut) return timeoutProblem(result);
  if (result.missing)
    return {
      code: 'missing',
      message: "gh isn't installed",
      hint: 'Install the GitHub CLI (cli.github.com), sign in with `gh auth login`, then restart signald.',
    };
  if (
    /gh auth login|not logged in|authentication required|HTTP 401|bad credentials/i.test(
      result.stderr,
    )
  )
    return {
      code: 'signed-out',
      message: "gh isn't signed in",
      hint: 'Run `gh auth login` in a terminal. Signal tries again within a minute.',
    };
  if (OFFLINE.test(result.stderr))
    return {
      code: 'offline',
      message: "GitHub can't be reached",
      hint: 'Check the network connection. Signal keeps what it had and tries again on its own.',
    };
  return {
    code: 'failed',
    message: firstLine(result.stderr) ?? `gh exited ${result.exitCode}`,
    hint: 'Run `gh auth status` in a terminal to see what gh says.',
  };
}

/** A `git ls-remote` against origin that failed. */
export function remoteProblem(result: RunResult): SourceProblem {
  if (result.missing) return gitMissing();
  if (result.timedOut) return timeoutProblem(result);
  if (OFFLINE.test(result.stderr))
    return {
      code: 'offline',
      message: "origin can't be reached",
      hint: 'Check the network connection. Claims shown are the last ones seen.',
    };
  return {
    code: 'failed',
    message: firstLine(result.stderr) ?? `git ls-remote exited ${result.exitCode}`,
    hint: 'Run `git ls-remote origin` in the repo to see what git says.',
  };
}

export function gitMissing(): SourceProblem {
  return {
    code: 'missing',
    message: "git isn't installed",
    hint: 'Install git and put it on the PATH signald starts with, then restart signald.',
  };
}

/** `claude agents --json` that failed. */
export function claudeProblem(result: RunResult | null): SourceProblem {
  if (!result || result.missing)
    return {
      code: 'missing',
      message: "claude isn't on signald's PATH",
      hint: 'Install Claude Code (or add it to the PATH signald starts with), then restart signald.',
    };
  if (result.timedOut) return timeoutProblem(result);
  if (result.exitCode === 0)
    return {
      code: 'unreadable',
      message: "`claude agents --json` printed something Signal can't read",
      hint: 'Update Claude Code (`claude update`); sessions shown are the last ones read.',
    };
  return {
    code: 'failed',
    message: firstLine(result.stderr) ?? `claude agents exited ${result.exitCode}`,
    hint: 'Run `claude agents --json` in a terminal to see what it says.',
  };
}

/** The Vault folder in the config isn't there. */
export function vaultMissing(dir: string): SourceProblem {
  return {
    code: 'missing',
    message: `no Vault folder at ${dir}`,
    hint: 'Put it back, or set "vault" in config.local.json to where it lives now. Signal looks again every few seconds.',
  };
}

function firstLine(text: string): string | undefined {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean)
    ?.slice(0, 160);
}
