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
// don't read as behind forever. It never runs the install: that changes another repo's files,
// so it stays Chris's to run, and to commit.

/** `GET ?projectId=<owner/repo>` → `ClaimsKitStatus`. Token required, as the skills' are. */
export const CLAIMS_KIT_PATH = '/api/claims-kit';

export const claimsKitPath = (projectId: string): string =>
  `${CLAIMS_KIT_PATH}?projectId=${encodeURIComponent(projectId)}`;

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
