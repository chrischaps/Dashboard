import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLEAN_ON_CLOSE,
  type CleanOnClose,
  DEFAULT_KEEP_FREE,
  DEFAULT_MERGE_POLICY,
  type KeepFree,
  MERGE_METHODS,
  type MergeMethod,
  type MergePolicy,
  type Peer,
} from '@signal/shared';

/**
 * Signal's configuration (DESIGN.md §6), in two layers so it can follow you across machines. Both
 * live in Signal's home, never in this repo: it's the same for everyone, and they're about you.
 *
 * - `<home>/signal.config.json` holds facts about projects: names, Vault title prefixes, hidden
 *   repos and shared-code links. It's optional. SIGNAL_CONFIG can name a synced file instead.
 * - `<home>/config.local.json` holds facts about this machine: the roots to scan and the Vault.
 *
 * Either file may set any field. The local one wins field by field; `projects` merges per project
 * and per field. Projects are keyed by their id (`chrischaps/soba`) or, for convenience, a folder.
 */
export interface RegistryConfig {
  /** Folders whose direct children are scanned for repos. `~` is the home folder. */
  roots: string[];
  /** A folder of markdown notes (an Obsidian Vault) to tie to issues. Null: you keep none. */
  vault: string | null;
  /**
   * Where presentations are saved, one folder per project (#318). signald serves them to Issue
   * focus and PR focus at `/api/presentations/<project>/<file>`. It must be called
   * `Presentations`, which is how a path to one is told apart in a comment. Null: you keep none.
   */
  presentations: string | null;
  /** Repos that are listed but hidden in the UI, by id, folder or name. */
  hidden: string[];
  /** Repos that share code. Each pair is linked both ways. */
  links: [string, string][];
  projects: Record<string, ProjectConfig>;
  /**
   * Read cloud-only Vault notes too (#18). Off by default: reading a OneDrive cloud-only file
   * downloads it, so with this off those notes are listed by title and their bodies are left
   * alone. A per-machine choice, so it belongs in `config.local.json`.
   */
  hydrateVault: boolean;
  /**
   * The laptop's SSH host (a `Host` in `~/.ssh/config`), for launching there (#22). Null until
   * one is set up; the launch form only offers the laptop when this names one. Per machine.
   */
  laptop: string | null;
  /**
   * How many agent sessions may be live on this machine at once (#132): launches past it wait
   * as `queued` runs and start by themselves as slots free. Null (the default) is unlimited.
   * Per machine, and read per launch, so an edit takes without a restart.
   */
  agentBudget: number | null;
  /**
   * GraphQL points of the hourly budget the GitHub poller leaves for everything else on the
   * account (#179): the agents' `gh`, other machines' Signals. The budget is shared, so Signal
   * pauses below this many and paces itself down well before it. Read at startup.
   */
  githubReserve: number;
  /**
   * When the drive the first root is on has less than `belowGb` free, signald deletes safe build
   * output, oldest first, until `untilGb` is (#351, sweep/room.ts). `"off"`: never. Read each
   * minute, so an edit takes without a restart.
   */
  keepFree: KeepFree;
  /**
   * This machine's tailnet names (`msi.example.ts.net`), which open the remote listener for
   * paired devices (#247). Empty (the default) keeps it closed. Per machine, so it belongs in
   * `config.local.json`. Read at startup.
   */
  remoteHosts: string[];
  /**
   * The machines to switch between on a phone (#248): a label and a tailnet name each. List this
   * machine too, and the same list works everywhere, with this entry naming this machine. Names
   * only: a phone holds its own device token for each machine, and no Signal holds another's.
   * Also the only pages allowed to ask this machine how it stands. Read at startup.
   */
  peers: Peer[];
}

export interface ProjectConfig {
  /** The name to show, e.g. `Soba` for the repo cloned as `Modular`. */
  name?: string;
  /** Vault note titles that start with one of these belong to the project (§6). */
  vaultPrefixes?: string[];
  /**
   * Stop this project's background sessions once they've sat idle this many minutes on a closed
   * issue (signald's retirer, actions/retire.ts). Unset: DEFAULT_RETIRE_AFTER_MINUTES (30,
   * #310). `"off"`: they're left for you or Sweep.
   */
  retireAfterMinutes?: number | 'off';
  /** How Approve & merge (#80) merges this project's PRs. Squash when unset. */
  mergeMethod?: MergeMethod;
  /** Whether Approve & merge deletes the PR's branch. Off when unset. */
  deleteBranch?: boolean;
  /**
   * What signald cleans when one of this project's issues closes (#277, sweep/cleanup.ts):
   * `worktrees` (when unset) takes the worktree whole if Sweep calls it safe, else its
   * `target/`; `targets` only ever the `target/`; `off` nothing. `off` also keeps the project's
   * build output out of `keepFree`'s reach.
   */
  cleanOnClose?: CleanOnClose;
}

