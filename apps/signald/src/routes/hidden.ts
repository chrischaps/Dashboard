import { basename } from 'node:path';
import type { HideProjectAnswer } from '@signal/shared';
import { writeHidden } from '../registry/config.js';
import type { RouteModule } from './index.js';

/**
 * Hiding a project from the UI, and bringing it back (#154).
 *
 *   POST /api/projects/hidden   `HideProjectBody` → `HideProjectAnswer`: writes `hidden` in this
 *                               machine's config.local.json (`writeHidden`), then shows the
 *                               change at once and has the registry rescan. 400 for a bad body,
 *                               404 for no such project, 409 when the file doesn't parse or
 *                               validate, with what's wrong: it's left alone.
 *
 * A POST, so the token is checked before it gets here.
 */
export const hiddenRoutes: RouteModule = (api, { config, store, registry }) => {
  api.post('/projects/hidden', async (c) => {
    const input = (await c.req.json().catch(() => null)) as {
      projectId?: unknown;
      hidden?: unknown;
    } | null;
    if (typeof input?.projectId !== 'string' || typeof input.hidden !== 'boolean')
      return c.json({ error: 'the body must be { projectId: string, hidden: boolean }' }, 400);
    const { projectId, hidden } = input;
    const project = store.snapshot().projects[projectId];
    if (!project) return c.json({ error: `no project ${projectId}` }, 404);

    // `hidden` names a repo by its id, name or folder (scan.ts); unhiding takes out all three.
    const labels = [project.name, basename(project.path)];
    const written = writeHidden(
      config.home,
      { id: project.id, labels },
      hidden,
      config.sharedConfigPath,
    );
    if (!written.ok) return c.json({ error: written.error }, 409);

    // The pane goes (or comes back) now; the rescan that follows reads the file and agrees.
    if (project.hidden !== hidden)
      store.publish({ kind: 'project.upserted', project: { ...project, hidden } });
    registry?.reload();
    return c.json<HideProjectAnswer>({
      projectId,
      hidden,
      list: written.hidden,
      path: written.path,
    });
  });
};
