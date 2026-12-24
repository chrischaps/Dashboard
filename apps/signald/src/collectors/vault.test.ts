import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Patch, Project } from '@signal/shared';
import { Store } from '../store/store.js';
import {
  FILE_ATTRIBUTE_OFFLINE,
  FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
  slashes,
} from '../vault/attributes.js';
import { VaultIndex } from '../vault/index.js';
import { vaultQuery } from '../vault/query.js';
import { contextFor } from './collector.js';
import { reconcile, vaultCollector } from './vault.js';

// A fixture Vault, never the real one: three local notes, one cloud-only, one in .obsidian.
let dir: string;
let store: Store;
let index: VaultIndex;
/** Paths the collector opened. A cloud-only note must never be one of them. */
let opened: string[];
/** The attributes the fake `attrib` reports, by file name. */
let cloud: Map<string, number>;

const SIGNAL: Project = {
  id: 'chrischaps/dashboard',
  name: 'Signal',
  path: 'C:/dev/Dashboard',
  remote: 'https://github.com/chrischaps/Dashboard',
  aliases: ['Signal ', 'Dashboard '],
  hidden: false,
  links: [],
};

const file = (name: string) => slashes(join(dir, name));
const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
const attributes = async (root: string) =>
  new Map([...cloud].map(([name, bits]) => [slashes(join(root, name)), bits]));
const read = async (path: string) => {
  opened.push(path);
  return readFile(path, 'utf8');
};

