import { bodyLimit } from 'hono/body-limit';
import { formatBytes, IMAGE_MAX_BYTES, type Upload } from '@signal/shared';
import { tooBig } from '../uploads/uploads.js';
import type { RouteModule } from './index.js';

/** Room for the multipart boundary and headers around one file. */
const MULTIPART_SLACK = 64 * 1024;

/**
 * Pictures for a skill's `images` input (#104).
 *
 *   POST /api/uploads   `multipart/form-data` with one `file` → 201 `Upload` (200 when those
 *                       bytes were uploaded before). Token required, Host and Origin checked,
 *                       like every POST (DESIGN.md §5).
 *
 * The body is capped before it's read (413 past `IMAGE_MAX_BYTES` and some slack for the
 * multipart framing), the file is judged by its bytes (415 for anything that isn't a PNG,
 * JPEG, GIF or WebP whatever it's called), and it's written only under `<home>/uploads`, named
 * by its hash. Nothing is served back: the form draws its thumbnails from the file it holds.
 */
export const uploadRoutes: RouteModule = (api, { uploads }) => {
  api.post(
    '/uploads',
    bodyLimit({
      maxSize: IMAGE_MAX_BYTES + MULTIPART_SLACK,
      onError: (c) =>
        c.json({ error: `the upload is over the ${formatBytes(IMAGE_MAX_BYTES)} limit` }, 413),
    }),
    async (c) => {
      if (!(c.req.header('content-type') ?? '').startsWith('multipart/form-data'))
        return c.json({ error: 'send the image as multipart/form-data' }, 415);
      let body: Record<string, unknown>;
      try {
        body = await c.req.parseBody();
      } catch {
        return c.json({ error: 'the body is not readable multipart' }, 400);
      }
      const file = body.file;
      if (!(file instanceof File)) return c.json({ error: 'no file in the field "file"' }, 400);
      if (file.size === 0) return c.json({ error: 'the file is empty' }, 400);
      if (file.size > IMAGE_MAX_BYTES)
        return c.json({ error: tooBig(file.size, IMAGE_MAX_BYTES) }, 413);
      const saved = uploads.saveImage(new Uint8Array(await file.arrayBuffer()), IMAGE_MAX_BYTES);
      if (!saved.ok) return c.json({ error: saved.error }, 415);
      return c.json<Upload>(saved.upload, saved.fresh ? 201 : 200);
    },
  );
};
