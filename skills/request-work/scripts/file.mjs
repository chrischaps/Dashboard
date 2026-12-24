// Filing (#106): an approved RequestProposal becomes linked issues on GitHub.
//
// One module for both ways a proposal is filed: signald's POST /api/requests/file imports
// `fileProposal` and keeps the record in SQLite; a plain session runs this file and keeps it in
// a JSON file. Either way the record is saved after every step, so a retry continues from where
// the last one stopped and never files a ticket twice.
//
//   node file.mjs <proposal.json>              file it; prints a RequestFiling as JSON
//        [--hash <h>]           the hash that was shown; default: the file as it is now
//        [--dry-run]            what would be filed and where each image is, touching nothing;
//                               exits 1 if anything would stop the filing
//        [--record <file>]      default <proposal>.filed.json, beside it
//        [--images <dir>]       where image ids are files (with or without their extension),
//                               default ~/.signal/uploads
//   node file.mjs hash <proposal.json>         the hash to show with the proposal
//
// The order (DESIGN.md §13): labels first, creating Request Work's own and refusing an area or
// milestone label the repo lacks; then the images, as one commit on `signal/request-assets`
// (spike #102); then the new epic; then the tickets, each after the ones it depends on, so its
// body names them by number; then each body again once every number is known; then GitHub's
// sub-issue and blocked-by relations, falling back to the text lines where a repo lacks them.
//
// No dependencies beyond Node: this runs from ~/.claude/skills, where there is no node_modules.
// `gh` is spawned with an argument array and no shell, as everywhere in Signal (DESIGN.md §5).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ASSETS_BRANCH = 'signal/request-assets';
/** The spike's caps (#102): screenshots are 0.2–2 MB. */
export const MAX_IMAGE = 10 * 1024 * 1024;
export const MAX_IMAGES = 25 * 1024 * 1024;
/** Between creates, so a burst stays under GitHub's secondary rate limits. */
export const PAUSE_MS = 400;

const KIND_LABELS = {
  enhancement: { color: 'a2eeef', description: 'New feature or request' },
  bug: { color: 'd73a4a', description: "Something isn't working" },
};

/**
 * An area or milestone label the repo lacks, made when a ticket first uses it. Its colour comes
 * from its name, so the same label gets the same colour in every repo Signal files into.
 */
export function newLabel(name, milestone = false) {
  const hue = [...createHash('sha256').update(name, 'utf8').digest()][0] * (360 / 256);
  return {
    name,
    color: hsl(hue, milestone ? 0.35 : 0.55, milestone ? 0.72 : 0.62),
    description: milestone ? 'Milestone, made by Request Work' : 'Area, made by Request Work',
  };
}

/** `rrggbb` of an HSL colour, as GitHub's label API wants it. */
function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
}

/** `sha256:<hex>` of the proposal's canonical JSON (`proposalBasis`). */
export function proposalHash(proposal, template) {
  return `sha256:${createHash('sha256').update(template.proposalBasis(proposal), 'utf8').digest('hex')}`;
}

/** The image types an upload can be (signald's IMAGE_TYPES). */
const IMAGE_EXTS = ['png', 'jpg', 'gif', 'webp'];

/**
 * Where an image id is in `dir`, or null: an absolute path as it is; a file name in `dir`; or a
 * name without its extension, as SKILL.md has the agent write an id (a Signal upload's sha256,
 * a screenshot's file name), with whichever image extension it has. signald's Uploads.find
 * does the same for its uploads (#129). Never a path out of `dir`.
 */
export function findImage(dir, id) {
  if (isAbsolute(id)) return existsSync(id) ? id : null;
  if (!id || basename(id) !== id || id.startsWith('.')) return null;
  const names = [id, ...IMAGE_EXTS.map((ext) => `${id}.${ext}`)];
  return names.map((name) => join(dir, name)).find((path) => existsSync(path)) ?? null;
}

/** The hidden line each filed body ends with, so a retry can find an issue it filed. */
export const marker = (hash, key) =>
  `<!-- signal-request ${hash.replace(/^sha256:/, '').slice(0, 16)} ${key} -->`;

/** A failed `gh api` call, with its HTTP status when gh said one. */
export class GhError extends Error {
  constructor(what, out) {
    const said = (out.stderr || out.stdout || '').trim();
    super(`${what}: ${said.slice(0, 500) || `gh exited ${out.exitCode}`}`);
    this.status = Number(/\(HTTP (\d{3})\)/.exec(said)?.[1] ?? 0) || null;
  }
}

