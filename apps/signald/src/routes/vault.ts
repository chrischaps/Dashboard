import { expandRoot, loadRegistryConfig } from '../registry/config.js';
import { vaultBrowse } from '../vault/browse.js';
import type { RouteModule } from './index.js';

/**
 * The Vault tab (#20): a note for the preview and search. Every route needs the token, GETs
 * too: the Vault is private.
 *
 *   GET /api/vault/note?path=…   `VaultNoteAnswer`: 200 with the body, its wiki links resolved
 *                                and its `obsidian://` link; 200 `cloud-only` (no body) for a
 *                                cloud-only note while `hydrateVault` is off; 404 for a path
 *                                the index doesn't hold. The path is a key into the index,
 *                                never opened from disk, so it can't read anything else.
 *   GET /api/vault/search?q=…[&projectId=…][&limit=…]   `VaultSearchHit[]`, best first, over
 *                                every note unless `projectId` narrows it. The command bar
 *                                (#25) searches through this too.
 *
 * The tab's list itself needs no route: notes are in the snapshot (`state.notes`).
 */
export const vaultRoutes: RouteModule = (api, { config, store, vault, requireToken }) => {
  const browse = vaultBrowse({
    db: store.db,
    query: vault,
    root: () => {
      const dir = loadRegistryConfig(config.home, config.sharedConfigPath).config.vault;
      return dir === null ? null : expandRoot(dir);
    },
  });

  api.get('/vault/note', requireToken, (c) => {
    const path = c.req.query('path');
    if (!path) return c.json({ error: 'path is required' }, 400);
    const answer = browse.note(path);
    return answer ? c.json(answer) : c.json({ error: 'no such note' }, 404);
  });

  api.get('/vault/search', requireToken, (c) => {
    const q = c.req.query('q') ?? '';
    const projectId = c.req.query('projectId') || undefined;
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
    return c.json(browse.search(q, { projectId, limit }));
  });
};
