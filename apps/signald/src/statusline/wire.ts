import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StatusLineOverride, StatusLineResult, StatusLineStatus } from '@signal/shared';

/**
 * The usage hook in Claude Code's status line (#158), as spike #157 designed it
 * (docs/spikes/statusline-wiring.md). Signal writes `statusLine` in `~/.claude/settings.json`
 * and nothing else. The command calls Signal's own copy of the hook, never a checkout, and an
 * existing status line is wrapped whole as one quoted string:
 *
 *   bash ~/.signal/usage-hook.sh bash -c '<the old command, each ' written as '\''>'
 *
 * so pipes, `$(…)` and quotes in it run exactly as before. Signal reads its own wrapper back,
 * which is how a second click knows there's nothing to do and how undo finds the old command.
 */
export interface StatusLineDeps {
  /** Signal's home (`~/.signal`, or `$SIGNAL_HOME`): the hook's copy, backups and the record. */
  home: string;
  /** `~/.claude/settings.json`, or under `$CLAUDE_CONFIG_DIR`. */
  settingsPath: string;
  /** `scripts/usage-hook.sh` in this checkout: what's copied to `<home>/usage-hook.sh`. */
  hookSource: string;
  /** The user's home, so the default hook is written `~/.signal/usage-hook.sh`. */
  userHome: string;
  /** Why Claude Code couldn't run a bash status line here, or null when it can. */
  noBash: () => string | null;
  /** Managed settings files: they beat the user's, and Signal can't write them. */
  managed: string[];
  /** The registered projects, whose own settings may set a status line of their own. */
  projects: () => { name: string; path: string }[];
}

/** This checkout's hook, the one signald copies on each start. */
export const HOOK_SOURCE = fileURLToPath(
  new URL('../../../../scripts/usage-hook.sh', import.meta.url),
);

/** The defaults for this machine; app.ts fills in what tests don't pass. */
export function statusLineDefaults(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Omit<StatusLineDeps, 'projects'> {
  return {
    home,
    settingsPath: join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json'),
    hookSource: HOOK_SOURCE,
    userHome: homedir(),
    noBash: () => noGitBash(env),
    managed: managedSettings(),
  };
}

/** Copies the hook to `<home>/usage-hook.sh` when it differs. signald does it on each start. */
export function installHook(home: string, source: string = HOOK_SOURCE): string | null {
  const to = join(home, 'usage-hook.sh');
  if (!existsSync(source)) return existsSync(to) ? to : null;
  const bytes = readFileSync(source);
  const there = existsSync(to) ? readFileSync(to) : null;
  if (!there?.equals(bytes)) {
    mkdirSync(home, { recursive: true });
    copyFileSync(source, to);
  }
  return to;
}

// --- The command --------------------------------------------------------------------------

const slashes = (p: string) => p.replaceAll('\\', '/');
/** One single-quoted shell word, whatever `s` holds. */
export const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * The hook as the command names it: `~/.signal/usage-hook.sh` for the default home, which
 * bash expands on Windows too, or the absolute path, with `/` and quoted, for `$SIGNAL_HOME`.
 */
export function hookWord(home: string, userHome: string): string {
  const path = slashes(join(home, 'usage-hook.sh'));
  const tilde = slashes(join(userHome, '.signal', 'usage-hook.sh'));
  return path.toLowerCase() === tilde.toLowerCase() ? '~/.signal/usage-hook.sh' : quote(path);
}

/** The command Signal writes: the hook alone, or the hook wrapping the old command. */
export function wrapped(hook: string, inner: string | null): string {
  return inner === null ? `bash ${hook}` : `bash ${hook} bash -c ${quote(inner)}`;
}

/** The old command back out of one Signal wrote; null if it wrapped none; undefined if not Signal's. */
export function unwrapped(hook: string, command: string): string | null | undefined {
  if (command === `bash ${hook}`) return null;
  const head = `bash ${hook} bash -c `;
  if (!command.startsWith(head)) return undefined;
  const body = command.slice(head.length);
  if (!/^'(?:[^']|'\\'')*'$/.test(body)) return undefined;
  return body.slice(1, -1).replaceAll(`'\\''`, "'");
}