/** `gh api` as JSON in, JSON out. `run` is `(args, { input }) => { stdout, stderr, exitCode }`. */
export function githubApi(run) {
  return async (method, path, body) => {
    const args = ['api', '-X', method, path, '-H', 'Accept: application/vnd.github+json'];
    if (body !== undefined) args.push('--input', '-');
    const out = await run(args, body === undefined ? undefined : { input: JSON.stringify(body) });
    if (out.exitCode !== 0) throw new GhError(`${method} ${path}`, out);
    const text = out.stdout.trim();
    return text ? JSON.parse(text) : null;
  };
}

/**
 * What would be filed, without touching GitHub: problems that stop it, the order, and each
 * issue's title, labels and body as they'd be created.
 */
export function planFiling(proposal, template, trail) {
  const problems = template.checkProposal(proposal);
  if (problems.length) return { problems, issues: [] };
  const body = proposal.bodyOfWork;
  const epic = typeof body === 'object' && 'new' in body ? body.new : null;
  const byKey = new Map(proposal.tickets.map((t) => [t.key, t]));
  const issues = [];
  if (epic)
    issues.push({
      key: 'epic',
      title: epic.title,
      labels: ['epic', 'requested'],
      body: template.epicBody(proposal),
    });
  for (const key of template.filingOrder(proposal)) {
    const t = byKey.get(key);
    issues.push({
      key,
      title: t.title,
      labels: template.ticketLabels(t, body),
      body: template.ticketBody(proposal, t, {
        epic: epic ? '(the new epic)' : existingOf(body),
        trail,
      }),
    });
  }
  return { problems: [], issues };
}

const existingOf = (body) =>
  typeof body === 'object' && 'existing' in body ? body.existing : undefined;

/** A new, empty record. */
export const freshRecord = (now = new Date()) => ({
  startedAt: now.toISOString(),
  labels: null,
  assets: null,
  epic: null,
  tickets: {},
  settled: [],
  subIssues: [],
  blockedBy: [],
  warnings: [],
});

/**
 * Files `proposal`, whose hash must be `hash`. Never throws: a failure is a RequestFiling with
 * `done: false` and `error`, and everything filed before it is in the record and the result.
 *
 * deps:
 *   template   request-work.ts (`checkProposal`, `filingOrder`, `ticketLabels`, `ticketBody`,
 *              `epicBody`, `proposalBasis`, `REQUEST_LABELS`)
 *   gh         `(args, { input }) => Promise<{ stdout, stderr, exitCode }>`, no shell
 *   record     what a previous try filed (`freshRecord()` the first time); updated in place
 *   save       `(record) => void | Promise<void>`, called after every step
 *   imagePath  `(id) => string | null`, the file an image id names
 *   onIssue    `(issue) => void`, each issue as it's filed: signald announces it on the bus
 *   trail      `{ vault, presentations }`, the folders finished work is saved in, or null each
 *   pause      ms between creates (default PAUSE_MS)
 *   log        progress lines
 */