const PROJECT_KEYS = new Set([
  'name',
  'vaultPrefixes',
  'retireAfterMinutes',
  'mergeMethod',
  'deleteBranch',
  'cleanOnClose',
]);

/** One file's worth: any subset of the fields. */
export type ConfigLayer = Partial<RegistryConfig>;

export type ConfigField = keyof RegistryConfig;
export const CONFIG_FIELDS: ConfigField[] = [
  'roots',
  'vault',
  'presentations',
  'hidden',
  'links',
  'projects',
  'hydrateVault',
  'laptop',
  'agentBudget',
  'githubReserve',
  'keepFree',
  'remoteHosts',
  'peers',
];

const TAILNET_NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const PEER_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/;

/** Where the merged config's values came from. */
export type ConfigSource = 'built-in' | 'shared' | 'local' | 'shared+local';

/** What holds when neither file says otherwise. */
export const BUILT_IN_CONFIG: RegistryConfig = {
  roots: ['~/dev'],
  vault: null,
  presentations: null,
  hidden: [],
  links: [],
  projects: {},
  hydrateVault: false,
  laptop: null,
  agentBudget: null,
  // #179: Signal alone spends ~2,100 of the 5,000 an hour; 200 left the agents nothing.
  githubReserve: 1_500,
  keepFree: DEFAULT_KEEP_FREE,
  remoteHosts: [],
  peers: [],
};

/** What a fresh machine's `config.local.json` starts as. */
export const DEFAULT_LOCAL_CONFIG: ConfigLayer = {
  roots: BUILT_IN_CONFIG.roots,
};

/** Where people keep their repos, likeliest first: `guessRoots` looks in each. */
const USUAL_ROOTS = [
  '~/dev',
  '~/code',
  '~/Code',
  '~/projects',
  '~/Projects',
  '~/src',
  '~/repos',
  '~/git',
  '~/workspace',
  '~/Developer',
  '~/source/repos',
  '~/Documents/GitHub',
];

/**
 * The usual folders that hold at least one git repo here, for a first run: most people's repos
 * aren't in `~/dev`. `~/dev` when none does, so there is always a root to correct.
 */
export function guessRoots(userHome = homedir()): string[] {
  const found = new Map<string, string>();
  for (const root of USUAL_ROOTS) {
    const dir = expandRoot(root, userHome);
    try {
      const holdsRepo = readdirSync(dir, { withFileTypes: true }).some(
        (e) => e.isDirectory() && existsSync(join(dir, e.name, '.git')),
      );
      // Windows and macOS see `code` and `Code` as one folder; the first spelling stands.
      const id = process.platform === 'linux' ? dir : dir.toLowerCase();
      if (holdsRepo && !found.has(id)) found.set(id, root);
    } catch {
      // Not there, or not readable: not a root.
    }
  }
  return found.size > 0 ? [...found.values()] : BUILT_IN_CONFIG.roots;
}

export const SHARED_CONFIG_FILE = 'signal.config.json';
export const LOCAL_CONFIG_FILE = 'config.local.json';

/** The shared file's place: beside the local one. */
export const sharedConfigPathIn = (home: string): string => join(home, SHARED_CONFIG_FILE);

/** Where the shared file used to be: the root of the Signal repo, so every clone carried it. */
export const FORMER_SHARED_CONFIG_PATH = fileURLToPath(
  new URL(`../../../../${SHARED_CONFIG_FILE}`, import.meta.url),
);

/**
 * Moves an existing install's shared config out of the repo: copies the repo's file into Signal's
 * home, once. Only where Signal ran before (it has a `config.local.json`) and has no shared file
 * yet. A fresh clone's first start writes both (`loadRegistryConfig`), so it never takes on
 * settings that were someone else's. Returns where it went.
 */
export function adoptSharedConfig(home: string, from = FORMER_SHARED_CONFIG_PATH): string | null {
  const to = sharedConfigPathIn(home);
  if (existsSync(to) || !existsSync(from) || !existsSync(join(home, LOCAL_CONFIG_FILE)))
    return null;
  copyFileSync(from, to);
  return to;
}

