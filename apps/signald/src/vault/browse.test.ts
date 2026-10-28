import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VAULT_HIGHLIGHT, type VaultNoteAnswer, type VaultSearchHit } from '@signal/shared';
import { createApp } from '../app.js';
import { reconcile } from '../collectors/vault.js';
import { loadConfig } from '../config.js';
import { Store } from '../store/store.js';
import { FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, slashes } from './attributes.js';
import { obsidianLink, obsidianUri, resolveWikiLink, vaultFile, vaultName } from './browse.js';
import { VaultIndex } from './index.js';
import { HIGHLIGHT, vaultQuery } from './query.js';

const ROOT = "C:/Users/chris/OneDrive/Documents/Claude's Vault";

describe('obsidianUri', () => {
  it('escapes the apostrophe and spaces in the vault name, and everything in the file', () => {
    expect(obsidianUri("Claude's Vault", 'Signal - M3 the Vault indexer - 2026-10-28')).toBe(
      'obsidian://open?vault=Claude%27s%20Vault&file=Signal%20-%20M3%20the%20Vault%20indexer%20-%202026-10-28',
    );
  });

  it('escapes what encodeURIComponent leaves alone, and what would end the query', () => {
    const uri = obsidianUri('V', "Capitol (#557) & grass! 50% *done* = it's/sub?x#y");
    expect(uri).toBe(
      'obsidian://open?vault=V&file=Capitol%20%28%23557%29%20%26%20grass%21%2050%25%20%2Adone%2A%20%3D%20it%27s%2Fsub%3Fx%23y',
    );
    // Round trip: what Obsidian decodes is exactly the file.
    const file = new URL(uri.replace('obsidian://', 'http://x/')).searchParams.get('file');
    expect(file).toBe("Capitol (#557) & grass! 50% *done* = it's/sub?x#y");
  });

  it('keeps non-ASCII titles as UTF-8 escapes', () => {
    expect(obsidianUri('V', 'Soba 소바 — notes')).toBe(
      'obsidian://open?vault=V&file=Soba%20%EC%86%8C%EB%B0%94%20%E2%80%94%20notes',
    );
  });
});

describe('obsidianLink', () => {
  it('opens a note whose name Obsidian can take as a link', () => {
    expect(obsidianLink("Claude's Vault", 'The Capitol Project - 2026-01-31')).toEqual({
      uri: 'obsidian://open?vault=Claude%27s%20Vault&file=The%20Capitol%20Project%20-%202026-01-31',
      opens: 'note',
    });
  });

  it('searches for exactly the note when its name has a #, which open would cut at', () => {
    const link = obsidianLink(
      "Claude's Vault",
      "The Capitol - the ledger's gate is per test (#569) - 2026-10-28",
    );
    expect(link).toEqual({
      uri: 'obsidian://search?vault=Claude%27s%20Vault&query=path%3A%22The%20Capitol%20-%20the%20ledger%27s%20gate%20is%20per%20test%20%28%23569%29%20-%202026-10-28.md%22',
      opens: 'search',
    });
    const query = new URL(link.uri.replace('obsidian://', 'http://x/')).searchParams.get('query');
    expect(query).toBe(`path:"The Capitol - the ledger's gate is per test (#569) - 2026-10-28.md"`);
  });
});

describe('vaultName and vaultFile', () => {
  it('names the vault after its folder', () => {
    expect(vaultName(ROOT)).toBe("Claude's Vault");
    expect(vaultName("C:\\Users\\chris\\OneDrive\\Documents\\Claude's Vault\\")).toBe(
      "Claude's Vault",
    );
  });

  it('gives the path inside the vault, without .md, ignoring the case of the root', () => {
    expect(vaultFile(ROOT, `${ROOT}/Signal - a note - 2026-10-28.md`)).toBe(
      'Signal - a note - 2026-10-28',
    );
    expect(vaultFile(ROOT, `${ROOT.toLowerCase()}/Projects/Plan.md`)).toBe('Projects/Plan');
    expect(vaultFile(ROOT, 'D:/elsewhere/Stray.md')).toBe('Stray');
  });
});

