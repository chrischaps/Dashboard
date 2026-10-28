import type { Database } from 'better-sqlite3';
import type { FrontmatterValue, Mention } from './parse.js';

/**
 * The Vault's search index (#18): `note_fts`, the `wiki` rows of `note_link`, `note_mention`
 * and `note_meta`. The `note` rows themselves arrive as events through the store, like every
 * other collector's; bodies don't, because they'd flood the event log and every client.
 *
 * Only the Vault collector writes here. Reads go through `query.ts`.
 */
export interface IndexedNote {
  path: string;
  title: string;
  /** '' for a cloud-only note that wasn't read; its title is still searchable. */
  body: string;
  bodyIndexed: boolean;
  cloudOnly: boolean;
  size: number;
  mtimeMs: number;
  frontmatter: Record<string, FrontmatterValue> | null;
  wikiLinks: string[];
  mentions: Mention[];
}

/** What the last index saw of a file, so an unchanged one isn't read again. */
export interface IndexedMeta {
  size: number;
  mtimeMs: number;
  cloudOnly: boolean;
  bodyIndexed: boolean;
}

/**
 * Something derived from notes that must follow them: #19's `direct` and `keyword` rows of
 * note_link. It runs inside the index's transaction, after the notes' rows are written or
 * removed, so what it reads is current. Make it idempotent: delete your own rows for `changed`
 * before writing them, since a re-derive (a note moved project) doesn't clear them first.
 * Removed notes' note_link rows are already gone.
 */
export type Deriver = (
  db: Database,
  changed: readonly string[],
  removed: readonly string[],
) => void;

export class VaultIndex {
  private readonly derivers: Deriver[] = [];

  constructor(private readonly db: Database) {}

  /** #19's seam: re-derive links for the notes each write or removal touches. */
  derive(deriver: Deriver): void {
    this.derivers.push(deriver);
  }

  meta(): Map<string, IndexedMeta> {
    const rows = this.db
      .prepare('SELECT path, size, mtime_ms, cloud_only, body_indexed FROM note_meta')
      .all() as {
      path: string;
      size: number;
      mtime_ms: number;
      cloud_only: number;
      body_indexed: number;
    }[];
    return new Map(
      rows.map((r) => [
        r.path,
        {
          size: r.size,
          mtimeMs: r.mtime_ms,
          cloudOnly: r.cloud_only === 1,
          bodyIndexed: r.body_indexed === 1,
        },
      ]),
    );
  }

  /** Replaces everything the index holds for these notes, in one transaction. */
  write(notes: readonly IndexedNote[]): void {
    if (notes.length === 0) return;
    const fts = this.db.prepare('INSERT INTO note_fts (path, title, body) VALUES (?, ?, ?)');
    const link = this.db.prepare(
      `INSERT OR IGNORE INTO note_link (note_path, kind, target, ref) VALUES (?, 'wiki', 'note', ?)`,
    );
    const mention = this.db.prepare(
      `INSERT INTO note_mention (note_path, repo, n, in_title, paren) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET paren = max(paren, excluded.paren)`,
    );
    const meta = this.db.prepare(
      `INSERT OR REPLACE INTO note_meta
         (path, size, mtime_ms, cloud_only, body_indexed, fts_rowid, frontmatter)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      for (const n of notes) {
        this.clear(n.path);
        const rowid = fts.run(n.path, n.title, n.body).lastInsertRowid;
        for (const target of n.wikiLinks) link.run(n.path, target);
        for (const m of n.mentions) mention.run(n.path, m.repo, m.n, +m.inTitle, +m.paren);
        meta.run(
          n.path,
          n.size,
          n.mtimeMs,
          +n.cloudOnly,
          +n.bodyIndexed,
          rowid,
          n.frontmatter ? JSON.stringify(n.frontmatter) : null,
        );
      }
      const paths = notes.map((n) => n.path);
      for (const derive of this.derivers) derive(this.db, paths, []);
    })();
  }

  /**
   * Runs the derivers over notes whose text didn't change but whose project did, since a
   * direct link depends on the note's project (DESIGN.md §6).
   */
  rederive(paths: readonly string[]): void {
    if (paths.length === 0 || this.derivers.length === 0) return;
    this.db.transaction(() => {
      for (const derive of this.derivers) derive(this.db, paths, []);
    })();
  }

  remove(paths: readonly string[]): void {
    if (paths.length === 0) return;
    this.db.transaction(() => {
      for (const path of paths) {
        this.clear(path);
        this.db.prepare('DELETE FROM note_meta WHERE path = ?').run(path);
      }
      for (const derive of this.derivers) derive(this.db, [], paths);
    })();
  }

  /**
   * Drops a note's derived rows. Keyword and direct links (#19) are derived from its text too,
   * so they go with it; #19 re-derives them for the notes it's told changed.
   */
  private clear(path: string): void {
    this.db
      .prepare(
        'DELETE FROM note_fts WHERE rowid = (SELECT fts_rowid FROM note_meta WHERE path = ?)',
      )
      .run(path);
    this.db.prepare('DELETE FROM note_link WHERE note_path = ?').run(path);
    this.db.prepare('DELETE FROM note_mention WHERE note_path = ?').run(path);
  }
}
