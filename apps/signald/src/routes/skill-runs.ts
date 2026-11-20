import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import {
  IMAGE_MAX_BYTES,
  IMAGES_MAX,
  isRunLive,
  TEXT_MAX_LENGTH,
  type Skill,
  type SkillRunDenied,
  type SkillRunInvalid,
  type SkillRunRequest,
  type SkillRunStarted,
} from '@signal/shared';
import { parseClaudeJson, permissionDenials, slashPrompt, type Claude } from '../actions/claude.js';
import type { RunProcesses } from '../actions/run-processes.js';
import type { Runs } from '../actions/runs.js';
import { checkSchema } from '../actions/schema.js';
import { tooBig, type Uploads } from '../uploads/uploads.js';
import type { RouteModule } from './index.js';

/**
 * Skill runs with a structured result (#26, DESIGN.md §8).
 *
 *   POST /api/skills/run   `SkillRunRequest` → 202 `SkillRunStarted`. Token required (it's a
 *                          POST). 200 and the run already going, `resumed`, when this skill
 *                          is still running in this project (#98). Only a skill whose `dashboard.result` is `json`, with a
 *                          schema; anything else runs as a session (#22's launch).
 *
 * The run is `claude -p "/<skill> <inputs>" --output-format json --json-schema <schema>`,
 * an argument array through `actions.claude` (no shell), in the project's checkout. The
 * route answers at once with the run, `running`; the end arrives as `run.updated`:
 *
 *   done     `run.result` is the skill's answer, checked against its schema;
 *   failed   `{ error }`; `SkillRunDenied` (`{ error, denials, said }`) when claude denied a
 *            tool call, whatever the skill answered after (#90); or `SkillRunInvalid`
 *            (`{ error, problems, value }`) when the skill answered something its schema
 *            doesn't allow.
 *
 * A skill with `dashboard.resultFile` (#120) writes its answer to a file instead of saying it:
 * claude reading 190 KB of sweep plan back as its answer took 10 minutes, the inventory under
 * one. The daemon makes `<home>/runs/<random>/`, puts `result-file=<that>/result.json` at the
 * end of the prompt line, and passes no `--json-schema`, so claude answers in a sentence. When
 * claude exits, the daemon reads that one path, read-only, and nothing the skill names: a file
 * that isn't there, resolves outside the folder (a link), is over `RESULT_FILE_MAX` or isn't
 * JSON fails the run, keeping what claude said. Then the schema check and `run.result` are as
 * above, and the folder is removed. #90's denial rule comes first, as for any skill run.
 *
 * No `--allowedTools` and no permission mode: what a skill may run is its own `allowed-tools`
 * frontmatter, which `-p` honours, so the grant stays narrow and travels with the skill.
 *
 * Not `--bg`: a background session has no `--output-format json` result to collect (#21), and
 * a skill with a JSON answer is a short, read-only job. A long one still runs here, just with
 * the run showing `running` for longer.
 */