describe('resolveWikiLink', () => {
  const paths = [
    `${ROOT}/About Chris.md`,
    `${ROOT}/Plan.md`,
    `${ROOT}/Projects/Plan.md`,
    `${ROOT}/Projects/Capitol/Plan.md`,
    `${ROOT}/Archive/Old/Plan.md`,
    `${ROOT}/Signal - M3 the Vault indexer - 2026-10-28.md`,
    `${ROOT}/image.png.md.bak`,
  ];
  const from = (rel: string) => `${ROOT}/${rel}`;
  const resolve = (ref: string, at = 'Elsewhere.md') => resolveWikiLink(ref, from(at), paths, ROOT);

  it('finds a note by its file name, ignoring case and a written .md', () => {
    expect(resolve('about chris')).toBe(`${ROOT}/About Chris.md`);
    expect(resolve('About Chris.md')).toBe(`${ROOT}/About Chris.md`);
    expect(resolve('Signal - M3 the Vault indexer - 2026-10-28')).toBe(
      `${ROOT}/Signal - M3 the Vault indexer - 2026-10-28.md`,
    );
  });

  it('prefers the linking note’s folder, then the exact vault path, then the shortest path', () => {
    expect(resolve('Plan')).toBe(`${ROOT}/Plan.md`); // its whole path is `Plan`
    expect(resolve('Plan', 'Archive/Notes.md')).toBe(`${ROOT}/Plan.md`);
    expect(resolve('Plan', 'Projects/Capitol/Notes.md')).toBe(`${ROOT}/Projects/Capitol/Plan.md`);
    expect(resolve('Capitol/Plan')).toBe(`${ROOT}/Projects/Capitol/Plan.md`);
    expect(resolve('Old/Plan')).toBe(`${ROOT}/Archive/Old/Plan.md`);
    expect(resolve('/Projects/Plan')).toBe(`${ROOT}/Projects/Plan.md`);
  });

  it('answers null for a note the vault does not have, or a partial name', () => {
    expect(resolve('Nobody')).toBeNull();
    expect(resolve('lan')).toBeNull(); // "Plan" ends in it, but not at a segment boundary
    expect(resolve('  ')).toBeNull();
    expect(resolve('image.png')).toBeNull();
  });
});

describe('the highlight marks', () => {
  it('are the same on both sides', () => {
    expect(VAULT_HIGHLIGHT).toEqual(HIGHLIGHT);
  });
});

