import type { Database } from 'better-sqlite3';
import type { VaultNoteAnswer, VaultSearchHit, VaultWikiLink } from '@signal/shared';
import type { VaultQuery } from './query.js';

/**
 * The Vault tab's reads (#20, DESIGN.md §4): one note for the preview, with its `[[wiki links]]`
 * resolved to notes and an `obsidian://` link, and search. Built on `query.ts`; like it, nothing
 * here opens a file, so previewing a cloud-only note can never download it.
 */
export interface VaultBrowse {
  /** Null when the index has no such note. */
  note(path: string): VaultNoteAnswer | null;
  search(text: string, options?: { projectId?: string; limit?: number }): VaultSearchHit[];
}

export interface VaultBrowseOptions {
  db: Database;
  query: VaultQuery;
  /** The Vault folder with `/` separators, read when asked so a config change is seen. */
  root: () => string | null;
}

export function vaultBrowse({ db, query, root }: VaultBrowseOptions): VaultBrowse {
  const allPaths = db.prepare('SELECT path FROM note');
  return {
    note(path) {
      const found = query.noteBody(path);
      if (!found.ok && found.reason === 'missing') return null;
      const dir = root();
      if (dir === null) return null;
      const { uri: obsidian, opens: obsidianOpens } = obsidianLink(
        vaultName(dir),
        vaultFile(dir, path),
      );
      if (!found.ok)
        return {
          state: 'cloud-only',
          note: noteOf(db, path),
          links: [],
          obsidian,
          obsidianOpens,
        };
      const paths = (allPaths.all() as { path: string }[]).map((r) => r.path);
      const links: VaultWikiLink[] = found.wikiLinks.map((ref) => ({
        ref,
        path: resolveWikiLink(ref, path, paths, dir),
      }));
      return {
        state: 'ok',
        note: found.note,
        body: found.body,
        frontmatter: found.frontmatter,
        links,
        obsidian,
        obsidianOpens,
      };
    },
    search(text, options) {
      return query.search(text, options);
    },
  };
}

function noteOf(db: Database, path: string) {
  const r = db
    .prepare('SELECT path, title, date, project_id, cloud_only, mtime FROM note WHERE path = ?')
    .get(path) as {
    path: string;
    title: string;
    date: string | null;
    project_id: string | null;
    cloud_only: number;
    mtime: string;
  };
  return {
    path: r.path,
    title: r.title,
    date: r.date,
    projectId: r.project_id,
    cloudOnly: r.cloud_only === 1,
    mtime: r.mtime,
  };
}

/** Obsidian names a vault after its folder: `…/Documents/Claude's Vault` is `Claude's Vault`. */
export function vaultName(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? '';
}

/**
 * A note's path inside the Vault, as Obsidian's `file=` wants it: relative, `/`-separated, no
 * `.md`. Windows paths compare without case. A path outside the Vault (it shouldn't happen)
 * falls back to its file name, which Obsidian also resolves.
 */
export function vaultFile(root: string, path: string): string {
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const p = path.replace(/\\/g, '/');
  const rel = p.toLowerCase().startsWith(base.toLowerCase())
    ? p.slice(base.length)
    : p.split('/').pop()!;
  return rel.replace(/\.md$/i, '');
}

/**
 * The link that shows a note in Obsidian. `obsidian://open` when Obsidian can open the note by
 * name; for a name with `#` in it, `obsidian://search` pinned to the note's exact path.
 *
 * Why: Obsidian's `open` handler reads `file` as link text, which ends at the first `#` (the
 * rest is a heading), so no escaping gets "(#569)" through: measured against Obsidian 1.14.5,
 * `%23`, `%2523`, `.md` and `path=` all fail and Obsidian says the file wasn't found. On
 * 2026-10-28, 452 of the Vault's 855 notes have a `#` in their name (294 of The Capitol's 342),
 * so this is the common case. The search finds exactly the one note, a click from open.
 */
export function obsidianLink(
  vault: string,
  file: string,
): { uri: string; opens: 'note' | 'search' } {
  if (!file.includes('#')) return { uri: obsidianUri(vault, file), opens: 'note' };
  return {
    uri: `obsidian://search?vault=${uriEscape(vault)}&query=${uriEscape(`path:"${file}.md"`)}`,
    opens: 'search',
  };
}

/**
 * `obsidian://open?vault=…&file=…`, as Obsidian's own "Copy Obsidian URL" writes it, but with
 * every reserved character escaped, including the ones `encodeURIComponent` leaves alone (`'`
 * in "Claude's Vault", `(`, `)`, `!`, `*`): Obsidian decodes the whole value, and some
 * launchers mangle a bare quote or parenthesis.
 */
export function obsidianUri(vault: string, file: string): string {
  return `obsidian://open?vault=${uriEscape(vault)}&file=${uriEscape(file)}`;
}

const uriEscape = (s: string): string =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * The note a `[[link]]` opens, the way Obsidian picks it: `ref` names a note by file name, or
 * by a path ending in it (`Projects/Plan`), without `.md`, ignoring case. When several notes
 * fit, `ref` read from the linking note's own folder wins, then `ref` as a whole Vault path,
 * then the shortest path, then alphabetical order, so the answer never depends on the order
 * rows come back in. Null when nothing fits: Obsidian would offer to create it.
 */
export function resolveWikiLink(
  ref: string,
  from: string,
  paths: readonly string[],
  root: string,
): string | null {
  const want = ref
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.md$/i, '')
    .trim()
    .toLowerCase();
  if (want === '') return null;
  const rel = (p: string) => vaultFile(root, p).toLowerCase();
  const folder = (r: string) => r.slice(0, r.lastIndexOf('/') + 1);
  const home = folder(rel(from));
  const fits = paths
    .filter((p) => /\.md$/i.test(p))
    .map((p) => ({ p, r: rel(p) }))
    .filter(({ r }) => r === want || r.endsWith('/' + want));
  if (fits.length === 0) return null;
  const score = ({ r }: { r: string }) => [r === home + want ? 0 : r === want ? 1 : 2, r.length];
  fits.sort((a, b) => {
    const [x, y] = [score(a), score(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return a.r < b.r ? -1 : a.r > b.r ? 1 : 0;
  });
  return fits[0]!.p;
}