export const skillRunRoutes: RouteModule = (api, { store, actions, uploads, resultsDir }) => {
  api.post('/skills/run', async (c) => {
    let body: SkillRunRequest;
    try {
      body = await c.req.json<SkillRunRequest>();
    } catch {
      return c.json({ error: 'the body is not JSON' }, 400);
    }
    if (typeof body?.skillId !== 'string') return c.json({ error: 'skillId is required' }, 400);

    const state = store.snapshot();
    const skill = state.skills[body.skillId];
    if (!skill) return c.json({ error: 'no such skill' }, 404);
    const dashboard = skill.dashboard;
    if (dashboard?.result !== 'json')
      return c.json({ error: `${skill.name} has no JSON result; launch it as a session` }, 400);
    if (!dashboard.schema) return c.json({ error: `${skill.name} has no schema` }, 400);

    const projectId = skill.source === 'repo' ? skill.projectId : (body.projectId ?? null);
    const project = projectId ? state.projects[projectId] : null;
    if (projectId && !project) return c.json({ error: 'no such project' }, 404);

    // One run of a skill at a time per project (#98): a sweep takes minutes, and a second
    // click, a second tab or a reopened overlay should find the one going, not start another.
    const going = Object.values(state.runs).find(
      (r) =>
        r.kind === 'skill' && r.skillId === skill.id && r.projectId === projectId && isRunLive(r),
    );
    if (going) return c.json<SkillRunStarted>({ run: going, resumed: true }, 200);

    if (body.model !== undefined && !/^[\w.[\]-]{1,64}$/.test(String(body.model)))
      return c.json({ error: 'not a model name' }, 400);

    const text = inputText(skill, body.inputs ?? {}, uploads);
    if (typeof text !== 'string') return c.json({ error: text.error }, 400);

    let schemaText: string;
    let schema: unknown;
    try {
      schema = JSON.parse(await readFile(dashboard.schema, 'utf8')) as unknown;
      schemaText = JSON.stringify(forClaude(schema));
    } catch {
      return c.json({ error: `${skill.name}'s schema is missing or not JSON` }, 400);
    }

    // A file-backed result (#120): the folder exists before claude starts, for the skill to
    // write into, and the path the skill is told is the only one read back.
    let out: ResultFile | null = null;
    if (dashboard.resultFile) {
      const dir = join(resultsDir, randomUUID());
      try {
        await mkdir(dir, { recursive: true });
      } catch {
        return c.json({ error: `can't make a folder for ${skill.name}'s result` }, 500);
      }
      out = { dir, path: join(dir, 'result.json') };
    }
    const prompt = out
      ? `${text} result-file=${/\s/.test(out.path) ? JSON.stringify(out.path) : out.path}`
      : text;

    const args = [
      '-p',
      slashPrompt(skill.name, prompt),
      '--output-format',
      'json',
      ...(out ? [] : ['--json-schema', schemaText]),
      ...(body.model ? ['--model', body.model] : []),
      // The files its inputs name live outside the project; let it Read there too (#104).
      ...(takesFiles(skill) ? ['--add-dir', uploads.dir] : []),
    ];
    const run = actions.runs.create({
      kind: 'skill',
      args,
      status: 'running',
      skillId: skill.id,
      projectId,
    });
    void finish(
      actions.claude,
      actions.runs,
      actions.processes,
      run.id,
      args,
      project?.path ?? homedir(),
      schema,
      out,
    );
    return c.json<SkillRunStarted>({ run }, 202);
  });
};

/** Where a file-backed run's skill writes its result (#120): `path` is `<dir>/result.json`. */
interface ResultFile {
  dir: string;
  path: string;
}

/** The largest result file the daemon reads (#120). A 173-item sweep plan is about 190 KB. */
export const RESULT_FILE_MAX = 16 * 1024 * 1024;

/**
 * Reads a file-backed result (#120): `path` must be inside `dir`, as written and once links are
 * resolved, at most `RESULT_FILE_MAX`, and JSON (a UTF-8 BOM is allowed). Never throws.
 */
export async function readResultFile(
  dir: string,
  path: string,
): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  const inside = (base: string, p: string) => {
    const rel = relative(base, p);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };
  if (!inside(dir, path))
    return { ok: false, error: "the result file is outside the run's folder" };
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    return { ok: false, error: 'the skill wrote no result file' };
  }
  try {
    if (!inside(await realpath(dir), real))
      return { ok: false, error: "the result file resolves outside the run's folder" };
    const info = await stat(real);
    if (!info.isFile()) return { ok: false, error: 'the result file is not a file' };
    if (info.size > RESULT_FILE_MAX)
      return { ok: false, error: `the result file is ${info.size} bytes, over ${RESULT_FILE_MAX}` };
    const raw = await readFile(real, 'utf8');
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    try {
      return { ok: true, value: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, error: 'the result file is not JSON' };
    }
  } catch (e) {
    return {
      ok: false,
      error: `can't read the result file: ${e instanceof Error ? e.message : e}`,
    };
  }
}

