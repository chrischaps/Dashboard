import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMAGE_MAX_BYTES, type Run, type Skill, type Upload } from '@signal/shared';
import type { Claude } from '../actions/claude.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { inputText } from '../routes/skill-runs.js';
import { Store } from '../store/store.js';
import { imageSize, namesIn, sniffImage, Uploads } from './uploads.js';

// Smallest headers that hold together, one per type (#104).
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const PNG = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  ...u32(13),
  ...Buffer.from('IHDR'),
  ...u32(1280),
  ...u32(720),
  8,
  6,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
]);
const JPEG = new Uint8Array([
  0xff,
  0xd8,
  0xff,
  0xe0,
  0x00,
  0x10,
  ...Buffer.from('JFIF\0'),
  1,
  1,
  0,
  0,
  1,
  0,
  1,
  0,
  0,
  0xff,
  0xc0,
  0x00,
  0x11,
  0x08,
  0x01,
  0xe0,
  0x02,
  0x80,
  0x03,
  1,
  0x22,
  0,
  2,
  0x11,
  1,
  3,
  0x11,
  1,
]);
const GIF = new Uint8Array([...Buffer.from('GIF89a'), 64, 0, 32, 0, 0, 0, 0]);
const WEBP = new Uint8Array([
  ...Buffer.from('RIFF'),
  30,
  0,
  0,
  0,
  ...Buffer.from('WEBPVP8X'),
  10,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  99,
  0,
  0,
  49,
  0,
  0,
]);
/** A file called .png that is a web page. */
const HTML = new TextEncoder().encode('<!doctype html><script>alert(1)</script>');

const tempDir = () => mkdtempSync(join(tmpdir(), 'signal-uploads-'));

describe('sniffImage and imageSize', () => {
  it('knows the four types by their bytes, and reads their size', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(imageSize(PNG, 'image/png')).toEqual({ width: 1280, height: 720 });
    expect(sniffImage(JPEG)).toBe('image/jpeg');
    expect(imageSize(JPEG, 'image/jpeg')).toEqual({ width: 640, height: 480 });
    expect(sniffImage(GIF)).toBe('image/gif');
    expect(imageSize(GIF, 'image/gif')).toEqual({ width: 64, height: 32 });
    expect(sniffImage(WEBP)).toBe('image/webp');
    expect(imageSize(WEBP, 'image/webp')).toEqual({ width: 100, height: 50 });
  });

  it('refuses what is not one, and a header that does not hold together', () => {
    expect(sniffImage(HTML)).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
    expect(imageSize(PNG.slice(0, 14), 'image/png')).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0x00]), 'image/jpeg')).toBeNull();
  });
});

describe('Uploads', () => {
  it('names a file by its hash, and the same bytes twice are one file', () => {
    const uploads = new Uploads(tempDir());
    const a = uploads.saveImage(PNG, IMAGE_MAX_BYTES);
    const b = uploads.saveImage(PNG, IMAGE_MAX_BYTES);
    if (!a.ok || !b.ok) throw new Error('refused');
    expect(a.upload.id).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(a.fresh).toBe(true);
    expect(b.fresh).toBe(false);
    expect(b.upload.id).toBe(a.upload.id);
    expect(readFileSync(a.upload.path)).toEqual(Buffer.from(PNG));
    expect(uploads.find(a.upload.id)).toEqual({ path: a.upload.path, bytes: PNG.length });
    // As request-work names it in a proposal: the file name without the extension (#105).
    expect(uploads.find(a.upload.id.replace(/\.png$/, ''))).toEqual({
      path: a.upload.path,
      bytes: PNG.length,
    });
  });

  it('finds only ids it could have made', () => {
    const uploads = new Uploads(tempDir());
    expect(uploads.find('../token')).toBeNull();
    expect(uploads.find('a'.repeat(64))).toBeNull();
    expect(uploads.find(`${'a'.repeat(64)}.png`)).toBeNull();
    expect(uploads.find(`${'a'.repeat(64)}.txt`)).toBeNull();
  });

  it('prunes what no run has named for a week, and keeps the rest', async () => {
    const dir = tempDir();
    const uploads = new Uploads(dir);
    const old = uploads.saveImage(PNG, IMAGE_MAX_BYTES);
    const used = uploads.saveImage(GIF, IMAGE_MAX_BYTES);
    const fresh = uploads.saveImage(JPEG, IMAGE_MAX_BYTES);
    const text = uploads.saveText('two\n\nparagraphs');
    if (!old.ok || !used.ok || !fresh.ok) throw new Error('refused');
    const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const p of [old.upload.path, used.upload.path, text]) utimesSync(p, weekAgo, weekAgo);
    writeFileSync(join(dir, 'notes.md'), 'not ours');
    utimesSync(join(dir, 'notes.md'), weekAgo, weekAgo);

    let asked = '';
    const gone = await uploads.prune((since) => {
      asked = since;
      return new Set([used.upload.id]);
    });
    expect(Date.now() - Date.parse(asked)).toBeGreaterThan(6.9 * 24 * 60 * 60 * 1000);
    expect(gone.sort()).toEqual([old.upload.id, text.split('/').pop()].sort());
    expect(existsSync(used.upload.path)).toBe(true);
    expect(existsSync(fresh.upload.path)).toBe(true);
    expect(existsSync(join(dir, 'notes.md'))).toBe(true);
  });

  it('finds the names a run refers to in its args', () => {
    const h = 'f'.repeat(64);
    expect(
      namesIn(JSON.stringify(['-p', `/x shots=["C:/u/${h}.png"] body=@C:/u/${h}.txt`])),
    ).toEqual([`${h}.png`, `${h}.txt`]);
  });
});