/** A layer is either usable or a list of what's wrong with it, each with its JSON path. */
export type Validated = { ok: true; layer: ConfigLayer } | { ok: false; errors: string[] };

export function validateConfigLayer(input: unknown): Validated {
  const errors: string[] = [];
  const strings = (value: unknown, path: string): string[] => {
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array of strings`);
      return [];
    }
    value.forEach((v, i) => {
      if (typeof v !== 'string' || v.trim() === '')
        errors.push(`${path}[${i}] must be a non-empty string`);
    });
    return value as string[];
  };

  if (!isObject(input)) return { ok: false, errors: ['the config must be a JSON object'] };
  const known = new Set<string>(['$schema', ...CONFIG_FIELDS]);
  for (const key of Object.keys(input)) if (!known.has(key)) errors.push(`unknown key "${key}"`);

  const layer: ConfigLayer = {};
  if (input.roots !== undefined) {
    layer.roots = strings(input.roots, 'roots');
    if (Array.isArray(input.roots) && input.roots.length === 0)
      errors.push('roots must name at least one folder');
  }
  if (input.vault !== undefined) {
    if (input.vault === null) layer.vault = null;
    else if (typeof input.vault !== 'string' || input.vault.trim() === '')
      errors.push('vault must be a folder path, or null');
    else layer.vault = input.vault;
  }
  if (input.presentations !== undefined) {
    if (input.presentations === null) layer.presentations = null;
    else if (
      typeof input.presentations !== 'string' ||
      !/(^|[\\/])Presentations[\\/]?$/i.test(input.presentations.trim())
    )
      errors.push('presentations must be a path to a folder called Presentations, or null');
    else layer.presentations = input.presentations;
  }
  if (input.hidden !== undefined) layer.hidden = strings(input.hidden, 'hidden');
  if (input.hydrateVault !== undefined) {
    if (typeof input.hydrateVault !== 'boolean') errors.push('hydrateVault must be true or false');
    else layer.hydrateVault = input.hydrateVault;
  }
  if (input.laptop !== undefined) {
    // It becomes one argument to ssh: a host alias, never an option or a command.
    if (input.laptop === null) layer.laptop = null;
    else if (typeof input.laptop !== 'string' || !/^\w[\w.@-]*$/.test(input.laptop))
      errors.push('laptop must be an SSH host, like "laptop", or null');
    else layer.laptop = input.laptop;
  }
  if (input.agentBudget !== undefined) {
    const b = input.agentBudget;
    if (b === null) layer.agentBudget = null;
    else if (typeof b !== 'number' || !Number.isInteger(b) || b < 1)
      errors.push('agentBudget must be a whole number of sessions, 1 or more, or null');
    else layer.agentBudget = b;
  }
  if (input.githubReserve !== undefined) {
    const r = input.githubReserve;
    if (typeof r !== 'number' || !Number.isInteger(r) || r < 0)
      errors.push('githubReserve must be a whole number of GitHub points, 0 or more');
    else layer.githubReserve = r;
  }

  if (input.keepFree !== undefined) {
    const k = input.keepFree;
    const size = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
    if (k === 'off') layer.keepFree = 'off';
    else if (
      isObject(k) &&
      Object.keys(k).every((f) => f === 'belowGb' || f === 'untilGb') &&
      size(k.belowGb) &&
      size(k.untilGb) &&
      k.untilGb > k.belowGb
    )
      layer.keepFree = { belowGb: k.belowGb, untilGb: k.untilGb };
    else
      errors.push(
        'keepFree must be { "belowGb": 60, "untilGb": 150 }, in GB with untilGb the larger, or "off"',
      );
  }

  if (input.remoteHosts !== undefined) {
    // Each is compared with the Host header and written into a page: a bare DNS name, nothing else.
    layer.remoteHosts = strings(input.remoteHosts, 'remoteHosts');
    layer.remoteHosts.forEach((h, i) => {
      if (typeof h === 'string' && !TAILNET_NAME.test(h))
        errors.push(
          `remoteHosts[${i}] must be a lowercase tailnet name, like "msi.example.ts.net"`,
        );
    });
  }

  if (input.peers !== undefined) {
    if (!Array.isArray(input.peers)) errors.push('peers must be an array of { label, host }');
    else {
      layer.peers = [];
      input.peers.forEach((peer, i) => {
        // No other key is welcome, a token least of all. Both are written into a page.
        const ok =
          isObject(peer) &&
          Object.keys(peer).every((k) => k === 'label' || k === 'host') &&
          typeof peer.label === 'string' &&
          PEER_LABEL.test(peer.label) &&
          typeof peer.host === 'string' &&
          TAILNET_NAME.test(peer.host);
        if (ok) layer.peers!.push({ label: peer.label as string, host: peer.host as string });
        else
          errors.push(
            `peers[${i}] must be { "label": "desktop", "host": "legion.example.ts.net" }: a short label of letters, digits, spaces, dots or dashes, and a lowercase tailnet name`,
          );
      });
    }
  }

  if (input.links !== undefined) {
    if (!Array.isArray(input.links)) errors.push('links must be an array of [a, b] pairs');
    else {
      layer.links = [];
      input.links.forEach((pair, i) => {
        const ok =
          Array.isArray(pair) &&
          pair.length === 2 &&
          pair.every((p) => typeof p === 'string' && p !== '');
        if (!ok)
          errors.push(`links[${i}] must be a pair of repos, like ["you/app", "you/library"]`);
        else if (pair[0] === pair[1]) errors.push(`links[${i}] links "${pair[0]}" to itself`);
        else layer.links!.push([pair[0], pair[1]]);
      });
    }
  }

  if (input.projects !== undefined) {
    if (!isObject(input.projects))
      errors.push('projects must be an object keyed by repo id or folder');
    else {
      layer.projects = {};
      for (const [repo, value] of Object.entries(input.projects)) {
        const path = `projects["${repo}"]`;
        if (!isObject(value)) {
          errors.push(`${path} must be an object`);
          continue;
        }
        for (const key of Object.keys(value))
          if (!PROJECT_KEYS.has(key)) errors.push(`${path}: unknown key "${key}"`);
        if (
          value.name !== undefined &&
          (typeof value.name !== 'string' || value.name.trim() === '')
        )
          errors.push(`${path}.name must be a non-empty string`);
        const project: ProjectConfig = {};
        if (typeof value.name === 'string') project.name = value.name;
        if (value.vaultPrefixes !== undefined)
          project.vaultPrefixes = strings(value.vaultPrefixes, `${path}.vaultPrefixes`);
        if (value.retireAfterMinutes !== undefined) {
          const m = value.retireAfterMinutes;
          if (m === 'off') project.retireAfterMinutes = 'off';
          else if (typeof m !== 'number' || !Number.isInteger(m) || m < 1)
            errors.push(
              `${path}.retireAfterMinutes must be a whole number of minutes, 1 or more, or "off"`,
            );
          else project.retireAfterMinutes = m;
        }
        if (value.mergeMethod !== undefined) {
          // It becomes `--<method>` on gh's command line: only the three gh knows.
          const m = value.mergeMethod;
          if (typeof m !== 'string' || !(MERGE_METHODS as readonly string[]).includes(m))
            errors.push(`${path}.mergeMethod must be one of ${MERGE_METHODS.join(', ')}`);
          else project.mergeMethod = m as MergeMethod;
        }
        if (value.deleteBranch !== undefined) {
          if (typeof value.deleteBranch !== 'boolean')
            errors.push(`${path}.deleteBranch must be true or false`);
          else project.deleteBranch = value.deleteBranch;
        }
        if (value.cleanOnClose !== undefined) {
          const m = value.cleanOnClose;
          if (typeof m !== 'string' || !(CLEAN_ON_CLOSE as readonly string[]).includes(m))
            errors.push(`${path}.cleanOnClose must be one of ${CLEAN_ON_CLOSE.join(', ')}`);
          else project.cleanOnClose = m as CleanOnClose;
        }
        layer.projects[repo] = project;
      }
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, layer };
}

/**
 * Layers the shared and local files over the built-in values. A field comes from the local file
 * if it sets it, else the shared file, else the built-in default; `projects` merges per project
 * and per field, so a machine can rename one project without restating the rest.
 */
export function mergeConfig(
  shared: ConfigLayer,
  local: ConfigLayer,
): { config: RegistryConfig; sources: Record<ConfigField, ConfigSource> } {
  const config = { ...BUILT_IN_CONFIG };
  const sources = Object.fromEntries(CONFIG_FIELDS.map((f) => [f, 'built-in'])) as Record<
    ConfigField,
    ConfigSource
  >;
  for (const field of [
    'roots',
    'vault',
    'presentations',
    'hidden',
    'links',
    'hydrateVault',
    'laptop',
    'agentBudget',
    'githubReserve',
    'keepFree',
    'remoteHosts',
    'peers',
  ] as const) {
    if (local[field] !== undefined) {
      Object.assign(config, { [field]: local[field] });
      sources[field] = 'local';
    } else if (shared[field] !== undefined) {
      Object.assign(config, { [field]: shared[field] });
      sources[field] = 'shared';
    }
  }
  if (shared.projects || local.projects) {
    const projects: Record<string, ProjectConfig> = {};
    for (const layer of [shared.projects ?? {}, local.projects ?? {}])
      for (const [repo, project] of Object.entries(layer))
        projects[repo] = { ...projects[repo], ...project };
    config.projects = projects;
    sources.projects =
      shared.projects && local.projects ? 'shared+local' : local.projects ? 'local' : 'shared';
  }
  return { config, sources };
}

/**
 * One project's settings, keyed in the config by its id or its folder's name as `scan` does.
 * Several matching keys merge in file order.
 */
export function projectConfigFor(
  config: Pick<RegistryConfig, 'projects'>,
  projectId: string,
  folder?: string,
): ProjectConfig {
  const labels = [projectId, folder].filter(Boolean).map((l) => l!.toLowerCase());
  let found: ProjectConfig = {};
  for (const [repo, value] of Object.entries(config.projects))
    if (labels.includes(repo.toLowerCase())) found = { ...found, ...value };
  return found;
}

/** How Approve & merge merges a project's PRs (#80): its config, else squash and keep the branch. */
export function mergePolicyFor(project: ProjectConfig): MergePolicy {
  return {
    method: project.mergeMethod ?? DEFAULT_MERGE_POLICY.method,
    deleteBranch: project.deleteBranch ?? DEFAULT_MERGE_POLICY.deleteBranch,
  };
}

export interface LoadedConfig {
  config: RegistryConfig;
  sources: Record<ConfigField, ConfigSource>;
  sharedPath: string;
  localPath: string;
  /** Why a file wasn't used, when it wasn't. Its fields fall back to the other layers. */
  problems: string[];
}

/**
 * Reads both layers. A missing local file is created from `DEFAULT_LOCAL_CONFIG` and the roots
 * `guessRoots` finds, so each machine has one to edit, with an empty shared file beside it. A file
 * that doesn't parse or validate is reported and skipped as a whole: a typo shouldn't empty the dashboard, and a half-applied file is harder to reason about.
 */
export function loadRegistryConfig(
  home: string,
  sharedPath = sharedConfigPathIn(home),
  userHome = homedir(),
): LoadedConfig {
  const localPath = join(home, LOCAL_CONFIG_FILE);
  if (!existsSync(localPath)) {
    mkdirSync(dirname(localPath), { recursive: true });
    const first: ConfigLayer = { ...DEFAULT_LOCAL_CONFIG, roots: guessRoots(userHome) };
    writeFileSync(localPath, JSON.stringify(first, null, 2) + '\n');
    // An empty one of its own, or the next start would take this for an install from when the
    // shared file was in the repo, and `adoptSharedConfig` would give it that file's settings.
    const ownShared = sharedConfigPathIn(home);
    if (!existsSync(ownShared)) writeFileSync(ownShared, '{}\n');
  }
  return peekRegistryConfig(home, sharedPath);
}

/** The config in force, read without creating anything: for scripts that only look. */
export function peekRegistryConfig(
  home = join(homedir(), '.signal'),
  sharedPath = sharedConfigPathIn(home),
): LoadedConfig {
  const localPath = join(home, LOCAL_CONFIG_FILE);
  const problems: string[] = [];
  const read = (path: string, label: string): ConfigLayer => {
    if (!existsSync(path)) {
      // The shared file is optional where it lives by default; one named by hand should be there.
      if (path === sharedConfigPathIn(home)) return {};
      problems.push(`${label} ${path} doesn't exist`);
      return {};
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      problems.push(`${label} ${path} is not valid JSON: ${(err as Error).message}`);
      return {};
    }
    const result = validateConfigLayer(parsed);
    if (result.ok) return result.layer;
    problems.push(`${label} ${path} is invalid and was skipped:\n  ${result.errors.join('\n  ')}`);
    return {};
  };
  const shared = read(sharedPath, 'shared');
  const local = read(localPath, 'local');
  return { ...mergeConfig(shared, local), sharedPath, localPath, problems };
}

