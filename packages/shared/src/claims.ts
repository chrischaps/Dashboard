// Releasing one stale claim from its Board card (#209). The daemon half is
// apps/signald/src/routes/claims.ts; the card's confirm is apps/web/src/actions/claims.

import type { Run } from './actions.ts';

/**
 * How a repo claims an issue; each repo's own claim tool decides it.
 * - `claim-branch`: `scripts/issue.sh`. The claim is its own branch, `claim/issue-<n>`, holding
 *   one empty commit with an `agent:` trailer.
 * - `issue-branch`: Soba's `tools/claim.py`. The claim is the work branch `issue-<n>` itself,
 *   which starts as an empty "Claim #n from <machine> at <time>" commit and later carries the
 *   work, so it can't be released without throwing the work away.
 */
export type ClaimStyle = 'claim-branch' | 'issue-branch';

/** How long a claim lasts before another agent may `--steal` it (CLAUDE.md, `CLAIM_TTL_HOURS`). */
export const CLAIM_TTL_MS = 24 * 3_600_000;

/** `GET` (token required): `ClaimCheck`, read from origin now. `?projectId=…&n=…` */
export const CLAIM_CHECK_PATH = '/api/claims/check';
/** `POST` (token required): `ReleaseClaimBody` → `ReleaseClaimAnswer`. */
export const RELEASE_CLAIM_PATH = '/api/claims/release';

export const claimCheckPath = (projectId: string, n: number): string =>
  `${CLAIM_CHECK_PATH}?projectId=${encodeURIComponent(projectId)}&n=${n}`;

/** Work that may outlive the claim: a branch on origin, or an open PR, for whoever takes it next. */
export interface ClaimWork {
  /** The branch on origin: `issue-<n>`, or an open PR's head. */
  branch: string;
  /** Commits on it that origin's default branch hasn't got; null when that couldn't be read. */
  ahead: number | null;
  /** The open PR from it, if one is. */
  pr: number | null;
}

/** One claim as origin has it right now, and whether Signal may release it. */
export interface ClaimCheck {
  projectId: string;
  n: number;
  /** The claim branch's tip. A release is leased on it, so a renew or steal meanwhile wins. */
  sha: string;
  /** The holder, from the claim commit's `agent:` trailer. */
  by: string;
  /** When it was claimed or last renewed: the claim commit's committer time. */
  at: string;
  ageMs: number;
  /** Held past `CLAIM_TTL_MS`. */
  stale: boolean;
  /** Its issue is closed, as Signal last read it: the claim guards nothing. */
  closed: boolean;
  /** Stale or closed: what CLAUDE.md lets anyone but the holder clear. */
  releasable: boolean;
  /** Why not, when it isn't. */
  reason: string | null;
  work: ClaimWork[];
}

export interface ReleaseClaimBody {
  projectId: string;
  n: number;
  /** The tip the confirm showed. When origin's has moved since, nothing is released (409). */
  sha?: string;
}

export interface ReleaseClaimAnswer {
  run: Run;
  /** true: this call deleted `claim/issue-<n>`. false with `already`: it was gone before. */
  released: boolean;
  already: boolean;
  /** What was released; null when it was already gone. */
  check: ClaimCheck | null;
  message: string;
}

/** A 409 from the release route: the claim isn't Signal's to release, or changed under it. */
export interface ReleaseClaimRefusal {
  error: string;
  check: ClaimCheck | null;
}

/** "41m", "3h", "2d 4h": a claim's age, as the confirm and the issue comment say it. */
export function claimAge(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}
