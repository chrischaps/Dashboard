import { execaSync } from 'execa';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  TOKEN_HEADER,
  type RequestFileStarted,
  type RequestFiling,
  type RequestProposal,
} from '@signal/shared';
import { INTERRUPTED_FILING, endInterruptedActions } from '../actions/interrupted.js';
import { runsOf } from '../actions/runs.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { fakeGitHub, type FakeOptions } from '../requests/fake-github.js';
import { FILER_PATH, loadFiler, template } from '../requests/filer.js';
import { RequestRecords } from '../requests/record.js';
import { Store } from '../store/store.js';
import { Uploads } from '../uploads/uploads.js';

/** The repo as `gh` spells it, which is how the skill writes `request.project`. */
const ID = 'chrischaps/Dashboard';
/** The project as Signal knows it: `repoId` lowercases. */
const PROJECT = ID.toLowerCase();
const filer = await loadFiler();
const skill = (path: string) => new URL(`../../../../skills/request-work/${path}`, import.meta.url);

/**
 * The worked example (#103) as a chain: an epic and three tickets where b waits on a and c on
 * b, so filing makes three sub-issues and two blocked-by links. Images only when asked.
 */
function chain(images = false): RequestProposal {
  const p = JSON.parse(
    readFileSync(skill('examples/pin-projects.json'), 'utf8'),
  ) as RequestProposal;
  p.tickets[2]!.dependsOn = ['b'];
  if (!images) {
    p.request.images = [];
    p.tickets[1]!.images = [];
  }
  return p;
}
const hashOf = (p: RequestProposal) => filer.proposalHash(p, template);

/** A tiny PNG, as uploads.ts sniffs one: the signature and an IHDR saying 4×3. */
function png(): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
  b.set(
    [...'IHDR'].map((c) => c.charCodeAt(0)),
    12,
  );
  new DataView(b.buffer).setUint32(16, 4);
  new DataView(b.buffer).setUint32(20, 3);
  return b;
}