/**
 * Sets `agentBudget` in this machine's config.local.json (#133), from the Working pane. It
 * changes that one field through `writeLocalConfig`, so a hand edit's other fields survive.
 */
export function writeAgentBudget(
  home: string,
  budget: number | null,
): { ok: true; path: string } | { ok: false; error: string } {
  return writeLocalConfig(home, () => ({ agentBudget: budget }));
}

/** What the setup panel sets: a field left out stays as it is, and `null` turns a folder off. */
export type Settings = Partial<Pick<RegistryConfig, 'roots' | 'vault' | 'presentations'>>;

/** Sets the setup panel's fields in this machine's config.local.json, the rest untouched. */
export function writeSettings(
  home: string,
  settings: Settings,
): { ok: true; path: string } | { ok: false; error: string } {
  return writeLocalConfig(home, () => settings);
}

/**
 * Hides a project from Signal's UI, or brings it back (#154), by adding its id to `hidden` in
 * this machine's config.local.json or taking out every entry that names it (its id, name or
 * folder, any case, as `scan` matches them). A local `hidden` replaces the shared one whole
 * (`mergeConfig`), so the first write seeds it from the list in force, shared entries and all:
 * writing only the new repo would bring back every repo `signal.config.json` hides.
 */
export function writeHidden(
  home: string,
  project: { id: string; labels: string[] },
  hidden: boolean,
  sharedPath = sharedConfigPathIn(home),
): { ok: true; path: string; hidden: string[] } | { ok: false; error: string } {
  const labels = new Set([project.id, ...project.labels].map((l) => l.toLowerCase()));
  const names = (entry: string) => labels.has(entry.toLowerCase());
  let list: string[] = [];
  const written = writeLocalConfig(home, (local) => {
    const now = local.hidden ?? loadRegistryConfig(home, sharedPath).config.hidden;
    if (!hidden) list = now.filter((entry) => !names(entry));
    else list = now.some(names) ? [...now] : [...now, project.id];
    return { hidden: list };
  });
  return written.ok ? { ...written, hidden: list } : written;
}

