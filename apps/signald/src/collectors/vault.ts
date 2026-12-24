import { existsSync, watch, type FSWatcher } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Note, SignalEvent, Snapshot } from '@signal/shared';
import { expandRoot, loadRegistryConfig } from '../registry/config.js';
import { isCloudOnly, readAttributes, slashes, type AttributeReader } from '../vault/attributes.js';
import type { IndexedMeta, IndexedNote, VaultIndex } from '../vault/index.js';
import { fromFilename, parseNote } from '../vault/parse.js';
import { prefixKey, prefixesOf, projectOf, type Prefix } from '../vault/projects.js';
import type { Collector, CollectorContext, Stop } from './collector.js';
import { vaultMissing } from './problems.js';

export interface VaultOptions {
  /** Signal's home, for `config.local.json` (the Vault path and `hydrateVault`). */
  home: string;
  sharedConfigPath?: string;
  /** Overrides the config files, for tests. */
  config?: VaultSettings;
  index: VaultIndex;
  /** Which files are cloud-only. PowerShell on Windows; tests pass their own. */
  attributes?: AttributeReader;
  /** Reads a note's text. Tests count the calls to prove cloud-only notes are never opened. */
  read?: (path: string) => Promise<string>;
  userHome?: string;
  /** How long a burst of fs events settles before the Vault is reconciled. */
  debounceMs?: number;
  /** A full reconcile on a timer, for whatever no watcher saw. */
  rescanMs?: number;
  /** How often to check whether the projects' prefixes changed. */
  prefixCheckMs?: number;
  log?: (message: string) => void;
}

/** The folder to read, null for none; `undefined` while a config file can't be used. */
interface VaultSettings {
  vault: string | null | undefined;
  hydrateVault: boolean;
}

/** What one reconcile did, for the log and for the tests. */
export interface VaultPass {
  files: number;
  cloudOnly: number;
  /** Notes whose text was read this pass. */
  read: number;
  added: number;
  updated: number;
  removed: number;
  ms: number;
}

/**
 * The Vault (DESIGN.md §6, #18): every note's title, date, project and links, and the bodies of
 * the ones on disk, kept current by an fs watch.
 *
 * Each pass lists the folder, asks which files are cloud-only (one batched call, no file
 * opened), and reads only notes whose size or mtime moved. A cloud-only note is listed from its
 * filename and never opened unless `hydrateVault` is on. Notes that appear while watching are
 * `note.added`, which the Stream shows; everything else (the first index, edits, renames,
 * deletes, a note changing project) is one `notes.synced` per pass.
 *
 * It only reads the Vault. It never writes, moves or touches a file there.
 *
 * The folder is the config's, looked up every few seconds, so choosing one, moving it or turning
 * it off in Signal's setup takes effect without a restart. With none set, the index is empty.
 */