function setup(options: FakeOptions = {}, db = ':memory:') {
  const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
  const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
  const store = Store.open({ path: db });
  store.publish({
    kind: 'project.upserted',
    project: {
      id: PROJECT,
      name: 'Signal',
      path: 'C:/dev/Dashboard',
      remote: `https://github.com/${ID}.git`,
      aliases: [],
      hidden: false,
      links: [],
    },
  });
  const github = fakeGitHub(ID, { labels: ['ui', 'daemon', 'bug'], ...options });
  const uploads = new Uploads(join(home, 'uploads'));
  const app = createApp(config, { store, gh: github.gh, uploads, filing: { pause: 0 } });
  const post = (body: unknown, token = config.token) =>
    app.request(`http://127.0.0.1:${config.port}/api/requests/file`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** Files `p` with the hash given (its own by default) and waits for the run to end. */
  const file = async (p: RequestProposal, hash = hashOf(p)) => {
    const res = await post({ proposal: p, hash });
    expect(res.status).toBe(202);
    const started = (await res.json()) as RequestFileStarted;
    await vi.waitFor(() => expect(store.run(started.runId)?.status).not.toBe('running'));
    const run = store.run(started.runId)!;
    return { started, run, result: run.result as RequestFiling };
  };
  return { app, post, file, store, github, uploads, config };
}

describe('POST /api/requests/file', () => {
  it('files an epic and its tickets in order, linked, labelled, and announced', async () => {
    const { file, github, store } = setup();
    const p = chain();
    const { run, result } = await file(p);

    expect(run.status).toBe('done');
    expect(result.done).toBe(true);
    // The epic first, then a, b, c: each after what it depends on.
    expect([...github.issues.values()].map((i) => i.title)).toEqual([
      'Pinned projects on the Field',
      'Store a pin per project',
      'Pinned panes hold the front of the Field',
      'Pinned projects first in the phone list',
    ]);
    expect(result.epic).toMatchObject({ key: 'epic', n: 1 });
    expect(result.tickets.map((t) => [t.key, t.n])).toEqual([
      ['a', 2],
      ['b', 3],
      ['c', 4],
    ]);

    // GitHub's own relations: three sub-issues of the epic, two blocked-by links.
    const [epic, a, b, c] = [1, 2, 3, 4].map((n) => github.issues.get(n)!);
    expect(epic!.subIssues).toEqual([a!.id, b!.id, c!.id]);
    expect(b!.blockedBy).toEqual([a!.id]);
    expect(c!.blockedBy).toEqual([b!.id]);
    expect(result.links).toEqual({ subIssues: 3, blockedBy: 2 });

    // And the text lines, with real numbers, settled once every number was known.
    expect(c!.body).toContain('### Depends on\n#3.\n\n### Related\nPart of #1.');
    expect(a!.body).toContain('### Depends on\nNothing.\n\n### Related\nPart of #1. Blocks #3.');
    expect(epic!.body).toContain('| A | #2 Store a pin per project |');
    expect(c!.body).toMatch(/<!-- signal-request [0-9a-f]{16} c -->\n$/);

    // Request Work's labels made, and the repo's own area labels used as they are.
    expect(result.createdLabels.sort()).toEqual(
      [
        'complexity:low',
        'complexity:medium',
        'enhancement',
        'epic',
        'impact:high',
        'impact:medium',
        'requested',
      ].sort(),
    );
    expect(b!.labels).toEqual([
      'ui',
      'enhancement',
      'impact:high',
      'complexity:medium',
      'requested',
    ]);
    expect(epic!.labels).toEqual(['epic', 'requested']);

    // On the bus at once, without waiting for the GitHub collector, under Signal's own id.
    const issues = store.snapshot().issues;
    expect([1, 2, 3, 4].map((n) => issues[`${PROJECT}#${n}`]?.title)).toEqual(
      [epic, a, b, c].map((i) => i!.title),
    );
    expect(store.snapshot().stream.some((s) => s.summary.startsWith('#4 Pinned projects'))).toBe(
      true,
    );
  });

  it('refuses a proposal edited after it was shown, and files nothing', async () => {
    const { post, github } = setup();
    const shown = chain();
    const edited = chain();
    edited.tickets[0]!.title = 'Store a pin per project, and a colour';
    const res = await post({ proposal: edited, hash: hashOf(shown) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/changed after it was shown/);
    expect(github.calls).toEqual([]);
  });

  it('needs the token', async () => {
    const { post, github } = setup();
    const p = chain();
    expect((await post({ proposal: p, hash: hashOf(p) }, 'wrong')).status).toBe(403);
    expect(github.calls).toEqual([]);
  });

  it('makes an area label the repo lacks, and files with it', async () => {
    const { file, github } = setup();
    const p = chain();
    p.tickets[1]!.labels = ['ui', 'mobile'];
    const { run, result } = await file(p);
    expect(run.status).toBe('done');
    expect(result.createdLabels).toContain('mobile');
    expect(result.createdLabels).not.toContain('ui');
    expect(github.labels.has('mobile')).toBe(true);
    const made = github.calls.find(
      (c) =>
        c.method === 'POST' &&
        c.path.endsWith('/labels') &&
        (c.body as { name: string }).name === 'mobile',
    );
    expect(made?.body).toMatchObject({
      color: expect.stringMatching(/^[0-9a-f]{6}$/),
      description: 'Area, made by Request Work',
    });
    expect(github.issues.get(3)!.labels).toContain('mobile');
  });

  it('makes a milestone label the repo lacks when the tickets join it', async () => {
    const { file, github } = setup();
    const p = chain();
    p.bodyOfWork = { existing: 'm9-karts' };
    const { run, result } = await file(p);
    expect(run.status).toBe('done');
    expect(result.createdLabels).toContain('m9-karts');
    const made = github.calls.find(
      (c) => c.method === 'POST' && (c.body as { name?: string })?.name === 'm9-karts',
    );
    expect(made?.body).toMatchObject({ description: 'Milestone, made by Request Work' });
    expect(github.issues.get(1)!.labels).toContain('m9-karts');
  });

  it('after signald dies at the second ticket, a retry files only the third, naming the second', async () => {
    const db = join(mkdtempSync(join(tmpdir(), 'signal-db-')), 'signal.db');
    // Epic, a, b filed; signald dies as it starts on c. Once: GitHub itself is fine.
    let dies = true;
    const first = setup(
      { onCreate: (n) => (n === 3 && dies ? ((dies = false), 'kill') : undefined) },
      db,
    );
    const p = chain();
    const killed = await first.file(p);
    expect(killed.run.status).toBe('failed');
    expect(killed.result.tickets.map((t) => t.n)).toEqual([2, 3]);
    first.store.close();

    // A fresh signald on the same database, and the same GitHub.
    const second = setup({}, db);
    const github = first.github;
    const before = github.calls.length;
    const retry = createApp(second.config, {
      store: second.store,
      gh: github.gh,
      filing: { pause: 0 },
    });
    const res = await retry.request(`http://127.0.0.1:${second.config.port}/api/requests/file`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: second.config.token, 'content-type': 'application/json' },
      body: JSON.stringify({ proposal: p, hash: hashOf(p) }),
    });
    expect(res.status).toBe(202);
    const started = (await res.json()) as RequestFileStarted;
    expect(started.resumed).toBe(true);
    await vi.waitFor(() => expect(second.store.run(started.runId)?.status).toBe('done'));

    const creates = github.calls
      .slice(before)
      .filter((c) => c.method === 'POST' && c.path.endsWith('/issues'));
    expect(creates.map((c) => (c.body as { title: string }).title)).toEqual([
      'Pinned projects first in the phone list',
    ]);
    expect(github.issues.size).toBe(4);
    expect(github.issues.get(4)!.body).toContain('### Depends on\n#3.\n\n### Related\nPart of #1.');
    expect(github.issues.get(1)!.subIssues).toHaveLength(3);
  });

  it('a filing signald restarted under ends failed where it got to, and the retry files the rest (#327)', async () => {
    const db = join(mkdtempSync(join(tmpdir(), 'signal-db-')), 'signal.db');
    const first = setup({}, db);
    const github = first.github;
    const p = chain();
    // The epic, a and b are filed; gh never answers for c, and signald goes down waiting on it.
    let creates = 0;
    const hung = createApp(first.config, {
      store: first.store,
      gh: (args, options) =>
        args.includes('POST') && args.some((a) => a.endsWith('/issues')) && ++creates === 4
          ? new Promise(() => {})
          : github.gh(args, options),
      filing: { pause: 0 },
    });
    const ask = (app: typeof hung, config: typeof first.config) =>
      app.request(`http://127.0.0.1:${config.port}/api/requests/file`, {
        method: 'POST',
        headers: { [TOKEN_HEADER]: config.token, 'content-type': 'application/json' },
        body: JSON.stringify({ proposal: p, hash: hashOf(p) }),
      });
    const { runId } = (await (await ask(hung, first.config)).json()) as RequestFileStarted;
    await vi.waitFor(() => expect(creates).toBe(4));
    expect(first.store.run(runId)!.status).toBe('running');
    first.store.close();

    const second = setup({}, db);
    const ended = await endInterruptedActions({
      store: second.store,
      runs: runsOf(second.store),
      vaultDir: () => null,
    });
    expect(ended.map((r) => r.id)).toEqual([runId]);
    // What the panel reads to say "stopped after 3 of 4" and offer File the rest.
    const run = second.store.run(runId)!;
    expect(run.status).toBe('failed');
    expect(run.result).toMatchObject({
      done: false,
      error: INTERRUPTED_FILING,
      epic: { n: 1 },
      tickets: [{ n: 2 }, { n: 3 }],
    });
    expect(new RequestRecords(second.store.db).get(hashOf(p))).toMatchObject({
      status: 'failed',
      error: INTERRUPTED_FILING,
    });

    const retry = createApp(second.config, {
      store: second.store,
      gh: github.gh,
      filing: { pause: 0 },
    });
    const again = (await (await ask(retry, second.config)).json()) as RequestFileStarted;
    expect(again.resumed).toBe(true);
    await vi.waitFor(() => expect(second.store.run(again.runId)?.status).toBe('done'));
    expect(github.issues.size).toBe(4);
    second.store.close();
  });

  it("finds a ticket GitHub made but signald never heard about, and doesn't make it twice", async () => {
    const { file, github } = setup({ onCreate: (n) => (n === 2 ? 'lose' : undefined) });
    const p = chain();
    const lost = await file(p);
    expect(lost.result.done).toBe(false);
    expect(github.issues.size).toBe(3); // the epic, a, and b, which the record doesn't hold
    expect(lost.result.tickets.map((t) => t.key)).toEqual(['a']);

    const again = await file(p);
    expect(again.result.done).toBe(true);
    expect(github.issues.size).toBe(4);
    expect(again.result.tickets.map((t) => [t.key, t.n])).toEqual([
      ['a', 2],
      ['b', 3],
      ['c', 4],
    ]);
    expect(github.issues.get(4)!.body).toContain('### Depends on\n#3.\n\n### Related\nPart of #1.');
  });

  it('refuses a proposal that is filed already', async () => {
    const { file, post } = setup();
    const p = chain();
    await file(p);
    const res = await post({ proposal: p, hash: hashOf(p) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/filed already/);
  });

  it('refuses an edited version of a request that stopped part way', async () => {
    const { file, post } = setup({ onCreate: (n) => (n === 2 ? 'kill' : undefined) });
    const p = chain();
    await file(p);
    const edited = chain();
    edited.summary = 'Pins, said differently';
    const res = await post({ proposal: edited, hash: hashOf(edited) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /earlier version of this request stopped part way after filing #1, #2/,
    );
  });

  it("falls back to the text lines where a repo hasn't the relation APIs, and says so", async () => {
    const { file, github } = setup({ relations: false });
    const { result } = await file(chain());
    expect(result.done).toBe(true);
    expect(result.links).toEqual({ subIssues: 0, blockedBy: 0 });
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toMatch(/^sub-issues: .* "Part of" lines/);
    expect(result.warnings[1]).toMatch(/^blocked-by: .* "Depends on" lines/);
    expect(github.issues.get(4)!.body).toContain('### Depends on\n#3.\n\n### Related\nPart of #1.');
  });

  it('puts the images in one commit on signal/request-assets and embeds them by its SHA', async () => {
    const { file, github, uploads } = setup();
    const saved = uploads.saveImage(png(), 1024);
    if (!saved.ok) throw new Error(saved.error);
    const p = chain(true);
    p.request.images = [saved.upload.id];
    p.tickets[1]!.images = [saved.upload.id];

    const { result } = await file(p);
    expect(result.done).toBe(true);
    const head = github.refs.get('signal/request-assets')!;
    expect(result.assets).toBe(head);
    expect(github.commits.get(head)!.parents).toEqual([]); // an orphan, made by git data
    const path = `requests/${hashOf(p).slice(7, 23)}/${saved.upload.id}`;
    expect(github.trees.get(github.commits.get(head)!.tree)!.map((t) => t.path)).toEqual([path]);
    const blob = `https://github.com/${ID}/blob/${head}/${path}`;
    expect(github.issues.get(3)!.body).toContain(`![${saved.upload.id}](${blob}?raw=true)`);
    expect(github.issues.get(3)!.body).toContain(`[${saved.upload.id} on GitHub](${blob})`);
  });

  it('files an image the proposal names by its bare hash, as request-work writes it', async () => {
    const { file, github, uploads } = setup();
    const saved = uploads.saveImage(png(), 1024);
    if (!saved.ok) throw new Error(saved.error);
    const bare = saved.upload.id.replace(/\.png$/, '');
    const p = chain(true);
    p.request.images = [bare];
    p.tickets[1]!.images = [bare];

    const { result } = await file(p);
    expect(result.error).toBeUndefined();
    expect(result.done).toBe(true);
    const head = github.refs.get('signal/request-assets')!;
    const path = `requests/${hashOf(p).slice(7, 23)}/${saved.upload.id}`;
    expect(github.trees.get(github.commits.get(head)!.tree)!.map((t) => t.path)).toEqual([path]);
    expect(github.issues.get(3)!.body).toContain(
      `![${bare}](https://github.com/${ID}/blob/${head}/${path}?raw=true)`,
    );
  });

  it('refuses an image that is not on this machine before filing anything', async () => {
    const { file, github } = setup();
    const p = chain(true);
    const { result } = await file(p);
    expect(result.error).toMatch(/the image img-field-1 isn't on this machine/);
    expect(github.calls).toEqual([]);
  });
});

// That file.mjs's template, scripts/proposal.ts, matches request-work.ts is #105's test.
// #108: the panel's own model, on a real request-work answer (examples/snooze-four.json: a spike,
// a daemon ticket after it, a Field ticket after that, and a likely duplicate of #30).
describe('the proposal panel, filing', () => {
  it('files what the panel shows with its duplicate unchecked: an epic and three linked issues', async () => {
    const { startDraft, toFile, hashProposal } =
      await import('../../../web/src/actions/runs/proposal/model.js');
    const real = JSON.parse(
      readFileSync(skill('examples/snooze-four.json'), 'utf8'),
    ) as RequestProposal;
    const draft = startDraft(real);
    expect([...draft.checked]).toEqual(['a', 'b', 'c']);
    const shown = toFile(draft);
    // The hash the browser computes is the one signald and file.mjs take.
    const hash = await hashProposal(shown);
    expect(hash).toBe(hashOf(shown));

    const { file, github } = setup({ labels: ['ui', 'daemon', 'spike', 'bug'] });
    const { run, result } = await file(shown, hash);
    expect(run.status).toBe('done');
    expect(result.epic?.title).toBe('Snooze a project');
    expect(result.tickets.map((t) => t.key)).toEqual(['a', 'b', 'c']);
    expect([...github.issues.values()].map((i) => i.title)).not.toContain(
      real.tickets.find((t) => t.duplicateOf)!.title,
    );
    expect(result.links).toEqual({ subIssues: 3, blockedBy: 2 });
  });
});

describe('file.mjs', () => {
  it('hashes a proposal the same however its keys were ordered', () => {
    const p = chain();
    const shuffled = Object.fromEntries(Object.entries(p).reverse()) as unknown as RequestProposal;
    expect(hashOf(shuffled)).toBe(hashOf(p));
    expect(hashOf(p)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  // A plain session files through file.mjs's own lookup, not Uploads.find (#101): before this,
  // it joined the id to the folder as it was, so the bare-hash ids SKILL.md asks for never
  // matched a file and every request with a screenshot failed to file.
  it('finds an image by its id with or without the extension, and nothing outside its folder', async () => {
    const { findImage } = (await import(pathToFileURL(FILER_PATH).href)) as {
      findImage: (dir: string, id: string) => string | null;
    };
    const dir = mkdtempSync(join(tmpdir(), 'signal-images-'));
    const hash = 'ab'.repeat(32);
    writeFileSync(join(dir, `${hash}.png`), png());
    writeFileSync(join(dir, 'guild-hall.jpg'), png());
    writeFileSync(join(dir, 'token'), 'secret');
    expect(findImage(dir, hash)).toBe(join(dir, `${hash}.png`));
    expect(findImage(dir, `${hash}.png`)).toBe(join(dir, `${hash}.png`));
    expect(findImage(dir, 'guild-hall')).toBe(join(dir, 'guild-hall.jpg'));
    expect(findImage(dir, join(dir, 'guild-hall.jpg'))).toBe(join(dir, 'guild-hall.jpg'));
    expect(findImage(dir, 'cd'.repeat(32))).toBeNull();
    expect(findImage(join(dir, 'sub'), '../token')).toBeNull();
    expect(findImage(dir, '')).toBeNull();
  });

  it('--dry-run says where each image is, and fails when one is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'signal-dry-'));
    const hash = 'ef'.repeat(32);
    const p = chain(true);
    p.request.images = [hash];
    p.tickets[1]!.images = [hash];
    const proposal = join(dir, 'proposal.json');
    writeFileSync(proposal, JSON.stringify(p));
    const dry = (images: string) =>
      execaSync(process.execPath, [FILER_PATH, proposal, '--dry-run', '--images', images], {
        reject: false,
      });

    const missing = dry(dir);
    expect(missing.exitCode).toBe(1);
    const said = JSON.parse(missing.stdout) as { problems: string[]; images: unknown[] };
    expect(said.problems).toEqual([expect.stringContaining(`the image ${hash} isn't in`)]);
    expect(said.images).toEqual([{ id: hash, path: null }]);

    writeFileSync(join(dir, `${hash}.png`), png());
    const found = dry(dir);
    expect(found.exitCode).toBe(0);
    expect(JSON.parse(found.stdout)).toMatchObject({
      problems: [],
      images: [{ id: hash, path: join(dir, `${hash}.png`) }],
    });
  });
});
