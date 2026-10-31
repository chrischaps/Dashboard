// --- A repo's claims kit against Signal's (#216) ----------------------------------------------
//
// `skills/setup-claims/install.sh` vendors the claims kit into each repo that claims issues:
// `scripts/issue.sh`, its guard, and the workflow that ends a claim when its issue closes. A fix
// to the kit reaches a repo only when someone runs the install there again, and nothing said
// when one hadn't: #176's release-claim workflow sat unused in Flint for a day while its Board
// filled with stale claims. signald now compares each repo's copy with this checkout's kit, and
// the Board's claimed lane says which piece is missing and the one command that brings it in.
//
// It compares for the kit's commands and files, not bytes, so a repo's own edits to its copy
// don't read as behind forever.
//
// #225: it runs the install too, once Chris confirms it on the Board. #216 left that to him,
// because the install changes another repo's files; but the shell was the hard part (on Windows
// most of all), and the review was always going to be a PR's. So the install runs in a
// throwaway worktree off origin's default branch, never in his checkout, and its change goes up
// as a branch and a PR for him to read. Signal never pushes to the default branch, never merges.

import type { Run } from './actions.ts';

/** `GET ?projectId=<owner/repo>` → `ClaimsKitStatus`. Token required, as the skills' are. */
export const CLAIMS_KIT_PATH = '/api/claims-kit';

/**
 * `fetch`: `git fetch origin` in the checkout first, so a merged install reads as merged. Signal
 * doesn't fetch a repo on its own; "check again" asks for one.
 */
export const claimsKitPath = (projectId: string, fetch = false): string =>
  `${CLAIMS_KIT_PATH}?projectId=${encodeURIComponent(projectId)}${fetch ? '&fetch=1' : ''}`;

/**
 * `POST { projectId }` (token required) → `ClaimsKitInstallAnswer` (#225). Runs `install.sh` for
 * that registered project in a new worktree off origin's default branch, commits, pushes a
 * `claims-kit/<time>` branch and opens a PR. The body names the project and nothing else: the
 * repo's path comes from the registry, install.sh's from signald's own checkout. Refused with a
 * `ClaimsKitInstallRefusal`: 400 a body with anything but `projectId`, 404 a project that isn't
 * registered, 409 a kit that isn't behind, or one with an install PR open already.
 */
export const CLAIMS_KIT_INSTALL_PATH = '/api/claims-kit/install';

/** The branches Signal's installs push: `claims-kit/20261031-174502`. Never `issue-<n>`. */
export const CLAIMS_KIT_BRANCH_PREFIX = 'claims-kit/';

/** An open PR that brings this repo's kit up to date: one an earlier install opened. */
export interface ClaimsKitPending {
  n: number;
  url: string;
  branch: string;
}

export interface ClaimsKitInstallAnswer {
  /** The `action` run that records the install in the Stream. */
  run: Run;
  /** The branch pushed to origin, and the default branch its PR is to. */
  branch: string;
  base: string;
  /** The files the install changed, as `git status` names them. */
  changed: string[];
  /** The PR it opened; null when the branch went up but `gh` couldn't open one. */
  pr: { n: number; url: string } | null;
  message: string;
}

export interface ClaimsKitInstallRefusal {
  error: string;
  /** A 409 because an install PR is open already: that PR. */
  pending?: ClaimsKitPending;
}

/**
 * The install commit's subject, from the gaps: "Bring the claims kit up to Signal's:
 * scripts/issue.sh gains reap, merged; adds .github/workflows/release-claim.yml".
 */
export function installSubject(gaps: ClaimsKitGap[]): string {
  const parts = gaps.map((g) =>
    g.commands.length ? `${g.file} gains ${g.commands.join(', ')}` : `adds ${g.file}`,
  );
  return `Bring the claims kit up to Signal's${parts.length ? `: ${parts.join('; ')}` : ''}`;
}

/** The kit's pieces, as a repo holds them. The guard and the workflow are checked by presence. */
export const CLAIMS_KIT_FILES = {
  tool: 'scripts/issue.sh',
  guard: 'scripts/issue-guard.sh',
  workflow: '.github/workflows/release-claim.yml',
} as const;

/** One piece a repo lacks: a whole file, or (for `scripts/issue.sh`) the commands it lacks. */
export interface ClaimsKitGap {
  /** The file, relative to the repo, with `/`. */
  file: string;
  /** For `scripts/issue.sh`: the kit's commands it has no case for. Empty: the file is missing. */
  commands: string[];
}

export interface ClaimsKitStatus {
  projectId: string;
  /**
   * - `current`: every command and file of Signal's kit is there.
   * - `behind`: `scripts/issue.sh` lacks one of the kit's commands, or the guard is missing.
   * - `missing-workflow`: only `.github/workflows/release-claim.yml` is missing, so claims
   *   outlive their merges (the #176 shape).
   * - `none`: the repo has no `scripts/issue.sh`; it claims another way or not at all.
   * - `unknown`: this Signal has no kit of its own to compare with.
   */
  kit: 'current' | 'behind' | 'missing-workflow' | 'none' | 'unknown';
  /**
   * Where the repo's copy was read: origin's default branch as last fetched (`origin/main`),
   * which is what fresh worktrees start from and where GitHub runs the workflow, or the
   * `working tree` when origin has no kit (no origin, or the install hasn't merged). Null: none.
   */
  from: string | null;
  /** What's missing, in the order of `CLAIMS_KIT_FILES`. Empty unless behind. */
  gaps: ClaimsKitGap[];
  /**
   * The command that brings the repo up to the kit, as bash runs it (`bash "<install.sh>"
   * "<repo>"`); null unless behind. `commands` has it for the shell Chris has open.
   */
  command: string | null;
  /**
   * The same install, for each shell on signald's machine (#224), the one to offer first
   * leading. On Windows: PowerShell and cmd, each calling Git Bash's `bash.exe` by its full path
   * so neither needs bash on the PATH, then bash for a Git Bash window. Elsewhere: bash alone.
   * Empty unless behind.
   */
  commands: ClaimsKitCommand[];
  /** Said beside the commands when they may not run as given: Windows without Git Bash. */
  commandNote: string | null;
  /**
   * An install PR open for this repo already (#225), from the PRs Signal polls: the note points
   * at it instead of offering a second install. Null: none open, or the kit isn't behind.
   */
  pending: ClaimsKitPending | null;
}

/** A shell the install command is written for. */
export type ClaimsKitShell = 'powershell' | 'cmd' | 'bash';

export interface ClaimsKitCommand {
  runsIn: ClaimsKitShell;
  command: string;
}

/** What the switch calls each shell. */
export const SHELL_LABELS: Record<ClaimsKitShell, string> = {
  powershell: 'PowerShell',
  cmd: 'cmd',
  bash: 'bash',
};

/** "scripts/issue.sh lacks reap, merged" or "no .github/workflows/release-claim.yml". */
export const gapText = (gap: ClaimsKitGap): string =>
  gap.commands.length ? `${gap.file} lacks ${gap.commands.join(', ')}` : `no ${gap.file}`;