type Plan =
  | { action: 'add' | 'wrap'; statusLine: StatusLine }
  | { action: 'wired' | 'by-hand' }
  | { action: 'refuse'; why: string };

type StatusLine = { type: 'command'; command: string } & Record<string, unknown>;

/** What one click would do to these settings. */
export function plan(settings: Record<string, unknown>, hook: string): Plan {
  const sl = settings.statusLine as Record<string, unknown> | null | undefined;
  if (sl == null)
    return { action: 'add', statusLine: { type: 'command', command: wrapped(hook, null) } };
  if (typeof sl !== 'object' || sl.type !== 'command' || typeof sl.command !== 'string')
    return {
      action: 'refuse',
      why: `its statusLine has a shape Signal doesn't know: ${JSON.stringify(sl)}`,
    };
  if (unwrapped(hook, sl.command) !== undefined) return { action: 'wired' };
  if (sl.command.includes('usage-hook.sh')) return { action: 'by-hand' };
  return {
    action: 'wrap',
    statusLine: { ...sl, type: 'command', command: wrapped(hook, sl.command) },
  };
}

// --- The file -----------------------------------------------------------------------------

type Read =
  | { ok: true; text: string | null; settings: Record<string, unknown> }
  | { ok: false; text: string; why: string };

function readSettings(path: string): Read {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (text === null || text.trim() === '') return { ok: true, text, settings: {} };
  try {
    const settings = JSON.parse(text) as unknown;
    if (settings && typeof settings === 'object' && !Array.isArray(settings))
      return { ok: true, text, settings: settings as Record<string, unknown> };
    return { ok: false, text, why: 'it holds something other than a JSON object' };
  } catch (e) {
    // Claude Code takes strict JSON too: a comment or a trailing comma is its Settings Error.
    return { ok: false, text, why: `it isn't JSON Signal can read (${(e as Error).message})` };
  }
}

/** The settings as the file had them: its indent, its line ends, its final newline. */
function format(settings: Record<string, unknown>, like: string | null): string {
  const indent = like?.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? '  ';
  const eol = like?.includes('\r\n') ? '\r\n' : '\n';
  const body = JSON.stringify(settings, null, indent).replaceAll('\n', eol);
  return like === null || /\n$/.test(like) ? body + eol : body;
}

/**
 * Writes `settings.json` from what's there now, atomically: a temp file beside it, renamed
 * over it. Claude Code writes the same file (`/model`, `/config`), so it's read again just
 * before the rename, and if it changed the whole step starts over from the new text.
 * `step` returns the new settings, or a reason not to write.
 */
