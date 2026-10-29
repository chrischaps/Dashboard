import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  IMAGE_MAX_BYTES,
  TEXT_MAX_LENGTH_CAP,
  type Skill,
  type SkillDashboard,
  type SkillInput,
  type SkillInputType,
  type SkillScope,
  type SkillSource,
} from '@signal/shared';
import { parse as parseYaml } from 'yaml';

/**
 * The skills registry's reads (DESIGN.md §8, #24). Three places hold a SKILL.md:
 *
 *   ~/.claude/skills/<name>/SKILL.md            global, offered everywhere
 *   <project>/.claude/skills/<name>/SKILL.md    that project only (its main checkout)
 *   <plugin>/skills/<name>/SKILL.md             every enabled plugin, named `plugin:name`
 *
 * Enabled plugins are the ones `~/.claude/settings.json` turns on (`enabledPlugins`), found
 * where `plugins/installed_plugins.json` installed them, plus the plugins the Claude app syncs
 * into `plugins/synced/<bucket>/` (its `manifest.json` lists them). Everything here only reads.
 */

export interface SkillRoots {
  /** `~/.claude`. */
  claudeHome: string;
  /** Registered projects: where to look for `.claude/skills`. */
  projects: { id: string; path: string }[];
}

/** One folder of skills and what the ones inside it are. */
export interface SkillDir {
  dir: string;
  source: SkillSource;
  projectId: string | null;
  /** A plugin's name, which prefixes its skills' names. */
  plugin: string | null;
}

const slashes = (p: string) => p.replaceAll('\\', '/');

/** Every folder that can hold skills, whether or not it exists. */
export async function skillDirs(roots: SkillRoots): Promise<SkillDir[]> {
  const dirs: SkillDir[] = [
    { dir: join(roots.claudeHome, 'skills'), source: 'global', projectId: null, plugin: null },
  ];
  for (const p of roots.projects)
    dirs.push({
      dir: join(p.path, '.claude', 'skills'),
      source: 'repo',
      projectId: p.id,
      plugin: null,
    });
  for (const p of await enabledPlugins(roots.claudeHome))
    dirs.push({ dir: join(p.dir, 'skills'), source: 'plugin', projectId: null, plugin: p.name });
  return dirs;
}

/** Reads every skill under `roots`. A folder that's missing or unreadable holds none. */
export async function scanSkills(roots: SkillRoots): Promise<Skill[]> {
  const found = await Promise.all((await skillDirs(roots)).map(skillsIn));
  const byId = new Map<string, Skill>();
  // Two plugins can't share a name, but two installs of one can; the first wins.
  for (const skill of found.flat()) if (!byId.has(skill.id)) byId.set(skill.id, skill);
  return [...byId.values()];
}