describe('inputText with text and images (#104)', () => {
  const skill = {
    name: 'request',
    dashboard: {
      label: 'Request',
      scope: 'project' as const,
      icon: null,
      result: 'json' as const,
      schema: null,
      inputs: [
        { name: 'body', label: 'Request', type: 'text' as const, required: true, maxLength: 2000 },
        { name: 'shots', label: 'Screenshots', type: 'images' as const, required: false, max: 2 },
      ],
    },
  };

  it('keeps a short line inline, quoted', () => {
    const uploads = new Uploads(tempDir());
    expect(inputText(skill, { body: 'make the dot "pulse"' }, uploads)).toBe(
      'body="make the dot \\"pulse\\""',
    );
  });

  it('passes paragraphs as a file, exactly as typed, and images as paths', () => {
    const uploads = new Uploads(tempDir());
    const shot = uploads.saveImage(PNG, IMAGE_MAX_BYTES);
    if (!shot.ok) throw new Error('refused');
    const body =
      'The tray hides the dot.\n\nIt should say "ready" — and keep it\'s quotes & newlines.';
    const text = inputText(skill, { body, shots: [shot.upload.id] }, uploads);
    if (typeof text !== 'string') throw new Error(text.error);
    const m = /^body=@(\S+) shots=(\[.*\])$/.exec(text);
    expect(m).not.toBeNull();
    expect(readFileSync(m![1]!, 'utf8')).toBe(body);
    expect(JSON.parse(m![2]!)).toEqual([shot.upload.path]);
    expect(text).not.toMatch(/\n/);
  });

  it('refuses too long, too many, unknown uploads and a missing required text', () => {
    const uploads = new Uploads(tempDir());
    expect(inputText(skill, { body: 'x'.repeat(2001) }, uploads)).toEqual({
      error: 'Request is 2001 characters, over its 2000 limit',
    });
    expect(inputText(skill, { body: 'hi', shots: ['a', 'b', 'c'] }, uploads)).toEqual({
      error: 'Screenshots takes at most 2 images',
    });
    expect(inputText(skill, { body: 'hi', shots: ['../../token'] }, uploads)).toEqual({
      error: 'Screenshots: no upload ../../token',
    });
    expect(inputText(skill, { body: 'hi', shots: 'x.png' }, uploads)).toEqual({
      error: 'Screenshots is not a valid images',
    });
    expect(inputText(skill, { body: '', shots: [] }, uploads)).toEqual({
      error: 'Request is required',
    });
  });

  it('holds an image to its input’s own maxBytes', () => {
    const uploads = new Uploads(tempDir());
    const shot = uploads.saveImage(PNG, IMAGE_MAX_BYTES);
    if (!shot.ok) throw new Error('refused');
    const tight = {
      ...skill,
      dashboard: {
        ...skill.dashboard,
        inputs: [{ ...skill.dashboard.inputs[1]!, maxBytes: 10 }],
      },
    };
    expect(inputText(tight, { shots: [shot.upload.id] }, uploads)).toEqual({
      error: 'Screenshots: the image is 33 bytes, over the 10 bytes limit',
    });
  });
});

