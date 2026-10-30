import type { StatusLineResult, StatusLineStatus } from '@signal/shared';
import { statusLineStatus, unwire, wire } from '../statusline/wire.js';
import type { RouteModule } from './index.js';

/**
 * The usage hook in Claude Code's status line (#158), from the Field's empty meter.
 *
 *   GET  /api/statusline         `StatusLineStatus`: wired or not, what it would wrap, and where
 *                                a project's or managed settings set their own status line.
 *                                Token required: it reads your settings.
 *   POST /api/statusline/wire    backs up `~/.claude/settings.json` to `<home>/backups/`, then
 *                                writes `statusLine` to call `<home>/usage-hook.sh`, wrapping
 *                                any line there whole. A second click changes nothing. 409 with
 *                                the line to paste where Signal won't write the file.
 *   POST /api/statusline/unwire  puts back only `statusLine`, as it was before Signal wired it.
 *                                409 if it changed since.
 *
 * Nothing in a request reaches a path or the command: both come from the deps.
 */
export const statusLineRoutes: RouteModule = (api, { requireToken, statusline }) => {
  api.get('/statusline', requireToken, (c) =>
    c.json<StatusLineStatus>(statusLineStatus(statusline)),
  );

  api.post('/statusline/wire', (c) => {
    const out = wire(statusline);
    return out.ok
      ? c.json<StatusLineResult>(out.result)
      : c.json({ error: out.error, status: out.status }, 409);
  });

  api.post('/statusline/unwire', (c) => {
    const out = unwire(statusline);
    return out.ok
      ? c.json<StatusLineResult>(out.result)
      : c.json({ error: out.error, status: out.status }, 409);
  });
};