function pass(hydrate = false, announce = true) {
  return reconcile({
    dir: slashes(dir),
    hydrate,
    prefixes: [{ projectId: SIGNAL.id, prefix: 'Signal ', guessed: false }],
    snapshot: store.snapshot(),
    index,
    attributes,
    read,
    announce,
    publish: (events) => store.publishAll(events),
    log: () => {},
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'signal-vault-'));
  store = Store.open({ path: ':memory:' });
  index = new VaultIndex(store.db);
  opened = [];
  write('Signal - the Field (#10) - 2026-10-27.md', '# Field\n\nFixes #10. See [[About Chris]].');
  write('About Chris.md', '---\nrole: maker\n---\nLikes faucets.');
  write('2026-02-05 Flint Audio System.md', 'Mixing #3.');
  // Cloud-only: its text must stay unread. The body here is only so a slip would be visible.
  write('Signal - archived plan (#12) - 2026-01-01.md', 'SECRET BODY mentions #99');
  mkdirSync(join(dir, '.obsidian'));
  write('.obsidian/workspace.md', 'not a note');
  cloud = new Map([
    ['Signal - archived plan (#12) - 2026-01-01.md', 0x420 | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS],
    ['About Chris.md', 0x420], // ReparsePoint|Archive alone is a local OneDrive file
  ]);
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the Vault collector', () => {
  it('indexes every note and lists cloud-only ones by title without opening them', async () => {
    const result = await pass(false, false);
    expect(result).toMatchObject({ files: 4, cloudOnly: 1, read: 3, added: 0, updated: 4 });
    expect(opened).not.toContain(file('Signal - archived plan (#12) - 2026-01-01.md'));

    const notes = store.snapshot().notes;
    expect(Object.keys(notes)).toHaveLength(4);
    expect(notes[file('Signal - archived plan (#12) - 2026-01-01.md')]).toMatchObject({
      title: 'Signal - archived plan (#12)',
      date: '2026-01-01',
      projectId: SIGNAL.id,
      cloudOnly: true,
    });
    expect(notes[file('About Chris.md')]).toMatchObject({ projectId: null, cloudOnly: false });

    const q = vaultQuery(store.db, { hydrate: false });
    expect(q.noteBody(file('Signal - archived plan (#12) - 2026-01-01.md'))).toEqual({
      ok: false,
      reason: 'cloud-only',
    });
    expect(q.noteBody(file('About Chris.md'))).toMatchObject({
      ok: true,
      body: 'Likes faucets.',
      frontmatter: { role: 'maker' },
    });
    expect(q.noteBody(file('nope.md'))).toEqual({ ok: false, reason: 'missing' });
    // The cloud-only note's title is searchable and its (#12) counts; its body's #99 was never seen.
    expect(q.search('archived').map((h) => h.note.title)).toEqual(['Signal - archived plan (#12)']);
    expect(q.search('SECRET')).toEqual([]);
    expect(q.mentionsOf(12).map((m) => [m.note.title, m.inTitle, m.paren])).toEqual([
      ['Signal - archived plan (#12)', true, true],
    ]);
    expect(q.mentionsOf(99)).toEqual([]);
    expect(
      q
        .mentionsOf(10)
        .map((m) => m.inTitle)
        .sort(),
    ).toEqual([false, true]);
    expect(q.wikiBacklinks('about chris').map((n) => n.title)).toEqual([
      'Signal - the Field (#10)',
    ]);
    expect(q.notesByProject(SIGNAL.id).map((n) => n.date)).toEqual(['2026-10-27', '2026-01-01']);
    expect(q.search('faucet')[0]?.snippet).toBe('Likes ⟦faucets⟧.');
  });

  it('treats the OFFLINE attribute (attrib O) as cloud-only too', async () => {
    cloud.set('About Chris.md', FILE_ATTRIBUTE_OFFLINE);
    await pass(false, false);
    expect(opened).not.toContain(file('About Chris.md'));
    expect(store.snapshot().notes[file('About Chris.md')]?.cloudOnly).toBe(true);
  });

  it('reads cloud-only notes when hydrateVault is on', async () => {
    await pass(true, false);
    expect(opened).toContain(file('Signal - archived plan (#12) - 2026-01-01.md'));
    const q = vaultQuery(store.db, { hydrate: true });
    expect(q.noteBody(file('Signal - archived plan (#12) - 2026-01-01.md'))).toMatchObject({
      ok: true,
      body: 'SECRET BODY mentions #99',
    });
  });

  it('reads nothing when it cannot tell which notes are cloud-only', async () => {
    const result = await reconcile({
      dir: slashes(dir),
      hydrate: false,
      prefixes: [],
      snapshot: store.snapshot(),
      index,
      attributes: async () => null,
      read,
      announce: false,
      publish: (events) => store.publishAll(events),
      log: () => {},
    });
    expect(result).toBeNull();
    expect(opened).toEqual([]);
    expect(store.snapshot().notes).toEqual({});
  });

  it('reads only what changed, announces new notes, and handles renames and deletes', async () => {
    await pass(false, false);
    opened = [];
    expect(await pass()).toMatchObject({ read: 0, added: 0, updated: 0, removed: 0 });

    const patches: Patch[] = [];
    store.subscribe((p) => patches.push(p));
    write('Signal - a new idea - 2026-10-28.md', 'Fresh, for #18.');
    renameSync(join(dir, 'About Chris.md'), join(dir, 'About Chris (renamed).md'));
    cloud.delete('About Chris.md');
    unlinkSync(join(dir, '2026-02-05 Flint Audio System.md'));
    expect(await pass()).toMatchObject({ added: 1, updated: 1, removed: 2 });

    // Only the new note reaches the Stream; the rename and the delete are one quiet batch.
    expect(patches.map((p) => p.event.kind)).toEqual(['notes.synced', 'note.added']);
    const synced = patches[0]!.event;
    expect(synced.kind === 'notes.synced' && synced.upserted.map((n) => n.title)).toEqual([
      'About Chris (renamed)',
    ]);
    expect(patches[1]!.entry.summary).toBe('note: Signal - a new idea');
    expect(Object.keys(store.snapshot().notes)).toHaveLength(4);
    expect(vaultQuery(store.db, { hydrate: false }).search('Flint')).toEqual([]);
  });

  it('re-assigns notes when the projects arrive after the first pass', async () => {
    const base = { projectId: SIGNAL.id, prefix: 'Signal ', guessed: false };
    await reconcile({
      dir: slashes(dir),
      hydrate: false,
      prefixes: [],
      snapshot: store.snapshot(),
      index,
      attributes,
      read,
      announce: false,
      publish: (events) => store.publishAll(events),
      log: () => {},
    });
    expect(Object.values(store.snapshot().notes).every((n) => n.projectId === null)).toBe(true);
    opened = [];
    const rederived: string[] = [];
    index.derive((_db, changed) => rederived.push(...changed));
    const result = await reconcile({
      dir: slashes(dir),
      hydrate: false,
      prefixes: [base],
      snapshot: store.snapshot(),
      index,
      attributes,
      read,
      announce: true,
      publish: (events) => store.publishAll(events),
      log: () => {},
    });
    expect(result).toMatchObject({ read: 0, added: 0, updated: 2 });
    expect(rederived.sort()).toEqual([
      file('Signal - archived plan (#12) - 2026-01-01.md'),
      file('Signal - the Field (#10) - 2026-10-27.md'),
    ]);
  });

  it('watches the folder and publishes a new note as note.added', async () => {
    store.publish({ kind: 'project.upserted', project: SIGNAL });
    // The first pass indexes what's there without announcing it, in the background. A note
    // written while it's still scanning (a slow CI runner) is indexed silently, so the test
    // waits for that pass, which always logs, before it writes.
    let firstPassDone: () => void = () => {};
    const firstPass = new Promise<void>((resolve) => (firstPassDone = resolve));
    const collector = vaultCollector({
      home: dir,
      config: { vault: dir, hydrateVault: false },
      index,
      attributes,
      read,
      debounceMs: 50,
      log: () => firstPassDone(),
    });
    const stop = await collector.start(contextFor(store, 'vault'));
    try {
      await firstPass;
      const added = new Promise<Patch>((resolve) =>
        store.subscribe((p) => p.event.kind === 'note.added' && resolve(p)),
      );
      const at = performance.now();
      write('Signal - watched - 2026-10-28.md', 'hello');
      const patch = await added;
      expect(performance.now() - at).toBeLessThan(5000);
      expect(patch.event.kind === 'note.added' && patch.event.note).toMatchObject({
        title: 'Signal - watched',
        projectId: SIGNAL.id,
      });
    } finally {
      await stop();
    }
  });
});

