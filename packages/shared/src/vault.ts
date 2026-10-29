import type { Note } from './model.ts';

// --- The Vault tab (#20) -------------------------------------------------------------------
//
// What signald answers about the Vault beyond the snapshot. `state.notes` lists every note;
// bodies and search stay on the daemon (`apps/signald/src/routes/vault.ts`) because they'd
// flood the event log, and both need the token: the Vault is private.

/** Search snippets mark each match `⟦like this⟧` (the daemon's `HIGHLIGHT`, `vault/query.ts`). */
export const VAULT_HIGHLIGHT = { open: '⟦', close: '⟧' } as const;

/** A `[[wiki link]]` in a note, and the note it opens: `null` when the Vault has no such note. */
export interface VaultWikiLink {
  /** As written, without `|alias` or `#heading`: `Signal - M3 the Vault indexer - 2026-10-28`. */
  ref: string;
  path: string | null;
}

/**
 * One note for the preview, from `GET /api/vault/note?path=`. A cloud-only note comes back as
 * `cloud-only` with no body: its text was never read, and asking for it doesn't read it.
 */
export type VaultNoteAnswer =
  | ({
      state: 'ok';
      note: Note;
      /** Markdown after the frontmatter, exactly as written; render it, never inject it. */
      body: string;
      frontmatter: Record<string, string | number | boolean | null | string[]> | null;
      links: VaultWikiLink[];
    } & VaultObsidianLink)
  | ({ state: 'cloud-only'; note: Note; links: [] } & VaultObsidianLink);

export interface VaultObsidianLink {
  /** `obsidian://open?vault=…&file=…`, or `obsidian://search?…` (see `obsidianOpens`). */
  obsidian: string;
  /**
   * `note`: the link opens the note. `search`: its name has a `#`, which Obsidian's `open`
   * link can't carry (it reads the rest as a heading), so the link opens Obsidian's search on
   * exactly this note instead.
   */
  obsidianOpens: 'note' | 'search';
}

/** One search result, best first; `snippet` marks matches with `VAULT_HIGHLIGHT`. */
export interface VaultSearchHit {
  note: Note;
  snippet: string;
  /** FTS5's bm25: lower is better. */
  rank: number;
}

/** Where the UI asks for one note. `path` is the note's key in `state.notes`. */
export const vaultNotePath = (path: string): string =>
  `/api/vault/note?path=${encodeURIComponent(path)}`;

/** Where the UI searches. Without `projectId` it searches every note in the Vault. */
export const vaultSearchPath = (
  q: string,
  options: { projectId?: string | null; limit?: number } = {},
): string => {
  let query = `q=${encodeURIComponent(q)}`;
  if (options.projectId) query += `&projectId=${encodeURIComponent(options.projectId)}`;
  if (options.limit) query += `&limit=${options.limit}`;
  return `/api/vault/search?${query}`;
};