describe('POST /api/uploads', () => {
  const config = loadConfig(['--dev']);
  const base = `http://127.0.0.1:${config.port}/api`;
  const setup = () => {
    const uploads = new Uploads(tempDir());
    const store = Store.open({ path: ':memory:' });
    const calls: (readonly string[])[] = [];
    const claude: Claude = async (args) => {
      calls.push(args);
      return {
        stdout: JSON.stringify({ structured_output: { ok: true } }),
        stderr: '',
        exitCode: 0,
      };
    };
    const app = createApp(config, { store, uploads, claude });
    const upload = (bytes: Uint8Array, name = 'shot.png', token: string | null = config.token) => {
      const form = new FormData();
      form.append('file', new File([bytes], name, { type: 'image/png' }));
      return app.request(`${base}/uploads`, {
        method: 'POST',
        headers: token ? { 'x-signal-token': token } : {},
        body: form,
      });
    };
    return { app, upload, uploads, store, calls };
  };

  it('needs the token', async () => {
    const { upload } = setup();
    expect((await upload(PNG, 'a.png', null)).status).toBe(403);
  });

  it('keeps an image and says where', async () => {
    const { upload } = setup();
    const res = await upload(PNG);
    expect(res.status).toBe(201);
    const body = (await res.json()) as Upload;
    expect(body).toMatchObject({ type: 'image/png', bytes: PNG.length, width: 1280, height: 720 });
    expect(body.path.endsWith(`/${body.id}`)).toBe(true);
    expect((await upload(PNG)).status).toBe(200);
  });

  it('refuses a .png with HTML inside', async () => {
    const { upload, uploads } = setup();
    const res = await upload(HTML, 'innocent.png');
    expect(res.status).toBe(415);
    expect(((await res.json()) as { error: string }).error).toMatch(/not a PNG, JPEG, GIF or WebP/);
    expect(readdirSync(uploads.dir)).toEqual([]);
  });

  it('refuses one over the limit, and says the limit', async () => {
    const { upload } = setup();
    const big = new Uint8Array(IMAGE_MAX_BYTES + 1);
    big.set(PNG);
    const res = await upload(big);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/over the 5 MB limit/);
  });

  it('refuses a JSON body', async () => {
    const { app } = setup();
    const res = await app.request(`${base}/uploads`, {
      method: 'POST',
      headers: { 'x-signal-token': config.token, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(415);
  });

  it('hands a run the paths, and lets claude read where they are', async () => {
    const { app, upload, uploads, store } = setup();
    const skill: Skill = {
      id: 'global:request',
      name: 'request',
      source: 'global',
      projectId: null,
      path: '/x/request/SKILL.md',
      description: null,
      dashboard: {
        label: 'Request',
        scope: 'global',
        icon: null,
        result: 'json',
        schema: join(uploads.dir, '..', 'schema.json'),
        inputs: [
          { name: 'body', label: 'Request', type: 'text', required: true },
          { name: 'shots', label: 'Screenshots', type: 'images', required: false },
        ],
      },
    };
    writeFileSync(skill.dashboard!.schema!, '{"type":"object"}');
    store.publish({ kind: 'skills.synced', upserted: [skill], removed: [] });
    const shot = (await (await upload(PNG)).json()) as Upload;
    const res = await app.request(`${base}/skills/run`, {
      method: 'POST',
      headers: { 'x-signal-token': config.token, 'content-type': 'application/json' },
      body: JSON.stringify({
        skillId: skill.id,
        inputs: { body: 'First paragraph.\n\nSecond paragraph.', shots: [shot.id] },
      }),
    });
    expect(res.status).toBe(202);
    const { run } = (await res.json()) as { run: Run };
    const prompt = run.args[1]!;
    expect(prompt).toMatch(/^\/request body=@\S+\.txt shots=\[".+\.png"\]$/);
    expect(prompt).toContain(shot.path);
    expect(run.args.slice(-2)).toEqual(['--add-dir', uploads.dir]);
  });
});