export function vaultCollector(options: VaultOptions): Collector {
  const log = options.log ?? ((message) => console.log(`vault: ${message}`));
  const attributes = options.attributes ?? readAttributes;
  const read = options.read ?? ((path) => readFile(path, 'utf8'));
  return {
    name: 'vault',
    async start(ctx) {
      const checkMs = options.prefixCheckMs ?? 5_000;
      const settings = () => options.config ?? readSettings(options.home, options.sharedConfigPath);
      let current: string | null | undefined;
      let stopFolder: Stop | undefined;
      let changing: Promise<void> | undefined;

      const follow = async () => {
        const { vault, hydrateVault } = settings();
        // A half-written config says nothing about the folder: carry on with the last one.
        if (vault === undefined || vault === current) return;
        current = vault;
        await stopFolder?.();
        stopFolder = undefined;
        if (vault === null) forget(ctx, options.index);
        else
          stopFolder = await watchFolder(
            ctx,
            expandRoot(vault, options.userHome),
            hydrateVault,
            checkMs,
          );
      };
      const followSoon = () => {
        changing ??= follow()
          .catch((err) => log(`can't change folder: ${(err as Error).message}`))
          .finally(() => (changing = undefined));
        return changing;
      };
      await followSoon();
      const timer = setInterval(() => {
        // No folder is how it should be, not a source that stopped reporting.
        if (current === null) ctx.health('vault', checkMs).ok();
        void followSoon();
      }, checkMs);
      if (current === null) ctx.health('vault', checkMs).ok();
      return async () => {
        clearInterval(timer);
        await changing;
        await stopFolder?.();
      };
    },
  };

  async function watchFolder(
    ctx: CollectorContext,
    dir: string,
    hydrate: boolean,
    checkMs: number,
  ): Promise<Stop> {
    // #31: the watch keeps the index current, so the Vault is as fresh as its last look at
    // the folder. A folder that's gone (renamed, unplugged) is an error until it's back.
    const health = ctx.health('vault', checkMs);
    let failure: string | null = null;
    let prefixes = prefixesOf(Object.values(ctx.snapshot().projects));
    let watcher: FSWatcher | undefined;
    let timer: NodeJS.Timeout | undefined;
    let running: Promise<void> | undefined;
    let again = false;
    let first = true;
    let stopped = false;

    const pass = async () => {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        do {
          again = false;
          prefixes = prefixesOf(Object.values(ctx.snapshot().projects));
          const result = await reconcile({
            dir,
            hydrate,
            prefixes,
            snapshot: ctx.snapshot(),
            index: options.index,
            attributes,
            read,
            announce: !first,
            publish: (events) => ctx.publish(...events),
            log,
          });
          if (stopped) return;
          if (result && (first || result.added + result.updated + result.removed > 0))
            log(describePass(result, dir, hydrate));
          if (result) first = false;
          failure = null;
        } while (again && !stopped);
      })()
        .catch((err) => {
          failure = (err as Error).message;
          log(`pass failed: ${failure}`);
        })
        .finally(() => (running = undefined));
      return running;
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void pass(), options.debounceMs ?? 250);
    };

    const rewatch = () => {
      if (watcher) return;
      try {
        // Recursive watching is native on Windows and macOS, and on Linux since Node 20.
        const w = watch(dir, { recursive: true }, (_event, file) => {
          if (file === null || /\.md$/i.test(file) || !/\.\w+$/.test(file)) schedule();
        });
        w.on('error', (err) => {
          log(`watch failed: ${err.message}`);
          w.close();
          if (watcher === w) watcher = undefined;
        });
        watcher = w;
      } catch (err) {
        log(`can't watch ${dir}: ${(err as Error).message}; rescanning on a timer only`);
      }
    };

    let present = existsSync(dir);
    if (present) {
      // The first pass runs in the background, so the daemon doesn't wait for the Vault to serve.
      void pass();
      rewatch();
    } else {
      log(`no Vault at ${dir}; set "vault" in config.local.json`);
      health.fail(vaultMissing(dir));
    }
    const rescan = setInterval(
      () => {
        if (present) void pass();
      },
      options.rescanMs ?? 10 * 60_000,
    );
    const prefixCheck = setInterval(() => {
      const now = existsSync(dir);
      if (!now) {
        if (present) log(`the Vault at ${dir} is gone; keeping the index until it's back`);
        present = false;
        watcher?.close();
        watcher = undefined;
        health.fail(vaultMissing(dir));
        return;
      }
      if (!present) {
        // Back (or there at last): look at everything again and watch it.
        present = true;
        log(`the Vault at ${dir} is here; reading it`);
        rewatch();
        void pass().then(() => {
          if (failure === null) health.ok();
        });
        return;
      }
      if (failure !== null)
        health.fail({
          code: 'failed',
          message: `can't read the Vault: ${failure}`,
          hint: 'Check the folder is readable. Signal reads it again every 10 minutes and on any change.',
        });
      else if (!first) health.ok();
      // The registry may name projects after the first pass, or change their prefixes.
      const next = prefixesOf(Object.values(ctx.snapshot().projects));
      if (prefixKey(next) !== prefixKey(prefixes)) void pass();
    }, checkMs);

    return async () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(rescan);
      clearInterval(prefixCheck);
      watcher?.close();
      await running;
    };
  }
}

/** Empties the index: no folder is set any more, and a note Signal can't see isn't shown. */
function forget(ctx: CollectorContext, index: VaultIndex): void {
  const paths = [...new Set([...Object.keys(ctx.snapshot().notes), ...index.meta().keys()])];
  if (paths.length === 0) return;
  index.remove(paths);
  ctx.publish({ kind: 'notes.synced', upserted: [], removed: paths });
}

interface ReconcileInput {
  dir: string;
  hydrate: boolean;
  prefixes: readonly Prefix[];
  snapshot: Snapshot;
  index: VaultIndex;
  attributes: AttributeReader;
  read: (path: string) => Promise<string>;
  /** Publish new notes as `note.added` (watching) rather than in the batch (first pass). */
  announce: boolean;
  publish: (events: SignalEvent[]) => void;
  log: (message: string) => void;
}

/**
 * One pass over the Vault: list, classify, read what changed, then write the index and publish.
 * Returns null, having changed nothing, when it can't tell which files are cloud-only.
 */