function rewrite<T extends object>(
  path: string,
  step: (
    read: Extract<Read, { ok: true }>,
  ) => { next: Record<string, unknown>; done: T } | { stop: StopWith },
  beforeRename: (text: string | null) => void,
): T | { stop: StopWith } {
  for (let attempt = 0; attempt < 3; attempt++) {
    const read = readSettings(path);
    if (!read.ok) return { stop: { why: `Signal won't edit ${slashes(path)}: ${read.why}` } };
    const out = step(read);
    if ('stop' in out) return out;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.signal-${process.pid}`;
    writeFileSync(tmp, format(out.next, read.text));
    const now = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (now !== read.text) {
      rmSync(tmp, { force: true });
      continue;
    }
    beforeRename(read.text);
    renameSync(tmp, path);
    return out.done;
  }
  return { stop: { why: `${slashes(path)} kept changing while Signal wrote it; try again` } };
}

type StopWith = { why: string };

// --- What Signal did ----------------------------------------------------------------------

interface WiredRecord {
  settingsPath: string;
  before: unknown;
  after: StatusLine;
  backup: string | null;
  at: string;
}

const recordPath = (home: string) => join(home, 'statusline-wired.json');

function readRecord(home: string): WiredRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(home), 'utf8')) as WiredRecord;
  } catch {
    return null;
  }
}

/** Equal as JSON, whatever order the keys came back in. */
function same(a: unknown, b: unknown): boolean {
  const canon = (v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
        )
      : Array.isArray(v)
        ? v.map(canon)
        : v;
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

const pasteLine = (statusLine: StatusLine) => `"statusLine": ${JSON.stringify(statusLine)}`;

// --- Status, wire, unwire -----------------------------------------------------------------

export function statusLineStatus(deps: StatusLineDeps): StatusLineStatus {
  const hook = hookWord(deps.home, deps.userHome);
  const base = {
    settingsPath: slashes(deps.settingsPath),
    hook: hook.startsWith("'") ? hook.slice(1, -1) : hook,
    overrides: overrides(deps),
  };
  const read = readSettings(deps.settingsPath);
  if (!read.ok)
    return {
      ...base,
      state: 'refused',
      command: null,
      wraps: null,
      why: `Signal won't edit ${base.settingsPath}: ${read.why}.`,
      paste: pasteLine({ type: 'command', command: wrapped(hook, null) }),
      canUnwire: false,
    };
  const sl = read.settings.statusLine as Partial<StatusLine> | undefined;
  const command = typeof sl?.command === 'string' ? sl.command : null;
  const record = readRecord(deps.home);
  const canUnwire =
    !!record && slashes(record.settingsPath) === base.settingsPath && same(sl, record.after);
  const p = plan(read.settings, hook);
  const common = { ...base, command, canUnwire, why: null, paste: null };
  switch (p.action) {
    case 'wired':
      return { ...common, state: 'wired', wraps: unwrapped(hook, command!) ?? null };
    case 'by-hand':
      return { ...common, state: 'by-hand', wraps: null };
    case 'refuse':
      return {
        ...common,
        state: 'refused',
        wraps: null,
        why: `Signal won't change ${base.settingsPath}: ${p.why}.`,
        paste: pasteLine({ type: 'command', command: wrapped(hook, null) }),
      };
  }
  const noBash = deps.noBash();
  if (noBash) return { ...common, state: 'refused', wraps: null, why: noBash };
  return { ...common, state: 'unwired', wraps: command };
}

export type Outcome =
  { ok: true; result: StatusLineResult } | { ok: false; error: string; status: StatusLineStatus };

/** One click: back up the file, write the hook into `statusLine`, and record what was there. */
export function wire(deps: StatusLineDeps, now: Date = new Date()): Outcome {
  installHook(deps.home, deps.hookSource);
  const before = statusLineStatus(deps);
  if (before.state === 'wired' || before.state === 'by-hand')
    return {
      ok: true,
      result: {
        changed: false,
        said:
          before.state === 'wired'
            ? 'already wired; nothing changed'
            : 'your status line already calls usage-hook.sh; Signal left it alone',
        backup: null,
        status: before,
      },
    };
  if (before.state === 'refused') return { ok: false, error: before.why!, status: before };

  const hook = hookWord(deps.home, deps.userHome);
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const backups = join(deps.home, 'backups');
  let backup = null as string | null;
  const out = rewrite<{ before: unknown; after: StatusLine; wrapped: boolean }>(
    deps.settingsPath,
    ({ settings }) => {
      const p = plan(settings, hook);
      if (p.action !== 'add' && p.action !== 'wrap')
        return { stop: { why: 'the status line changed while Signal looked' } };
      return {
        next: { ...settings, statusLine: p.statusLine },
        done: {
          before: settings.statusLine ?? null,
          after: p.statusLine,
          wrapped: p.action === 'wrap',
        },
      };
    },
    (text) => {
      if (text === null) return;
      mkdirSync(backups, { recursive: true });
      backup = join(backups, `settings-${stamp}.json`);
      writeFileSync(backup, text);
    },
  );
  if ('stop' in out) return { ok: false, error: out.stop.why, status: statusLineStatus(deps) };
  const record: WiredRecord = {
    settingsPath: slashes(deps.settingsPath),
    before: out.before,
    after: out.after,
    backup: backup && slashes(backup),
    at: now.toISOString(),
  };
  writeFileSync(recordPath(deps.home), JSON.stringify(record, null, 2) + '\n');
  return {
    ok: true,
    result: {
      changed: true,
      said: out.wrapped
        ? 'wired: your status line runs through the hook and prints as before'
        : 'wired: the status line calls the hook',
      backup: record.backup,
      status: statusLineStatus(deps),
    },
  };
}

