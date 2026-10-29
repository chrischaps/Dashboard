import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { formatBytes, IMAGE_TYPES, UPLOAD_ID, type ImageType, type Upload } from '@signal/shared';

/**
 * Pictures and long text for skill runs (#104), kept in `<home>/uploads`:
 *
 *   <sha256>.png|jpg|gif|webp   an image, uploaded through POST /api/uploads
 *   <sha256>.txt                a `text` input too long for the prompt line, written by the run
 *
 * Every name is chosen here, from the bytes' hash, so nothing a client sends can pick a path.
 * What a file is comes from its first bytes, never its name: a `.png` with HTML inside is not
 * a PNG. Files no run has named for `UPLOAD_KEEP_DAYS` are pruned when signald starts.
 */

export const UPLOAD_KEEP_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
const TEXT_FILE = /^[0-9a-f]{64}\.txt$/;

const slashes = (p: string) => p.replaceAll('\\', '/');

/** What the bytes are, by their magic numbers; null when they're none of the four. */
export function sniffImage(b: Uint8Array): ImageType | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  const ascii = (i: number, s: string) => at(i, ...[...s].map((ch) => ch.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  return null;
}

/**
 * Width and height from the header, or null when the header doesn't hold together: a file
 * that starts right but isn't really an image is refused too.
 */
export function imageSize(
  b: Uint8Array,
  type: ImageType,
): { width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ok = (width: number, height: number) =>
    width > 0 && height > 0 ? { width, height } : null;
  try {
    switch (type) {
      case 'image/png':
        // The first chunk is IHDR: length, "IHDR", then width and height, big-endian.
        if (String.fromCharCode(...b.subarray(12, 16)) !== 'IHDR') return null;
        return ok(v.getUint32(16), v.getUint32(20));
      case 'image/gif':
        return ok(v.getUint16(6, true), v.getUint16(8, true));
      case 'image/webp': {
        const chunk = String.fromCharCode(...b.subarray(12, 16));
        if (chunk === 'VP8 ')
          return ok(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
        if (chunk === 'VP8L') {
          const bits = v.getUint32(21, true);
          return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
        }
        if (chunk === 'VP8X') {
          const u24 = (i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
          return ok(u24(24) + 1, u24(27) + 1);
        }
        return null;
      }
      case 'image/jpeg': {
        // Walk the markers to the first start-of-frame, which holds the size.
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) return null;
          const marker = b[i + 1]!;
          if (marker === 0xff) {
            i++;
            continue;
          }
          const sof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
          if (sof) return ok(v.getUint16(i + 7), v.getUint16(i + 5));
          if (marker === 0xd9 || marker === 0xda) return null;
          i += 2 + v.getUint16(i + 2);
        }
        return null;
      }
    }
  } catch {
    return null;
  }
}

export type Saved = { ok: true; upload: Upload; fresh: boolean } | { ok: false; error: string };

export class Uploads {
  constructor(readonly dir: string) {}

  /** Checks an upload's bytes and keeps them. `limit` is the most bytes it may be. */
  saveImage(bytes: Uint8Array, limit: number): Saved {
    if (bytes.length === 0) return { ok: false, error: 'the file is empty' };
    if (bytes.length > limit) return { ok: false, error: tooBig(bytes.length, limit) };
    const type = sniffImage(bytes);
    if (!type)
      return {
        ok: false,
        error: 'not a PNG, JPEG, GIF or WebP image (judged by its bytes, not its name)',
      };
    const size = imageSize(bytes, type);
    if (!size)
      return {
        ok: false,
        error: `it starts like a ${IMAGE_TYPES[type].toUpperCase()} but its header is not readable`,
      };
    const id = `${sha256(bytes)}.${IMAGE_TYPES[type]}`;
    const fresh = this.keep(id, bytes);
    return {
      ok: true,
      fresh,
      upload: { id, path: this.pathOf(id), type, bytes: bytes.length, ...size },
    };
  }

  /** A `text` input's value as a file a run can Read; its absolute path, with `/`. */
  saveText(text: string): string {
    const bytes = Buffer.from(text, 'utf8');
    const id = `${sha256(bytes)}.txt`;
    this.keep(id, bytes);
    return this.pathOf(id);
  }

  /**
   * An image upload by its id, if it's a well-formed id and the file is there. The bare hash
   * finds it too: request-work names an image by its file name without the extension (#105).
   */
  find(id: string): { path: string; bytes: number } | null {
    const ids = /^[0-9a-f]{64}$/.test(id)
      ? Object.values(IMAGE_TYPES).map((ext) => `${id}.${ext}`)
      : [id];
    for (const name of ids.filter((n) => UPLOAD_ID.test(n))) {
      const path = join(this.dir, name);
      try {
        return { path: slashes(path), bytes: statSync(path).size };
      } catch {
        // Not this one.
      }
    }
    return null;
  }

  pathOf(id: string): string {
    return slashes(join(this.dir, id));
  }

  /**
   * Removes what no run has named for `UPLOAD_KEEP_DAYS`: a file older than that (its time
   * is refreshed each time it's uploaded or written again) whose name no run since mentions.
   * `named` is every file name a run started in that window refers to. Returns what went.
   */
  async prune(named: (since: string) => Set<string>, now = Date.now()): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const since = now - UPLOAD_KEEP_DAYS * DAY;
    const keep = named(new Date(since).toISOString());
    const gone: string[] = [];
    for (const name of names) {
      if (!UPLOAD_ID.test(name) && !TEXT_FILE.test(name)) continue;
      if (keep.has(name)) continue;
      const path = join(this.dir, name);
      try {
        if ((await stat(path)).mtimeMs >= since) continue;
        await rm(path, { force: true });
        gone.push(name);
      } catch {
        // Gone already, or locked: try again next start.
      }
    }
    return gone;
  }

  /** Writes `bytes` as `id` unless they're there already; true when it wrote them. */
  private keep(id: string, bytes: Uint8Array): boolean {
    mkdirSync(this.dir, { recursive: true });
    const path = join(this.dir, id);
    if (existsSync(path)) {
      // Same name, same bytes: just count it as used again.
      const t = new Date();
      utimesSync(path, t, t);
      return false;
    }
    writeFileSync(path, bytes, { flag: 'wx' });
    return true;
  }
}

/** The refusal for a file over the limit, which says the limit. */
export const tooBig = (bytes: number, limit: number): string =>
  `the image is ${formatBytes(bytes)}, over the ${formatBytes(limit)} limit`;

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Every upload or text file name in `text` (a run's args), for `prune`. */
export function namesIn(text: string): string[] {
  return text.match(/[0-9a-f]{64}\.(?:png|jpg|gif|webp|txt)/g) ?? [];
}

/** `prune`'s `named`, from the store: the files runs started since then refer to. */
export const namedByRuns =
  (db: { prepare(sql: string): { all(...p: unknown[]): unknown[] } }) =>
  (since: string): Set<string> => {
    const rows = db.prepare('SELECT args_json FROM run WHERE started_at >= ?').all(since) as {
      args_json: string;
    }[];
    return new Set(rows.flatMap((r) => namesIn(r.args_json)));
  };