describe('a Vault folder that goes away (#31)', () => {
  const until = async (check: () => boolean, ms = 5000) => {
    const end = performance.now() + ms;
    while (!check()) {
      if (performance.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('is an error with the fix while renamed, and reads again when it is back', async () => {
    const collector = vaultCollector({
      home: dir,
      config: { vault: dir, hydrateVault: false },
      index,
      attributes,
      read,
      debounceMs: 20,
      prefixCheckMs: 40,
      log: () => {},
    });
    const stop = await collector.start(contextFor(store, 'vault'));
    const away = `${dir}-renamed`;
    try {
      await until(() => store.sourceHealth().vault?.state === 'ok');
      expect(Object.keys(store.snapshot().notes)).toHaveLength(4);

      renameSync(dir, away);
      await until(() => store.sourceHealth().vault?.state === 'error');
      expect(store.sourceHealth().vault?.problem).toMatchObject({
        code: 'missing',
        hint: expect.stringContaining('Set up Signal'),
      });
      // What was indexed stays on screen, marked by its age, rather than vanishing.
      expect(Object.keys(store.snapshot().notes)).toHaveLength(4);

      renameSync(away, dir);
      await until(() => store.sourceHealth().vault?.state === 'ok');
      expect(
        store
          .snapshot()
          .stream.map((e) => e.summary)
          .slice(0, 2),
      ).toEqual(['Vault reads again', `Vault: no Vault folder at ${slashes(dir)}`]);
    } finally {
      await stop();
      if (existsSync(away)) renameSync(away, dir);
    }
  });

  it('starts as an error when the folder was never there', async () => {
    const missing = join(dir, 'nope');
    const stop = await vaultCollector({
      home: dir,
      config: { vault: missing, hydrateVault: false },
      index,
      prefixCheckMs: 1000,
      log: () => {},
    }).start(contextFor(store, 'vault'));
    expect(store.sourceHealth().vault).toMatchObject({ state: 'error', okAt: null });
    await stop();
  });
});

describe('choosing the Vault while Signal runs', () => {
  const until = async (check: () => boolean, ms = 5000) => {
    const end = performance.now() + ms;
    while (!check()) {
      if (performance.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('reads one once it is set, keeps it through a broken config, and forgets it when unset', async () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-vault-home-'));
    const say = (text: string) => writeFileSync(join(home, 'config.local.json'), text);
    const notes = () => Object.keys(store.snapshot().notes).length;
    say('{ "roots": ["~/dev"] }');
    const stop = await vaultCollector({
      home,
      index,
      attributes,
      read,
      debounceMs: 20,
      prefixCheckMs: 40,
      log: () => {},
    }).start(contextFor(store, 'vault'));
    try {
      // None set is how it should be, not a failure.
      expect(store.sourceHealth().vault).toMatchObject({ state: 'ok', problem: null });
      expect(notes()).toBe(0);
      say(JSON.stringify({ vault: dir }));
      await until(() => notes() === 4);
      say('{ "vault": ');
      await new Promise((r) => setTimeout(r, 200));
      expect(notes()).toBe(4);
      say(JSON.stringify({ vault: null }));
      await until(() => notes() === 0);
      expect(index.meta().size).toBe(0);
    } finally {
      await stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('hydrateVault', () => {
  it('is off unless a config file says true or false', async () => {
    const { BUILT_IN_CONFIG, validateConfigLayer } = await import('../registry/config.js');
    expect(BUILT_IN_CONFIG.hydrateVault).toBe(false);
    expect(validateConfigLayer({ hydrateVault: true })).toEqual({
      ok: true,
      layer: { hydrateVault: true },
    });
    expect(validateConfigLayer({ hydrateVault: 'yes' })).toEqual({
      ok: false,
      errors: ['hydrateVault must be true or false'],
    });
  });
});
