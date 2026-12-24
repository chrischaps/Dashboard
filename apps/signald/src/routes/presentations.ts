import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import type { RouteModule } from './index.js';

/**
 * The presentations saved to disk (#318), served so Issue focus and PR focus can open them.
 *
 *   GET /api/presentations/:project/:file   the file under `<presentations>/<project>/`, where
 *                                           `presentations` is the registry config's folder
 *                                           (unset by default, and then there are none).
 *
 * A presentation opens in its own tab from a plain link, which can't carry the token. So this
 * GET needs none, the same as the UI's own files. Host and Origin are still checked, so another
 * site can't read a page (DNS rebinding, a cross-site fetch), and a paired phone still needs its
 * device. Anything that could already read these files could read them from the disk anyway.
 *
 * A page's own script is the risk: the pages are written by agents and load scripts from CDNs.
 * Every response is served in a CSP `sandbox` without `allow-same-origin`, so the page runs with
 * an opaque origin. It can't read the UI's storage (the token is kept there), and every request
 * it makes to signald carries `Origin: null`, which the Host and Origin check refuses.
 *
 * Names are single path segments: no `..`, no slash of either kind, no drive. The real path,
 * after links are followed, must still be inside the folder. Only the file types a page uses are
 * served. A missing file gets a short page that says it may not have synced to this machine yet.
 */
export const presentationRoutes: RouteModule = (api, { presentationsDir }) => {
  api.get('/presentations/:project/:file', async (c) => {
    const project = c.req.param('project');
    const file = c.req.param('file');
    const type = TYPES[extname(file).toLowerCase()];
    if (!isSegment(project) || !isSegment(file) || !type)
      return c.text('Not a presentation', 400, SANDBOXED);

    const root = presentationsDir();
    if (root === null) return c.html(missing(project, file, null), 404, SANDBOXED);
    const path = join(root, project, file);
    let body: Buffer;
    try {
      const real = realpathSync(path);
      const realRoot = realpathSync(root);
      if (!real.startsWith(realRoot + sep)) return c.text('Not a presentation', 400, SANDBOXED);
      body = await readFile(real);
    } catch {
      return c.html(missing(project, file, root), 404, SANDBOXED);
    }
    return c.body(new Uint8Array(body), 200, {
      ...SANDBOXED,
      'Content-Type': type,
      'Cache-Control': 'no-cache',
    });
  });
};

/**
 * What every answer here carries. `sandbox` without `allow-same-origin` gives the page an
 * opaque origin. Scripts, popups (its links) and downloads still work, so a page still runs.
 */
export const SANDBOXED = {
  'Content-Security-Policy':
    "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads; frame-ancestors 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
} as const;

/** The file types a presentation and the files beside it are made of. */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
};

/** One folder or file name: not `.` or `..`, with no slash, drive, NUL or Windows-reserved character. */
function isSegment(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/:*?"<>|\0]/.test(name) &&
    name.trim() === name
  );
}

function missing(project: string, file: string, root: string | null): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const why =
    root === null
      ? "<p>Signal doesn't know where presentations are kept: set the folder in its settings.</p>"
      : `<p>This presentation isn't in <code>${esc(join(root, project))}</code> on this machine.</p>
  <p>If it was saved on another machine, it may not have synced here yet.</p>`;
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Presentation not here</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f5f2; --fg: #22211f; --dim: #6d6a64; }
  @media (prefers-color-scheme: dark) { :root { --bg: #151513; --fg: #e8e6e1; --dim: #9a968e; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg);
    color: var(--fg); font: 15px/1.55 system-ui, sans-serif; padding: 16px; box-sizing: border-box; }
  main { max-width: 34rem; }
  h1 { font-size: 1.15rem; font-weight: 600; margin: 0 0 .5rem; }
  p { margin: .4rem 0; color: var(--dim); }
  code { color: var(--fg); overflow-wrap: anywhere; }
</style>
<main>
  <h1>${esc(file)}</h1>
  ${why}
</main>`;
}