/** Undo: put back only `statusLine`, and only while it's still the one Signal wrote. */
export function unwire(deps: StatusLineDeps): Outcome {
  const record = readRecord(deps.home);
  if (!record || slashes(record.settingsPath) !== slashes(deps.settingsPath))
    return {
      ok: false,
      error: "Signal hasn't wired this status line",
      status: statusLineStatus(deps),
    };
  const out = rewrite(
    deps.settingsPath,
    ({ settings }) => {
      if (!same(settings.statusLine, record.after))
        return {
          stop: {
            why:
              'the status line changed since Signal wired it, so Signal left it' +
              (record.backup ? `; the file as it was is at ${record.backup}` : ''),
          },
        };
      const next = { ...settings };
      if (record.before == null) delete next.statusLine;
      else next.statusLine = record.before;
      return { next, done: {} };
    },
    () => {},
  );
  if ('stop' in out) return { ok: false, error: out.stop.why, status: statusLineStatus(deps) };
  renameSync(recordPath(deps.home), join(deps.home, 'statusline-unwired.json'));
  return {
    ok: true,
    result: {
      changed: true,
      said:
        record.before == null
          ? 'undone: no status line, as before'
          : 'undone: your status line is back as it was',
      backup: null,
      status: statusLineStatus(deps),
    },
  };
}

// --- What overrides it, and what runs it ----------------------------------------------------

/** Settings files that set their own `statusLine`, so the user's (and the hook) doesn't run there. */
function overrides(deps: StatusLineDeps): StatusLineOverride[] {
  const sets = (file: string) => {
    if (!existsSync(file)) return false;
    try {
      return (
        (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)?.statusLine != null
      );
    } catch {
      return false;
    }
  };
  const out: StatusLineOverride[] = [];
  for (const file of deps.managed)
    if (sets(file)) out.push({ where: 'managed settings', file: slashes(file) });
  for (const p of deps.projects())
    for (const name of ['settings.json', 'settings.local.json']) {
      const file = join(p.path, '.claude', name);
      if (resolve(file) !== resolve(deps.settingsPath) && sets(file))
        out.push({ where: p.name, file: slashes(file) });
    }
  return out;
}

/** Where Claude Code looks for managed settings on this platform. */
function managedSettings(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32')
    return [
      'C:\\Program Files\\ClaudeCode\\managed-settings.json',
      'C:\\ProgramData\\ClaudeCode\\managed-settings.json',
    ];
  if (platform === 'darwin')
    return ['/Library/Application Support/ClaudeCode/managed-settings.json'];
  return ['/etc/claude-code/managed-settings.json'];
}

/**
 * On Windows Claude Code runs a status line through Git Bash, found as it finds it:
 * `$CLAUDE_CODE_GIT_BASH_PATH`, then beside `git.exe` on the PATH, then Git's usual folders.
 * Without one it would hand the line to PowerShell, where `bash` may be WSL's or missing.
 */
export function noGitBash(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (platform !== 'win32') return null;
  const candidates: string[] = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean))
    if (exists(join(dir, 'git.exe')))
      candidates.push(join(dir, '..', 'bin', 'bash.exe'), join(dir, '..', '..', 'bin', 'bash.exe'));
  candidates.push(
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  );
  if (candidates.some((c) => exists(c))) return null;
  return (
    "Claude Code runs status lines through Git Bash on Windows, and Signal can't find it here. " +
    'Install Git for Windows (or set CLAUDE_CODE_GIT_BASH_PATH), then wire it.'
  );
}