async function skillsIn(at: SkillDir): Promise<Skill[]> {
  let entries;
  try {
    entries = await readdir(at.dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills: Skill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const path = join(at.dir, entry.name, 'SKILL.md');
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch {
      continue;
    }
    skills.push(parseSkill(path, text, at, entry.name));
  }
  return skills;
}

/**
 * One SKILL.md into a `Skill`. Its name is the frontmatter's `name`, else its folder's. A
 * frontmatter that won't parse, or a `dashboard:` block that's wrong, doesn't hide the skill:
 * it's listed as a plain skill with `problem` saying why.
 */
export function parseSkill(path: string, text: string, at: SkillDir, folder: string): Skill {
  const problems: string[] = [];
  let front: Record<string, unknown> = {};
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (m) {
    try {
      const parsed: unknown = parseYaml(m[1]!);
      if (isRecord(parsed)) front = parsed;
      else problems.push('frontmatter is not a map');
    } catch (err) {
      problems.push(`frontmatter: ${(err as Error).message.split('\n')[0]}`);
    }
  } else problems.push('no frontmatter');

  const bare = typeof front.name === 'string' && /^[\w.-]+$/.test(front.name) ? front.name : folder;
  const name = at.plugin ? `${at.plugin}:${bare}` : bare;
  const id =
    at.source === 'repo'
      ? `repo:${at.projectId}:${bare}`
      : at.source === 'plugin'
        ? `plugin:${name}`
        : `global:${bare}`;

  let dashboard: SkillDashboard | null = null;
  if (front.dashboard !== undefined && front.dashboard !== null) {
    const read = readDashboard(front.dashboard, dirname(path), bare);
    dashboard = read.dashboard;
    problems.push(...read.problems);
  }

  return {
    id,
    name,
    source: at.source,
    projectId: at.projectId,
    path: slashes(path),
    description: typeof front.description === 'string' ? front.description.trim() : null,
    dashboard,
    ...(problems.length > 0 ? { problem: problems.join('; ') } : {}),
  };
}

const SCOPES: readonly SkillScope[] = ['global', 'project', 'issue'];
const INPUT_TYPES: readonly SkillInput['type'][] = [
  'string',
  'number',
  'boolean',
  'issue',
  'choice',
  'text',
  'images',
];

/** The `dashboard:` block, with defaults for what it leaves out and a note for what's wrong. */
export function readDashboard(
  raw: unknown,
  skillDir: string,
  name: string,
): { dashboard: SkillDashboard | null; problems: string[] } {
  if (!isRecord(raw)) return { dashboard: null, problems: ['dashboard: is not a map'] };
  const problems: string[] = [];
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : name;

  let scope: SkillScope = 'global';
  if (raw.scope !== undefined) {
    if (SCOPES.includes(raw.scope as SkillScope)) scope = raw.scope as SkillScope;
    else problems.push(`dashboard.scope "${String(raw.scope)}" is not global, project or issue`);
  }

  const inputs: SkillInput[] = [];
  if (raw.inputs !== undefined && raw.inputs !== null) {
    if (!Array.isArray(raw.inputs)) problems.push('dashboard.inputs is not a list');
    else
      for (const item of raw.inputs) {
        const input = readInput(item);
        if (typeof input === 'string') problems.push(input);
        else inputs.push(input);
      }
  }

  let result: SkillDashboard['result'] = 'session';
  if (raw.result === 'json') result = 'json';
  else if (raw.result !== undefined && raw.result !== 'session')
    problems.push(`dashboard.result "${String(raw.result)}" is not json or session`);

  let schema: string | null = null;
  if (typeof raw.schema === 'string' && raw.schema) {
    const at = isAbsolute(raw.schema) ? raw.schema : resolve(skillDir, raw.schema);
    if (existsSync(at)) schema = slashes(at);
    else problems.push(`dashboard.schema ${raw.schema} is not there`);
  }
  if (result === 'json' && !schema) problems.push('dashboard.result is json but has no schema');

  let resultFile = false;
  if (raw.resultFile === true) {
    if (result === 'json') resultFile = true;
    else problems.push('dashboard.resultFile needs result: json');
  } else if (raw.resultFile !== undefined && raw.resultFile !== false)
    problems.push('dashboard.resultFile is not true or false');

  const icon = typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon.trim() : null;
  return {
    dashboard: {
      label,
      scope,
      icon,
      inputs,
      result,
      schema,
      ...(resultFile ? { resultFile } : {}),
    },
    problems,
  };
}

/**
 * `- issue` or `- { name, label, type, required, default, options, hidden }`, plus `maxLength`
 * for a `text` input and `max` and `maxBytes` for an `images` one (#104).
 */
function readInput(item: unknown): SkillInput | string {
  if (typeof item === 'string' && item.trim())
    return { name: item.trim(), label: item.trim(), type: 'string', required: false };
  if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim())
    return 'dashboard.inputs has an entry without a name';
  const type = item.type === undefined ? 'string' : item.type;
  if (!INPUT_TYPES.includes(type as SkillInput['type']))
    return `dashboard.inputs.${item.name}: type "${String(type)}" is unknown`;
  const input: SkillInput = {
    name: item.name.trim(),
    label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : item.name,
    type: type as SkillInput['type'],
    required: item.required === true,
  };
  const d = item.default;
  if (input.type === 'images') {
    if (d !== undefined) return `dashboard.inputs.${input.name}: images can't have a default`;
  } else if (typeof d === 'string' || typeof d === 'number' || typeof d === 'boolean')
    input.default = d;
  if (Array.isArray(item.options)) input.options = item.options.map(String);
  if (item.hidden === true) input.hidden = true;

  // Limits: a whole number in range, or the input is refused rather than run unbounded.
  const limit = (key: 'maxLength' | 'max' | 'maxBytes', type: SkillInputType, top: number) => {
    const v = item[key];
    if (v === undefined) return null;
    if (input.type !== type) return `dashboard.inputs.${input.name}: ${key} is for ${type} inputs`;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > top)
      return `dashboard.inputs.${input.name}: ${key} must be a whole number from 1 to ${top}`;
    input[key] = v;
    return null;
  };
  const wrong =
    limit('maxLength', 'text', TEXT_MAX_LENGTH_CAP) ??
    limit('max', 'images', 20) ??
    limit('maxBytes', 'images', IMAGE_MAX_BYTES);
  return wrong ?? input;
}

// --- Plugins ------------------------------------------------------------------------------

export interface PluginDir {
  name: string;
  dir: string;
}

/** The plugins Claude Code would load for Chris: turned on in settings, or synced by the app. */
export async function enabledPlugins(claudeHome: string): Promise<PluginDir[]> {
  const out: PluginDir[] = [];
  const settings = await readJson(join(claudeHome, 'settings.json'));
  const installed = await readJson(join(claudeHome, 'plugins', 'installed_plugins.json'));
  const enabled =
    isRecord(settings) && isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
  const installs = isRecord(installed) && isRecord(installed.plugins) ? installed.plugins : {};
  for (const [key, on] of Object.entries(enabled)) {
    if (on !== true) continue;
    const list = installs[key];
    const first = Array.isArray(list) ? (list[0] as unknown) : undefined;
    if (isRecord(first) && typeof first.installPath === 'string')
      out.push({ name: key.split('@')[0]!, dir: first.installPath });
  }

  // Synced plugins: plugins/synced/<bucket>/<folder>/, listed in that bucket's manifest.json.
  const synced = join(claudeHome, 'plugins', 'synced');
  for (const bucket of await dirsIn(synced)) {
    const manifest = await readJson(join(synced, bucket, 'manifest.json'));
    if (!isRecord(manifest) || !Array.isArray(manifest.plugins)) continue;
    const listed = new Map<string, unknown>();
    for (const p of manifest.plugins)
      if (isRecord(p) && typeof p.name === 'string') listed.set(p.name, p);
    for (const folder of await dirsIn(join(synced, bucket))) {
      const dir = join(synced, bucket, folder);
      const meta = await readJson(join(dir, '.claude-plugin', 'plugin.json'));
      const name =
        isRecord(meta) && typeof meta.name === 'string' ? meta.name : folder.split('~')[0]!;
      const entry = listed.get(name);
      if (!isRecord(entry) || entry.installationPreference === 'disabled') continue;
      out.push({ name, dir });
    }
  }
  return out;
}

async function dirsIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