// The routes, over a fixture Vault (never the real one): two local notes and a cloud-only one.
describe('GET /api/vault/note and /api/vault/search', () => {
  let dir: string;
  let home: string;
  let store: Store;
  const opened: string[] = [];
  const file = (name: string) => slashes(join(dir, name));
  const CLOUD = 'Signal - archived plan (#12) - 2026-01-01.md';

  beforeAll(async () => {
    dir = slashes(join(mkdtempSync(join(tmpdir(), 'signal-browse-')), "Claude's Vault"));
    mkdirSync(join(dir, 'Projects'), { recursive: true });
    home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    writeFileSync(join(home, 'config.local.json'), JSON.stringify({ vault: dir }));
    writeFileSync(
      join(dir, 'Signal - the Field (#10) - 2026-10-27.md'),
      '# Field\n\nFixes #10. See [[About Chris|me]], [[Projects/Plan#Goals]] and [[Missing]].',
    );
    writeFileSync(join(dir, 'Projects', 'Plan.md'), 'Faucets and grass.');
    writeFileSync(join(dir, 'About Chris.md'), 'Likes faucets.');
    writeFileSync(join(dir, CLOUD), 'SECRET BODY');
    store = Store.open({ path: ':memory:' });
    await reconcile({
      dir,
      hydrate: false,
      prefixes: [{ projectId: 'chrischaps/dashboard', prefix: 'Signal ', guessed: false }],
      snapshot: store.snapshot(),
      index: new VaultIndex(store.db),
      attributes: async () =>
        new Map([[file(CLOUD), 0x420 | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS]]),
      read: async (path) => {
        opened.push(path);
        return readFile(path, 'utf8');
      },
      announce: false,
      publish: (events) => store.publishAll(events),
      log: () => {},
    });
  });

  afterAll(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  const app = () => {
    const config = {
      ...loadConfig(['--dev']),
      home,
      sharedConfigPath: join(home, 'no-shared.json'),
    };
    const at = (path: string) => `http://127.0.0.1:${config.port}${path}`;
    const instance = createApp(config, { store, vault: vaultQuery(store.db, { hydrate: false }) });
    const headers = { 'x-signal-token': config.token };
    return {
      get: (path: string, withToken = true) =>
        instance.request(at(path), withToken ? { headers } : {}),
    };
  };

  it('needs the token, GETs included', async () => {
    const { get } = app();
    const path = encodeURIComponent(file('About Chris.md'));
    expect((await get(`/api/vault/note?path=${path}`, false)).status).toBe(403);
    expect((await get('/api/vault/search?q=faucet', false)).status).toBe(403);
  });

  it('answers a note with its links resolved and its Obsidian link', async () => {
    const { get } = app();
    const res = await get(
      `/api/vault/note?path=${encodeURIComponent(file('Signal - the Field (#10) - 2026-10-27.md'))}`,
    );
    expect(res.status).toBe(200);
    const answer = (await res.json()) as VaultNoteAnswer;
    expect(answer).toMatchObject({ state: 'ok', note: { title: 'Signal - the Field (#10)' } });
    expect(answer.state === 'ok' && answer.body).toContain('Fixes #10.');
    expect(answer.links).toEqual([
      { ref: 'About Chris', path: file('About Chris.md') },
      { ref: 'Missing', path: null },
      { ref: 'Projects/Plan', path: file('Projects/Plan.md') },
    ]);
    // "(#10)" has a #, so the link is Obsidian's search on exactly this note (see obsidianLink).
    expect(answer).toMatchObject({
      obsidianOpens: 'search',
      obsidian:
        'obsidian://search?vault=Claude%27s%20Vault&query=path%3A%22Signal%20-%20the%20Field%20%28%2310%29%20-%202026-10-27.md%22',
    });
    const plain = (await (
      await get(`/api/vault/note?path=${encodeURIComponent(file('About Chris.md'))}`)
    ).json()) as VaultNoteAnswer;
    expect(plain).toMatchObject({
      obsidianOpens: 'note',
      obsidian: 'obsidian://open?vault=Claude%27s%20Vault&file=About%20Chris',
    });
  });

  it('answers a cloud-only note by title, without reading it', async () => {
    const { get } = app();
    const res = await get(`/api/vault/note?path=${encodeURIComponent(file(CLOUD))}`);
    expect(res.status).toBe(200);
    const answer = (await res.json()) as VaultNoteAnswer;
    expect(answer).toMatchObject({
      state: 'cloud-only',
      note: { title: 'Signal - archived plan (#12)', cloudOnly: true },
      links: [],
    });
    expect(answer).not.toHaveProperty('body');
    expect(answer.obsidian).toContain('path%3A%22Signal%20-%20archived%20plan%20%28%2312%29');
    expect(opened).not.toContain(file(CLOUD));
  });

  it('refuses a path the index does not hold, even one that exists', async () => {
    const { get } = app();
    expect(
      (await get(`/api/vault/note?path=${encodeURIComponent(join(home, 'config.local.json'))}`))
        .status,
    ).toBe(404);
    expect((await get('/api/vault/note')).status).toBe(400);
  });

  it('searches every note, or one project’s', async () => {
    const { get } = app();
    const all = (await (await get('/api/vault/search?q=faucet')).json()) as VaultSearchHit[];
    expect(all.map((h) => h.note.title).sort()).toEqual(['About Chris', 'Plan']);
    expect(all[0]!.snippet).toContain(`${VAULT_HIGHLIGHT.open}`);
    const mine = (await (
      await get('/api/vault/search?q=field&projectId=chrischaps%2Fdashboard')
    ).json()) as VaultSearchHit[];
    expect(mine.map((h) => h.note.title)).toEqual(['Signal - the Field (#10)']);
    expect(await (await get('/api/vault/search?q=SECRET')).json()).toEqual([]);
    expect(await (await get('/api/vault/search?q=')).json()).toEqual([]);
  });
});
