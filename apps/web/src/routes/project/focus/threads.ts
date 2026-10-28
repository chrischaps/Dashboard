import type { Note } from '@signal/shared';

/**
 * Vault threads (DESIGN.md §6, "How Vault notes link to issues and projects"): the notes that
 * already know something about an issue, so deciding starts from what's been written.
 *
 *   direct   the note belongs to the issue's project (its title prefix matches an alias) and
 *            its title has `(#N)` or its body mentions `#N`. A strong link.
 *   keyword  an FTS match between distinctive words of the issue's title and the note's body
 *            ("faucet" for #557). Weak, and always labelled as such.
 */
export interface IssueThread {
  note: Note;
  kind: 'direct' | 'keyword';
  /** For a keyword thread, the words that matched, to say why it's here. */
  terms?: string[];
}

/**
 * The seam #19 (Vault backlinks, M3) fills. Issue focus renders whatever this returns: direct
 * threads first, then keyword threads, each in the order given. Until #19 the daemon has no
 * Vault collector and no backlinks, so it returns nothing and the section says when they come.
 *
 * For #19: keep the signature. Read from the store (`useSignal`), not from a fetch per focus,
 * so the threads are there as the overlay opens; if keyword matching needs the daemon's FTS,
 * put the results in the snapshot keyed by `issueKey(projectId, issue)`. Then set
 * `VAULT_THREADS_LIVE` to true, which swaps the "arrive with M3" note for "no threads yet".
 *
 * Since #18 the daemon has the Vault: `state.notes` lists every note, and the raw `#N` mentions
 * are in its index (`apps/signald/src/vault/query.ts`, `mentionsOf`). This file stays #19's;
 * its daemon side is `apps/signald/src/routes/threads.ts` and `src/vault/threads.ts`.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- #19 reads both
export function useIssueNotes(projectId: string, issue: number): IssueThread[] {
  return [];
}

export const VAULT_THREADS_LIVE = false;
