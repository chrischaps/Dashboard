import type { VaultWikiLink } from '@signal/shared';
import { projectPath } from '../route';

/**
 * Addresses into the Vault tab (#20). A note's preview has its own URL,
 * `/p/<project>/vault?note=<path>`, so anything in Signal can open a note: #19's Vault threads
 * in Issue focus, the command bar (#25), a link in another note. `path` is the note's key in
 * `state.notes` (absolute, `/`-separated), the same `Note.path` every event carries.
 */
export const NOTE_PARAM = 'note';

/**
 * The Vault tab of `projectId` with `path` open in the preview. The note needn't belong to
 * the project: a wiki link to another project's note opens it here, keeping your place.
 */
export function notePath(projectId: string, path: string): string {
  return `${projectPath(projectId, 'vault')}?${NOTE_PARAM}=${encodeURIComponent(path)}`;
}

/** The search string for a note, keeping any other params (`?issue=` over the preview). */
export function withNote(search: URLSearchParams, path: string | null): URLSearchParams {
  const next = new URLSearchParams(search);
  if (path) next.set(NOTE_PARAM, path);
  else next.delete(NOTE_PARAM);
  return next;
}

/**
 * The daemon's resolved wiki links (`VaultNoteAnswer.links`), keyed the way the preview looks
 * them up: by target, without case, since Obsidian ignores it. `undefined` from `get` means
 * the daemon didn't list the link (an embed of an image); `null` means no such note.
 */
export function wikiTargets(links: readonly VaultWikiLink[]): Map<string, string | null> {
  return new Map(links.map((l) => [l.ref.toLowerCase(), l.path]));
}

/**
 * A note's title without its project's prefix, for a list that already says which project
 * it is: "The Capitol - grass caps the faucet" → "grass caps the faucet". The full title
 * stays the note's name everywhere else.
 */
export function shortTitle(title: string, prefixes: readonly string[]): string {
  const lower = title.toLowerCase();
  const prefix = [...prefixes]
    .sort((a, b) => b.length - a.length)
    .find((p) => p.trim() && lower.startsWith(p.toLowerCase()));
  if (!prefix) return title;
  const rest = title.slice(prefix.length).replace(/^[\s:·–—-]+/, '');
  return rest || title;
}
