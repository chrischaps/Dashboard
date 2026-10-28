import type { RouteModule } from './index.js';

/**
 * #20's slot (the Vault tab, preview, open in Obsidian, search). Nothing is mounted yet.
 *
 * The plan this file was left for, every route behind `deps.requireToken` (the Vault is
 * private, so even its GETs need the token):
 *
 *   GET /api/vault/note?path=…      `deps.vault.noteBody(path)`: 200 with the body, 404 for an
 *                                   unknown path, 409 with `{ reason: 'cloud-only' }` for a
 *                                   cloud-only note while `hydrateVault` is off. The path is a
 *                                   key into the index, never opened from disk, so a path the
 *                                   index doesn't hold can't read anything.
 *   GET /api/vault/search?q=…&projectId=…   `deps.vault.search(q, { projectId })`.
 *
 * The tab's list itself needs no route: notes are in the snapshot (`state.notes`).
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- #20 fills it
export const vaultRoutes: RouteModule = (api, deps) => {};