/** Runs claude and ends the run with what it said. Never throws: every end is a run update. */
async function finish(
  claude: Claude,
  runs: Runs,
  processes: RunProcesses | undefined,
  id: string,
  args: string[],
  cwd: string,
  schema: unknown,
  resultFile: ResultFile | null,
): Promise<void> {
  // A run that signald already ended (a stop, #305) keeps the reason it was given.
  const end: Runs['finish'] = (runId, status, result) => {
    const now = runs.get(runId);
    return now && !isRunLive(now) ? now : runs.finish(runId, status, result);
  };
  try {
    const out = await claude(args, {
      cwd,
      // An empty, closed stdin: with an open one, `claude -p` waits 3 s for input first.
      input: '',
      // #305: what claude starts can outlive it, so the run keeps claude's pid to end its tree.
      onSpawn: (pid) => processes?.record(id, pid),
    });
    // Claude is done; anything it started and left running ends with the run.
    await processes?.end(id);
    const denials = permissionDenials(out.stdout);
    if (denials.length > 0) {
      const parsed = parseClaudeJson(out.stdout);
      const value = parsed.ok ? parsed.value : parsed.error;
      const one = denials.length === 1;
      const denied: SkillRunDenied = {
        // Plain words for whoever ran it (#195); the panel adds the skill author's detail.
        error: `the agent tried ${one ? 'something' : `${denials.length} things`} this skill isn't allowed to do, so the run stopped`,
        denials,
        said: typeof value === 'string' ? value.slice(0, 2000) : null,
      };
      end(id, 'failed', denied);
      return;
    }
    const parsed = parseClaudeJson(out.stdout);
    if (!parsed.ok) {
      const why = out.exitCode !== 0 && out.stderr.trim() ? out.stderr.trim() : parsed.error;
      end(id, 'failed', { error: why.slice(0, 2000) });
      return;
    }
    let value = parsed.value;
    if (resultFile) {
      const file = await readResultFile(resultFile.dir, resultFile.path);
      if (!file.ok) {
        const said = typeof value === 'string' && value.trim() ? ` It said: ${value.trim()}` : '';
        end(id, 'failed', { error: `${file.error}.${said}`.slice(0, 2000) });
        return;
      }
      value = file.value;
    }
    const problems = checkSchema(value, schema);
    if (problems.length > 0) {
      const invalid: SkillRunInvalid = {
        error: 'the result does not match its schema',
        problems,
        value,
      };
      end(id, 'failed', invalid);
      return;
    }
    end(id, 'done', value);
  } catch (e) {
    end(id, 'failed', { error: e instanceof Error ? e.message : String(e) });
  } finally {
    // A throw before the end above still mustn't leave claude's tree running.
    await processes?.end(id).catch(() => []);
    // The result is in the run now; the file was only its way in (#120).
    if (resultFile) await rm(resultFile.dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The schema as claude's `--json-schema` takes it: without `$schema` and `$id`. Claude's
 * validator refuses a draft 2020-12 `$schema` URI ("no schema with key or ref"), which
 * `sweep`'s schema and most hand-written ones carry; the keywords themselves it reads fine.
 * The daemon still checks the answer against the file as written.
 */
export function forClaude(schema: unknown): unknown {
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return schema;
  const rest = { ...(schema as Record<string, unknown>) };
  delete rest.$schema;
  delete rest.$id;
  return rest;
}

/** A `text` input longer than this, or with a line break, goes to the skill as a file (#104). */
export const INLINE_TEXT_MAX = 300;

/** True for a skill whose inputs can hand it files under `<home>/uploads` to Read (#104). */
export const takesFiles = (skill: Pick<Skill, 'dashboard'>): boolean =>
  (skill.dashboard?.inputs ?? []).some((i) => i.type === 'text' || i.type === 'images');

/**
 * The text after `/<skill>`: each input as `name=value`, in the order the skill lists them,
 * strings with spaces or quotes JSON-quoted. Checked against the skill's inputs: a missing
 * required one, an unknown one or a wrong type is a 400, not a confused run.
 *
 * Two kinds go as files, so the prompt line stays one tidy line (#104):
 *   text     short and one line: JSON-quoted like a string. Longer, or with a line break:
 *            written to `<home>/uploads/<sha256>.txt` and passed as `name=@<path>`, exactly
 *            as typed, for the skill to Read.
 *   images   upload ids from POST /api/uploads, passed as a JSON list of absolute paths:
 *            `shots=["C:/Users/…/.signal/uploads/<sha256>.png"]`.
 */
export function inputText(
  skill: Pick<Skill, 'name' | 'dashboard'>,
  given: Record<string, unknown>,
  uploads?: Pick<Uploads, 'find' | 'saveText'>,
): string | { error: string } {
  const inputs = skill.dashboard?.inputs ?? [];
  if (typeof given !== 'object' || given === null || Array.isArray(given))
    return { error: 'inputs is not an object' };
  for (const key of Object.keys(given))
    if (!inputs.some((i) => i.name === key)) return { error: `${skill.name} has no input ${key}` };
  const parts: string[] = [];
  for (const input of inputs) {
    const raw = Object.hasOwn(given, input.name) ? given[input.name] : input.default;
    if (raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) {
      if (input.required) return { error: `${input.label} is required` };
      continue;
    }
    const bad = { error: `${input.label} is not a valid ${input.type}` };
    let value: string;
    switch (input.type) {
      case 'text': {
        if (typeof raw !== 'string') return bad;
        const max = input.maxLength ?? TEXT_MAX_LENGTH;
        if (raw.length > max)
          return { error: `${input.label} is ${raw.length} characters, over its ${max} limit` };
        if (raw.length <= INLINE_TEXT_MAX && !/[\r\n]/.test(raw)) {
          value = /^[^\s"'\\]+$/.test(raw) ? raw : JSON.stringify(raw);
          break;
        }
        if (!uploads) return { error: `${input.label} is too long to pass without a file` };
        const path = uploads.saveText(raw);
        value = /\s/.test(path) ? `@${JSON.stringify(path)}` : `@${path}`;
        break;
      }
      case 'images': {
        if (!Array.isArray(raw) || !raw.every((id) => typeof id === 'string')) return bad;
        const max = input.max ?? IMAGES_MAX;
        if (raw.length > max)
          return { error: `${input.label} takes at most ${max} image${max === 1 ? '' : 's'}` };
        const limit = input.maxBytes ?? IMAGE_MAX_BYTES;
        const paths: string[] = [];
        for (const id of raw as string[]) {
          const found = uploads?.find(id);
          if (!found) return { error: `${input.label}: no upload ${id.slice(0, 80)}` };
          if (found.bytes > limit)
            return { error: `${input.label}: ${tooBig(found.bytes, limit)}` };
          paths.push(found.path);
        }
        value = JSON.stringify(paths);
        break;
      }
      case 'number':
      case 'issue':
        if (typeof raw !== 'number' || !Number.isFinite(raw)) return bad;
        if (input.type === 'issue' && (!Number.isInteger(raw) || raw < 1)) return bad;
        value = String(raw);
        break;
      case 'boolean':
        if (typeof raw !== 'boolean') return bad;
        value = String(raw);
        break;
      case 'choice':
        if (typeof raw !== 'string' || !(input.options ?? []).includes(raw))
          return { error: `${input.label} is not one of its options` };
        value = raw;
        break;
      default:
        if (typeof raw !== 'string') return bad;
        if (raw.length > 2000) return { error: `${input.label} is too long` };
        value = /^[^\s"'\\]+$/.test(raw) ? raw : JSON.stringify(raw);
    }
    parts.push(`${input.name}=${value}`);
  }
  return parts.join(' ');
}