export async function fileProposal(proposal, hash, deps) {
  const record = deps.record ?? freshRecord();
  const repo = proposal?.request?.project ?? '';
  const result = () => summary(repo, hash, proposal, record);
  try {
    await file(proposal, hash, { ...deps, record, repo });
    return { ...result(), done: true };
  } catch (e) {
    return { ...result(), done: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function file(proposal, hash, deps) {
  const { template, record, repo } = deps;
  const api = githubApi(deps.gh);
  const save = async () => deps.save?.(record);
  const log = deps.log ?? (() => {});
  const pause = () => new Promise((r) => setTimeout(r, deps.pause ?? PAUSE_MS));

  const problems = template.checkProposal(proposal);
  if (problems.length) throw new Error(`the proposal has problems: ${problems.join('; ')}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`${repo} is not an owner/repo`);
  const actual = proposalHash(proposal, template);
  if (actual !== hash)
    throw new Error(`the proposal hashes to ${actual}, not ${hash}: it changed after it was shown`);

  const body = proposal.bodyOfWork;
  const newEpic = typeof body === 'object' && 'new' in body ? body.new : null;
  const joins = existingOf(body);
  const order = template.filingOrder(proposal);
  const byKey = new Map(proposal.tickets.map((t) => [t.key, t]));

  // Images are read before anything is filed, so a missing one stops it with nothing done.
  const imageIds = [...new Set(proposal.tickets.flatMap((t) => t.images))];
  const images = record.assets ? [] : readImages(imageIds, deps.imagePath);

  // Any step done before means a try before this one, which may have filed more than it saved.
  const resuming = record.labels !== null;

  // 1. Labels: whichever the tickets use and the repo lacks are made first: Request Work's own and
  //    the kind labels from their definitions, and an area or milestone label new to the repo
  //    with a colour of its own, so a proposal never stops for want of a label.
  if (!record.labels) {
    const have = new Set(
      (await pages(api, `repos/${repo}/labels`)).map((l) => l.name.toLowerCase()),
    );
    const wanted = new Set(proposal.tickets.flatMap((t) => template.ticketLabels(t, body)));
    if (newEpic) ['epic', 'requested'].forEach((l) => wanted.add(l));
    const ours = new Map(template.REQUEST_LABELS.map((l) => [l.name, l]));
    const milestone = joins && !joins.startsWith('#') ? joins : null;
    const missing = [...wanted].filter((l) => !have.has(l.toLowerCase()));
    for (const name of missing) {
      const def =
        ours.get(name) ??
        (name in KIND_LABELS ? { name, ...KIND_LABELS[name] } : newLabel(name, name === milestone));
      await api('POST', `repos/${repo}/labels`, def);
      log(`label ${name} created`);
    }
    record.labels = missing;
    await save();
  }

  // 2. Images, all in one commit, pinned by its SHA (#102).
  if (!record.assets && images.length) {
    record.assets = await putImages(api, repo, hash, images);
    log(`${images.length} image(s) at ${record.assets.commit.slice(0, 7)}`);
    await save();
  }
  const imageMarkdown = {};
  for (const [id, path] of Object.entries(record.assets?.paths ?? {})) {
    const blob = `https://github.com/${repo}/blob/${record.assets.commit}/${path}`;
    imageMarkdown[id] = `![${id}](${blob}?raw=true)\n<sub>[${id} on GitHub](${blob})</sub>`;
  }

  // A retry looks for issues the last try made but didn't live to record.
  const found = new Map();
  if (resuming) {
    const since = new Date(Date.parse(record.startedAt) - 60_000).toISOString();
    for (const i of await pages(api, `repos/${repo}/issues?state=all&since=${since}`, 5)) {
      const m = /<!-- signal-request ([0-9a-f]{16}) ([a-z]{1,2}|epic) -->/.exec(i.body ?? '');
      if (!i.pull_request && m && marker(hash, m[2]) === m[0]) found.set(m[2], i);
    }
  }
  const create = async (key, title, labels, text) => {
    const had = found.get(key);
    const issue = had ?? (await api('POST', `repos/${repo}/issues`, { title, body: text, labels }));
    const filed = { n: issue.number, id: issue.id, url: issue.html_url, title };
    log(had ? `#${filed.n} ${title} (found, filed by the last try)` : `#${filed.n} ${title}`);
    if (!had) await pause();
    deps.onIssue?.({ ...filed, key, labels, createdAt: issue.created_at ?? null });
    return filed;
  };
  const numbers = () =>
    Object.fromEntries(Object.entries(record.tickets).map(([k, t]) => [k, t.n]));
  const epicRef = () => (record.epic ? `#${record.epic.n}` : joins);
  const ticketText = (t) =>
    `${template.ticketBody(proposal, t, { numbers: numbers(), epic: epicRef(), imageMarkdown, trail: deps.trail })}\n${marker(hash, t.key)}\n`;
  const epicText = () =>
    `${template.epicBody(proposal, { numbers: numbers() })}\n${marker(hash, 'epic')}\n`;

  // 3. The new epic, so each ticket can say "Part of #n".
  if (newEpic && !record.epic) {
    record.epic = await create('epic', newEpic.title, ['epic', 'requested'], epicText());
    await save();
  }

  // 4. The tickets, each after what it depends on.
  for (const key of order) {
    if (record.tickets[key]) continue;
    const t = byKey.get(key);
    record.tickets[key] = await create(key, t.title, template.ticketLabels(t, body), ticketText(t));
    await save();
  }

  // 5. Bodies again, now every number is known: "Blocks #n" lines, and the epic's table.
  const settle = async (key, n, text) => {
    if (record.settled.includes(key)) return;
    const now = await api('GET', `repos/${repo}/issues/${n}`);
    if ((now.body ?? '').replace(/\r\n/g, '\n').trimEnd() !== text.trimEnd())
      await api('PATCH', `repos/${repo}/issues/${n}`, { body: text });
    record.settled.push(key);
    await save();
  };
  for (const key of order) await settle(key, record.tickets[key].n, ticketText(byKey.get(key)));
  if (record.epic) await settle('epic', record.epic.n, epicText());

  // 6. GitHub's own relations. The text lines are already in every body, so where a repo lacks
  //    one of these APIs, filing says so and carries on.
  const ids = new Map();
  const idOf = async (ref) => {
    if (record.tickets[ref]) return record.tickets[ref].id;
    if (!ids.has(ref)) ids.set(ref, (await api('GET', `repos/${repo}/issues/${ref.slice(1)}`)).id);
    return ids.get(ref);
  };
  const epicN = record.epic?.n ?? (joins?.startsWith('#') ? Number(joins.slice(1)) : null);
  const relate = async (kind, done, path, id, what) => {
    if (done.includes(what) || record.warnings.some((w) => w.startsWith(kind))) return;
    try {
      await api('POST', path, kind === 'sub-issues' ? { sub_issue_id: id } : { issue_id: id });
    } catch (e) {
      // Made by a try that didn't live to record it, or this repo hasn't the API: ask.
      let linked;
      try {
        linked = (await pages(api, path)).some((i) => i.id === id);
      } catch (inner) {
        if (inner.status === 404 || inner.status === 410 || e.status === 404) {
          record.warnings.push(
            `${kind}: ${repo} has no ${kind} API (${e.message}); the "${kind === 'sub-issues' ? 'Part of' : 'Depends on'}" lines in the bodies stand in for it`,
          );
          await save();
          return;
        }
        throw inner;
      }
      if (!linked) throw e;
    }
    done.push(what);
    log(`${kind}: ${what}`);
    await save();
  };
  for (const key of order) {
    const t = record.tickets[key];
    if (epicN)
      await relate(
        'sub-issues',
        record.subIssues,
        `repos/${repo}/issues/${epicN}/sub_issues`,
        t.id,
        key,
      );
    for (const dep of byKey.get(key).dependsOn)
      await relate(
        'blocked-by',
        record.blockedBy,
        `repos/${repo}/issues/${t.n}/dependencies/blocked_by`,
        await idOf(dep),
        `${key}<${dep}`,
      );
  }
}

/** Every page of a list endpoint, up to `max` pages of 100. */
async function pages(api, path, max = 20) {
  const out = [];
  for (let page = 1; page <= max; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const got = (await api('GET', `${path}${sep}per_page=100&page=${page}`)) ?? [];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}

function readImages(ids, imagePath) {
  const images = ids.map((id) => {
    const path = imagePath?.(id);
    if (!path || !existsSync(path)) throw new Error(`the image ${id} isn't on this machine`);
    const bytes = statSync(path).size;
    if (bytes > MAX_IMAGE) throw new Error(`the image ${id} is ${bytes} bytes, over ${MAX_IMAGE}`);
    return { id, path, bytes };
  });
  const total = images.reduce((s, i) => s + i.bytes, 0);
  if (total > MAX_IMAGES) throw new Error(`the images come to ${total} bytes, over ${MAX_IMAGES}`);
  return images;
}

/**
 * One commit on the orphan branch holding every image, through git data, no checkout (#102):
 * blobs, a tree on the branch's tree, a commit, then the ref. Returns the commit and the paths.
 */
async function putImages(api, repo, hash, images) {
  const dir = `requests/${hash.replace(/^sha256:/, '').slice(0, 16)}`;
  let head = null;
  try {
    head = (await api('GET', `repos/${repo}/git/ref/heads/${ASSETS_BRANCH}`)).object.sha;
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const base = head ? (await api('GET', `repos/${repo}/git/commits/${head}`)).tree.sha : null;
  const paths = {};
  const tree = [];
  for (const image of images) {
    const content = readFileSync(image.path).toString('base64');
    const blob = await api('POST', `repos/${repo}/git/blobs`, { content, encoding: 'base64' });
    // The file's own name, extension and all, so GitHub serves it as the image it is.
    paths[image.id] = `${dir}/${basename(image.path)}`;
    tree.push({ path: paths[image.id], mode: '100644', type: 'blob', sha: blob.sha });
  }
  const made = await api('POST', `repos/${repo}/git/trees`, {
    ...(base ? { base_tree: base } : {}),
    tree,
  });
  const commit = await api('POST', `repos/${repo}/git/commits`, {
    message: `request images for ${dir}`,
    tree: made.sha,
    parents: head ? [head] : [],
  });
  if (head)
    await api('PATCH', `repos/${repo}/git/refs/heads/${ASSETS_BRANCH}`, { sha: commit.sha });
  else
    await api('POST', `repos/${repo}/git/refs`, {
      ref: `refs/heads/${ASSETS_BRANCH}`,
      sha: commit.sha,
    });
  return { commit: commit.sha, paths };
}

function summary(repo, hash, proposal, record) {
  const byKey = new Map((proposal?.tickets ?? []).map((t) => [t.key, t]));
  const issue = (key, f) => ({
    key,
    n: f.n,
    title: f.title ?? byKey.get(key)?.title ?? '',
    url: f.url,
  });
  return {
    repo,
    hash,
    done: false,
    epic: record.epic ? issue('epic', record.epic) : null,
    tickets: Object.entries(record.tickets).map(([k, f]) => issue(k, f)),
    links: { subIssues: record.subIssues.length, blockedBy: record.blockedBy.length },
    assets: record.assets?.commit ?? null,
    createdLabels: record.labels ?? [],
    warnings: [...record.warnings],
  };
}

// --- The command line, for a plain session (#105) ----------------------------------------------

/** `gh` with an argument array, no shell; stdin is the input or closed. */
export function spawnGh(args, options = {}) {
  return new Promise((done) => {
    const child = spawn('gh', args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => done({ stdout, stderr: e.message, exitCode: -1 }));
    child.on('close', (code) => done({ stdout, stderr, exitCode: code ?? -1 }));
    child.stdin.end(options.input ?? '');
  });
}

/** The folders finished work is saved in on this machine, from Signal's config; null each if unset. */
export function readTrail(home) {
  const trail = { vault: null, presentations: null };
  const shared = process.env.SIGNAL_CONFIG ?? join(home, 'signal.config.json');
  for (const path of [shared, join(home, 'config.local.json')]) {
    try {
      const config = JSON.parse(readFileSync(path, 'utf8'));
      for (const key of Object.keys(trail))
        if (config[key] === null || typeof config[key] === 'string') trail[key] = config[key];
    } catch {
      // No such file, or not JSON: Signal says so itself, and nothing is asked for here.
    }
  }
  return trail;
}

async function main(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const valued = new Set(['--hash', '--record', '--images', '--pause']);
  const words = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1]));
  const hashOnly = words[0] === 'hash';
  const proposalPath = hashOnly ? words[1] : words[0];
  if (!proposalPath) {
    console.error(
      'usage: file.mjs <proposal.json> [--dry-run] [--hash <h>] [--record <file>] [--images <dir>]\n' +
        '       file.mjs hash <proposal.json>',
    );
    return 2;
  }
  const template = await import('./proposal.ts');
  const proposal = JSON.parse(readFileSync(proposalPath, 'utf8'));
  const hash = proposalHash(proposal, template);
  if (hashOnly) {
    console.log(hash);
    return 0;
  }
  const home = process.env.SIGNAL_HOME ?? join(homedir(), '.signal');
  const images = resolve(flag('--images') ?? join(home, 'uploads'));
  if (argv.includes('--dry-run')) {
    // The images too: one this machine can't find stops a real filing, so say it now (#101).
    const plan = planFiling(proposal, template, readTrail(home));
    const ids = [...new Set(proposal.tickets.flatMap((t) => t.images))];
    const found = ids.map((id) => ({ id, path: findImage(images, id) }));
    const missing = found
      .filter((f) => !f.path)
      .map((f) => `the image ${f.id} isn't in ${images}; pass --images <the folder it's in>`);
    const problems = [...plan.problems, ...missing];
    console.log(JSON.stringify({ hash, ...plan, problems, images: found }, null, 2));
    return problems.length ? 1 : 0;
  }
  // In a conversation the yes is to this file as it stands now, so it pins itself; Signal and
  // anyone who showed a hash earlier pass it, and an edit since then is refused.
  const given = flag('--hash') ?? hash;
  const recordPath = resolve(
    flag('--record') ?? `${proposalPath.replace(/.json$/, '')}.filed.json`,
  );
  const record = existsSync(recordPath)
    ? JSON.parse(readFileSync(recordPath, 'utf8'))
    : { ...freshRecord(), hash: given };
  // A record from an earlier version of this proposal that filed something: filing this one
  // would file those tickets again.
  const filedAny = record.epic || Object.keys(record.tickets ?? {}).length;
  if (record.hash !== given && filedAny) {
    console.error(
      `${recordPath} is the record of an earlier version of this proposal, which filed some of it. Retry that version, or close what it filed and delete the record.`,
    );
    return 1;
  }
  const filing = await fileProposal(proposal, given, {
    template,
    gh: spawnGh,
    trail: readTrail(home),
    record,
    save: (r) => {
      mkdirSync(dirname(recordPath), { recursive: true });
      writeFileSync(recordPath, JSON.stringify(r, null, 2) + '\n');
    },
    imagePath: (id) => findImage(images, id),
    pause: flag('--pause') === undefined ? PAUSE_MS : Number(flag('--pause')),
    log: (line) => console.error(line),
  });
  console.log(JSON.stringify(filing, null, 2));
  return filing.done ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