export async function reconcile(input: ReconcileInput): Promise<VaultPass | null> {
  const started = performance.now();
  const dir = slashes(resolve(input.dir));
  const files = await listNotes(dir);
  const attrs = await input.attributes(dir);
  if (attrs === null) {
    // Without attributes a read might download a note, so this pass reads nothing.
    input.log('could not read file attributes; skipping this pass so nothing is downloaded');
    return null;
  }
  const known = input.index.meta();
  const before = input.snapshot.notes;

  const indexed: (IndexedNote | undefined)[] = [];
  const notes: (Note | undefined)[] = [];
  const reassigned: string[] = [];
  const sizes = new Map<string, number>();
  let cloudOnly = 0;
  let readCount = 0;
  // Sixteen files at a time; results land at their file's position, so the order is the
  // folder's whatever finishes first.
  await eachLimit(files, 16, async (file, i) => {
    const st = await stat(file).catch(() => null);
    if (!st) return;
    sizes.set(file, st.size);
    const cloud = isCloudOnly(attrs.get(file));
    if (cloud) cloudOnly++;
    const openIt = !cloud || input.hydrate;
    const meta = known.get(file);
    const unchanged = meta !== undefined && sameFile(meta, st.size, st.mtimeMs, cloud, openIt);

    let title: string;
    let date: string | null;
    if (unchanged && before[file]) ({ title, date } = before[file]);
    else if (openIt) {
      let text: string;
      try {
        text = await input.read(file);
      } catch (err) {
        input.log(`can't read ${file}: ${(err as Error).message}`);
        return;
      }
      readCount++;
      const parsed = parseNote(file, text);
      ({ title, date } = parsed);
      indexed[i] = {
        path: file,
        title,
        body: parsed.body,
        bodyIndexed: true,
        cloudOnly: cloud,
        size: st.size,
        mtimeMs: st.mtimeMs,
        frontmatter: parsed.frontmatter,
        wikiLinks: parsed.wikiLinks,
        mentions: parsed.mentions,
      };
    } else {
      // Cloud-only and not hydrating: the filename is all there is, and it is enough to list.
      const facts = fromFilename(file);
      ({ title, date } = facts);
      if (!unchanged)
        indexed[i] = {
          path: file,
          title,
          body: '',
          bodyIndexed: false,
          cloudOnly: true,
          size: st.size,
          mtimeMs: st.mtimeMs,
          frontmatter: null,
          wikiLinks: [],
          mentions: facts.mentions,
        };
    }
    const note: Note = {
      path: file,
      title,
      date,
      projectId: projectOf(title, input.prefixes),
      cloudOnly: cloud,
      mtime: new Date(st.mtimeMs).toISOString(),
    };
    const prior = before[file];
    if (!prior || !sameNote(prior, note)) notes[i] = note;
    if (prior && unchanged && prior.projectId !== note.projectId) reassigned.push(file);
  });

  const present = new Set(files);
  const gone = [...new Set([...Object.keys(before), ...known.keys()])].filter(
    (p) => !present.has(p),
  );

  // A rename shows as one note gone and one new with the same size in the same pass: that's
  // the same note, so it isn't announced as new.
  const goneSizes = new Map<number, number>();
  for (const p of gone) {
    const size = known.get(p)?.size;
    if (size !== undefined) goneSizes.set(size, (goneSizes.get(size) ?? 0) + 1);
  }
  const fresh: Note[] = [];
  const synced: Note[] = [];
  for (const note of notes) {
    if (!note) continue;
    const isNew = !before[note.path] && !known.has(note.path);
    const size = sizes.get(note.path);
    const renamed = isNew && size !== undefined && (goneSizes.get(size) ?? 0) > 0;
    if (renamed) goneSizes.set(size, goneSizes.get(size)! - 1);
    (isNew && input.announce && !renamed ? fresh : synced).push(note);
  }

  input.index.write(indexed.filter((n) => n !== undefined));
  input.index.remove(gone);
  input.index.rederive(reassigned);
  const events: SignalEvent[] = [];
  if (synced.length > 0 || gone.length > 0)
    events.push({ kind: 'notes.synced', upserted: synced, removed: gone });
  for (const note of fresh) events.push({ kind: 'note.added', note });
  if (events.length > 0) input.publish(events);

  return {
    files: files.length,
    cloudOnly,
    read: readCount,
    added: fresh.length,
    updated: synced.length,
    removed: gone.length,
    ms: Math.round(performance.now() - started),
  };
}

/** Every `.md` under `dir`, skipping dot folders (`.obsidian`, `.trash`), with `/` separators. */
export async function listNotes(folder: string): Promise<string[]> {
  const dir = slashes(resolve(folder));
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /\.md$/i.test(e.name))
    .map((e) => slashes(join(e.parentPath, e.name)))
    .filter(
      (p) =>
        !p
          .slice(dir.length)
          .split('/')
          .some((part) => part.startsWith('.')),
    )
    .sort();
}

/** Runs `fn` over `items`, at most `limit` at once. */
async function eachLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, i: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function sameFile(
  meta: IndexedMeta,
  size: number,
  mtimeMs: number,
  cloud: boolean,
  openIt: boolean,
): boolean {
  return (
    meta.size === size &&
    meta.mtimeMs === mtimeMs &&
    meta.cloudOnly === cloud &&
    meta.bodyIndexed === openIt
  );
}

function sameNote(a: Note, b: Note): boolean {
  return (
    a.title === b.title &&
    a.date === b.date &&
    a.projectId === b.projectId &&
    a.cloudOnly === b.cloudOnly &&
    a.mtime === b.mtime
  );
}

function describePass(p: VaultPass, dir: string, hydrate: boolean): string {
  const cloud = hydrate ? 'hydrating' : 'bodies left alone';
  return (
    `${p.files} notes in ${dir} (${p.cloudOnly} cloud-only, ${cloud}); read ${p.read}, ` +
    `${p.added} new, ${p.updated} updated, ${p.removed} removed in ${p.ms} ms`
  );
}

function readSettings(home: string, sharedPath?: string): VaultSettings {
  const { config, problems } = loadRegistryConfig(home, sharedPath);
  const { vault, hydrateVault } = config;
  return { vault: vault === null && problems.length > 0 ? undefined : vault, hydrateVault };
}
