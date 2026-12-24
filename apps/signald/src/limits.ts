import { basename } from 'node:path';

/**
 * How long a command may run before signald ends it (#331). Every collector waits for its last
 * read before the next, so one `gh` that never returns (a connection stalled by sleep, a
 * credential prompt) used to stop its source until signald restarted.
 */
export const LIMITS = {
  /** Something that only looks. A slow one is asked again at the next poll. */
  read: 60_000,
  /** Something that changes a repo, GitHub or a session: a fetch, a push, a commit's hooks. */
  change: 10 * 60_000,
  /** Sweep's inventory. The slowest measured took 17 minutes (#304). */
  inventory: 60 * 60_000,
  /** Sweep's executor, which deletes. Cut short, it leaves half a folder and no report. */
  execute: 4 * 60 * 60_000,
};

export interface Limit {
  /** Null: no limit. */
  ms: number | null;
  /**
   * What ends at the limit. `tree`: the command and all it started. `nothing`: signald only
   * stops waiting, for a command that opens a window Chris may be working in.
   */
  ends: 'tree' | 'nothing';
}

/** git subcommands that only read. Any other gets the longer limit, so a new one isn't cut off. */
const GIT_READS = new Set([
  'cat-file',
  'config',
  'diff',
  'for-each-ref',
  'log',
  'ls-remote',
  'ls-tree',
  'rev-list',
  'rev-parse',
  'show',
  'status',
  'symbolic-ref',
  'worktree list',
]);

/** git's own options that take the next argument as their value. */
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** gh subcommands that only read; `gh api` is told by its method. */
const GH_READS = /^(auth status|(issue|pr|repo|run|label) (view|list|diff|checks))$/;

/** The limit for a command whose caller names none. An unknown program gets the read limit. */
export function limitFor(file: string, args: readonly string[]): Limit {
  const ends = 'tree';
  switch (programOf(file)) {
    case 'git': {
      const words = gitWords(args);
      const read = words === '' || GIT_READS.has(words);
      return { ms: read ? LIMITS.read : LIMITS.change, ends };
    }
    case 'gh':
      return { ms: ghReads(args) ? LIMITS.read : LIMITS.change, ends };
    case 'claude':
      return { ms: claudeLimit(args), ends };
    case 'powershell': {
      const script = scriptOf(args) ?? '';
      if (/^inventory\.ps1$/i.test(script)) return { ms: LIMITS.inventory, ends };
      if (/^execute\.ps1$/i.test(script)) return { ms: LIMITS.execute, ends };
      // Any other script file may take minutes; a `-Command` here only looks something up.
      return { ms: script ? LIMITS.change : LIMITS.read, ends };
    }
    // `claude --bg` on another machine, and the claims kit's install.sh.
    case 'ssh':
    case 'bash':
      return { ms: LIMITS.change, ends };
    // A terminal tab and `start`: what they open is Chris's, and may be their child.
    case 'wt':
    case 'cmd':
      return { ms: LIMITS.read, ends: 'nothing' };
    default:
      return { ms: LIMITS.read, ends };
  }
}

/**
 * claude's limit, whatever the binary is called (`SIGNAL_CLAUDE_BIN`). A skill run (`-p`) has
 * none: it takes as long as its work does. A follow-up to a cloud session is `-p` too, but only
 * hands a message over.
 */
export function claudeLimit(args: readonly string[]): number | null {
  if (args[0] === 'agents') return LIMITS.read;
  if (args.includes('-p') && !args.includes('--cloud')) return null;
  return LIMITS.change;
}

/**
 * A command's short name for the screen: `git ls-remote`, `gh api graphql`, `claude agents`.
 * Never its other arguments, which can hold a whole brief.
 */
export function commandName(file: string, args: readonly string[]): string {
  const program = programOf(file);
  if (program === 'git') return `git ${gitWords(args)}`.trim();
  if (program === 'gh') return `gh ${ghWords(args)}`.trim();
  if (program === 'powershell') return scriptOf(args) ?? program;
  if (program === 'claude' && /^(--)?[a-z]+$/.test(args[0] ?? '')) return `claude ${args[0]}`;
  return program;
}

/** `60 s`, `10 min`, `4 h`. */
export function limitText(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms <= 120_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 2 * 60 * 60_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

/** `git` for `C:\Program Files\Git\cmd\git.exe`. */
export function programOf(file: string): string {
  return basename(file.replaceAll('\\', '/'))
    .replace(/\.(exe|cmd|bat|com)$/i, '')
    .toLowerCase();
}

/** The script a `powershell -File <script>` runs, without its folder. */
function scriptOf(args: readonly string[]): string | null {
  const at = args.indexOf('-File');
  const script = at < 0 ? undefined : args[at + 1];
  return script === undefined ? null : basename(script.replaceAll('\\', '/'));
}

/** The subcommand past git's own options: `ls-remote`; `worktree list` for that one alone. */
function gitWords(args: readonly string[]): string {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += GIT_VALUED.has(args[i]!) ? 2 : 1;
  const sub = args[i] ?? '';
  return sub === 'worktree' && args[i + 1] === 'list' ? 'worktree list' : sub;
}

function ghWords(args: readonly string[]): string {
  if (args[0] === 'api') return args[1] === 'graphql' ? 'api graphql' : 'api';
  return args
    .slice(0, 2)
    .filter((a) => !a.startsWith('-'))
    .join(' ');
}

function ghReads(args: readonly string[]): boolean {
  if (args[0] !== 'api') return args[0] === '--version' || GH_READS.test(ghWords(args));
  const at = args.findIndex((a) => a === '-X' || a === '--method');
  return at < 0 || args[at + 1] === 'GET';
}