/**
 * Changes some fields of this machine's config.local.json. It reads the file, merges in what
 * `change` returns, checks the result with the validator startup uses, and writes it through a
 * temporary file and a rename, so a hand edit's other fields survive and a reader never sees
 * half a file. A file that doesn't parse or validate as it stands is left alone and said:
 * fixing it is a person's job, and writing over it would lose what they meant.
 */
function writeLocalConfig(
  home: string,
  change: (local: ConfigLayer) => ConfigLayer,
): { ok: true; path: string } | { ok: false; error: string } {
  const path = join(home, LOCAL_CONFIG_FILE);
  let parsed: unknown = { ...DEFAULT_LOCAL_CONFIG };
  if (existsSync(path)) {
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      return {
        ok: false,
        error: `${path} is not valid JSON, so it was left alone: ${(err as Error).message}`,
      };
    }
    if (!isObject(parsed))
      return { ok: false, error: `${path} is not a JSON object, so it was left alone` };
  }
  const now = validateConfigLayer(parsed);
  if (!now.ok)
    return {
      ok: false,
      error: `${path} is invalid, so it was left alone:\n  ${now.errors.join('\n  ')}`,
    };
  const next = { ...(parsed as Record<string, unknown>), ...change(now.layer) };
  const checked = validateConfigLayer(next);
  if (!checked.ok) return { ok: false, error: checked.errors.join('; ') };
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, path);
  return { ok: true, path };
}

/** One line per field, saying which file it came from; the daemon logs it at startup. */
export function describeSources(loaded: LoadedConfig): string {
  const where: Record<ConfigSource, string> = {
    'built-in': 'built-in default',
    shared: loaded.sharedPath,
    local: loaded.localPath,
    'shared+local': `${loaded.sharedPath} + ${loaded.localPath}`,
  };
  return CONFIG_FIELDS.map((f) => `${f.padEnd(8)} ← ${where[loaded.sources[f]]}`).join('\n');
}

/** Expands a leading `~` and turns separators into `/`, the form git prints. */
export function expandRoot(root: string, home = homedir()): string {
  const expanded =
    root === '~' || root.startsWith('~/') || root.startsWith('~\\')
      ? join(home, root.slice(1))
      : root;
  return expanded.replaceAll('\\', '/');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
