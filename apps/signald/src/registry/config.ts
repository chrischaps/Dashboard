import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * `signal.config.json` (DESIGN.md §6): where to look for repos, and what Signal can't learn
 * from git alone. Projects are named by their folder, e.g. `Modular` is shown as Soba.
 */
export interface RegistryConfig {
  /** Folders whose direct children are scanned for repos. `~` is the home folder. */
  roots: string[];
  /** Repos that are listed but hidden in the UI, by folder, id or name. */
  hidden: string[];
  /** Repos that share code. Each pair is linked both ways. */
  links: [string, string][];
  projects: Record<string, ProjectConfig>;
}

export interface ProjectConfig {
  /** The name to show, e.g. `Soba` for the `Modular` folder. */
  name?: string;
  /** Vault note titles that start with one of these belong to the project (§6). */
  vaultPrefixes?: string[];
}

/** What a fresh install gets, written to `<home>/signal.config.json` on first run. */
export const DEFAULT_REGISTRY_CONFIG: RegistryConfig = {
  roots: ['~/dev'],
  // Clones of other people's code: present, but not part of the workshop.
  hidden: ['ardour', 'TUT-2D-Platformer-COMPLETED'],
  links: [
    ['TheCapitol', 'Flint'],
    ['Modular', 'Seoul'],
    ['Windowsill', 'chaps-dev'],
    ['Terrarium', 'chaps-dev'],
  ],
  projects: {
    TheCapitol: { name: 'The Capitol', vaultPrefixes: ['The Capitol', 'Capitol '] },
    Modular: { name: 'Soba', vaultPrefixes: ['Soba ', 'Modular '] },
    Flint: { vaultPrefixes: ['Flint', 'FlintKart'] },
    Seoul: { vaultPrefixes: ['Seoul '] },
    Terrarium: { vaultPrefixes: ['Terrarium '] },
    Windowsill: { vaultPrefixes: ['Windowsill '] },
    Dashboard: { name: 'Signal', vaultPrefixes: ['Signal ', 'Dashboard ', 'Sweep '] },
    'chaps-dev': { name: 'chaps.dev', vaultPrefixes: ['chaps.dev'] },
  },
};

export const REGISTRY_CONFIG_FILE = 'signal.config.json';

/** A config is either usable or a list of what's wrong with it, each with its JSON path. */
export type Validated = { ok: true; config: RegistryConfig } | { ok: false; errors: string[] };

export function validateRegistryConfig(input: unknown): Validated {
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
  const known = new Set(['$schema', 'roots', 'hidden', 'links', 'projects']);
  for (const key of Object.keys(input)) if (!known.has(key)) errors.push(`unknown key "${key}"`);

  const roots = strings(input.roots ?? DEFAULT_REGISTRY_CONFIG.roots, 'roots');
  if (Array.isArray(input.roots) && roots.length === 0)
    errors.push('roots must name at least one folder');
  const hidden = strings(input.hidden ?? [], 'hidden');

  const links: [string, string][] = [];
  const rawLinks = input.links ?? [];
  if (!Array.isArray(rawLinks)) errors.push('links must be an array of [a, b] pairs');
  else
    rawLinks.forEach((pair, i) => {
      const ok =
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((p) => typeof p === 'string' && p !== '');
      if (!ok) errors.push(`links[${i}] must be a pair of repo names, like ["Modular", "Seoul"]`);
      else if (pair[0] === pair[1]) errors.push(`links[${i}] links "${pair[0]}" to itself`);
      else links.push([pair[0], pair[1]]);
    });

  const projects: Record<string, ProjectConfig> = {};
  const rawProjects = input.projects ?? {};
  if (!isObject(rawProjects)) errors.push('projects must be an object keyed by folder name');
  else
    for (const [folder, value] of Object.entries(rawProjects)) {
      const path = `projects.${folder}`;
      if (!isObject(value)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      for (const key of Object.keys(value))
        if (key !== 'name' && key !== 'vaultPrefixes') errors.push(`${path}: unknown key "${key}"`);
      if (value.name !== undefined && (typeof value.name !== 'string' || value.name.trim() === ''))
        errors.push(`${path}.name must be a non-empty string`);
      const project: ProjectConfig = {};
      if (typeof value.name === 'string') project.name = value.name;
      if (value.vaultPrefixes !== undefined)
        project.vaultPrefixes = strings(value.vaultPrefixes, `${path}.vaultPrefixes`);
      projects[folder] = project;
    }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, config: { roots, hidden, links, projects } };
}

export interface LoadedRegistryConfig {
  config: RegistryConfig;
  path: string;
  /** Why the file wasn't used, when it wasn't; the default stands in for it. */
  errors: string[];
}

/**
 * Reads `<home>/signal.config.json`, writing the default there first if it's missing so there
 * is a file to edit. A file that doesn't parse or validate is reported and the default is used:
 * a typo shouldn't empty the dashboard.
 */
export function loadRegistryConfig(home: string): LoadedRegistryConfig {
  const path = join(home, REGISTRY_CONFIG_FILE);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(DEFAULT_REGISTRY_CONFIG, null, 2) + '\n');
    return { config: DEFAULT_REGISTRY_CONFIG, path, errors: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return {
      config: DEFAULT_REGISTRY_CONFIG,
      path,
      errors: [`not valid JSON: ${(err as Error).message}`],
    };
  }
  const result = validateRegistryConfig(parsed);
  return result.ok
    ? { config: result.config, path, errors: [] }
    : { config: DEFAULT_REGISTRY_CONFIG, path, errors: result.errors };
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
