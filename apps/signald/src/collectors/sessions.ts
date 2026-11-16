import { existsSync, watch, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execa, type ResultPromise } from 'execa';
import type { Session, SessionStatus, SignalEvent, Snapshot } from '@signal/shared';
import { key } from '../registry/scan.js';
import { run, spawnable } from '../run.js';
import type { Collector } from './collector.js';
import { claudeProblem } from './problems.js';
import type { SourceProblem } from '@signal/shared';

/** One row of `claude agents --json`, as Claude Code 2.1 prints it. */
export interface CliSession {
  /** 0 for a background session whose process hasn't started yet (see `parseAgents`). */
  pid: number;
  cwd: string;
  /** `interactive` or `background`. */
  kind: string;
  sessionId: string;
  name: string;
  /** `busy` or `idle`; absent for a finished background session (only listed with `--all`). */
  status?: string;
  /** Epoch milliseconds. */
  startedAt?: number;
}

/** Resident memory in bytes, by pid. A pid that has gone is simply missing. */
export type MemoryReader = (pids: number[]) => Promise<Map<number, number>>;

export interface SessionsOptions {
  /** How often to ask the CLI, start to start. */
  intervalMs?: number;
  /**
   * The folder whose changes trigger an early poll: Claude Code rewrites `<pid>.json` there when
   * a session's status changes. Only a trigger; what the sessions are always comes from the CLI.
   */
  watchDir?: string;
  /**
   * The CLI's session list, or why it couldn't be read (null when the reason isn't known).
   * Overridden in tests.
   */
  list?: () => Promise<CliSession[] | SourceProblem | null>;
  memory?: MemoryReader;
  log?: (message: string) => void;
}

/**
 * The sessions collector (DESIGN.md §6, #9): which Claude sessions are running, whether each is
 * working or idle, what it holds in RAM, and which project and issue it belongs to. It polls
 * `claude agents --json` every 5 s, and sooner when `~/.claude/sessions` changes. It only reads:
 * it never starts, stops, attaches to or messages a session.
 */
export function sessionsCollector(options: SessionsOptions = {}): Collector {
  const log = options.log ?? ((message) => console.log(`sessions: ${message}`));
  return {
    name: 'sessions',
    async start(ctx) {
      const list = options.list ?? readAgents;
      const intervalMs = options.intervalMs ?? 5_000;
      const health = ctx.health('sessions', intervalMs);
      const processes = options.memory ? undefined : processTable();
      const memory = options.memory ?? processes!.rss;
      let polling: Promise<void> | undefined;
      let again = false;
      let stopped = false;
      let failing = false;

      const poll = async () => {
        if (polling) {
          again = true;
          return polling;
        }
        polling = (async () => {
          do {
            again = false;
            const cli = await list();
            if (stopped) return;
            if (!Array.isArray(cli)) {
              if (!failing) log('`claude agents --json` failed; keeping the last list');
              failing = true;
              health.fail(cli ?? claudeProblem({ stdout: '', stderr: '', exitCode: -1 }));
              continue;
            }
            failing = false;
            health.ok();
            const pids = cli.map((s) => s.pid).filter((pid) => pid > 0);
            const rss = await memory(pids).catch(() => new Map<number, number>());
            if (stopped) return;
            const events = diffSessions(ctx.snapshot(), cli, rss, new Date());
            if (events.length > 0) ctx.publish(...events);
          } while (again && !stopped);
        })().finally(() => (polling = undefined));
        return polling;
      };

      let timer: NodeJS.Timeout | undefined;
      let watcher: FSWatcher | undefined;
      const dir = options.watchDir ?? join(homedir(), '.claude', 'sessions');
      if (existsSync(dir)) {
        try {
          // A status flip writes the file once or twice in quick succession; poll once after it.
          watcher = watch(dir, () => {
            clearTimeout(timer);
            timer = setTimeout(() => void poll(), 100);
          });
          watcher.on('error', () => watcher?.close());
        } catch (err) {
          log(`can't watch ${dir}: ${(err as Error).message}`);
        }
      }

      const first = performance.now();
      await poll();
      const sessions = Object.values(ctx.snapshot().sessions);
      const working = sessions.filter((s) => s.status === 'working').length;
      const total = sessions.reduce((sum, s) => sum + s.rssBytes, 0);
      log(
        `${sessions.length} sessions (${working} working), ${formatBytes(total)}, ` +
          `in ${(performance.now() - first).toFixed(0)} ms`,
      );
      const interval = setInterval(() => void poll(), intervalMs);

      return async () => {
        stopped = true;
        clearInterval(interval);
        clearTimeout(timer);
        watcher?.close();
        await polling;
        processes?.close();
      };
    },
  };
}

/**
 * The events that bring the store in line with the CLI: a `session.status` for each session that
 * is new or changed, and a `session.ended` for each that the CLI no longer lists. Memory alone
 * counts as a change only when it moves by a tenth, so the Stream isn't a heartbeat.
 */
export function diffSessions(
  state: Snapshot,
  cli: CliSession[],
  rss: Map<number, number>,
  now: Date,
): SignalEvent[] {
  const events: SignalEvent[] = [];
  const seen = new Set<string>();
  for (const row of cli) {
    seen.add(row.sessionId);
    const current = state.sessions[row.sessionId];
    const next = toSession(row, state, rss.get(row.pid), current, now);
    if (!current || changed(current, next)) events.push({ kind: 'session.status', session: next });
  }
  for (const id of Object.keys(state.sessions))
    if (!seen.has(id)) events.push({ kind: 'session.ended', sessionId: id });
  return events;
}

export function toSession(
  row: CliSession,
  state: Snapshot,
  rssBytes: number | undefined,
  current: Session | undefined,
  now: Date,
): Session {
  const at = now.toISOString();
  const status = statusOf(row.status);
  return {
    sessionId: row.sessionId,
    pid: row.pid,
    projectId: projectFor(row.cwd, state),
    cwd: row.cwd,
    kind: row.kind,
    name: row.name,
    status,
    issueN: issueIn(row.name),
    // A pid that vanished between the two reads keeps its last known size.
    rssBytes: rssBytes ?? current?.rssBytes ?? 0,
    startedAt: current?.startedAt ?? (row.startedAt ? new Date(row.startedAt).toISOString() : at),
    seenAt: at,
    // A row's `seenAt` moves only when the row changes, so an old row's is the best guess.
    statusSince: current?.status === status ? (current.statusSince ?? current.seenAt) : at,
  };
}

function changed(a: Session, b: Session): boolean {
  const fields = ['pid', 'projectId', 'cwd', 'kind', 'name', 'status', 'issueN'] as const;
  if (fields.some((f) => a[f] !== b[f])) return true;
  return Math.abs(a.rssBytes - b.rssBytes) >= 0.1 * Math.max(a.rssBytes, b.rssBytes, 1);
}

/** The CLI says `busy` or `idle`; Signal's words are `working`, `waiting` and `idle`. */
export function statusOf(status: string | undefined): SessionStatus {
  const s = (status ?? '').toLowerCase();
  if (s === 'busy' || s === 'working' || s === 'running') return 'working';
  if (/wait|permission|input|blocked/.test(s)) return 'waiting';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === '' || s === 'done' || s === 'completed') return 'done';
  return 'idle';
}

/** The first `#N` in a session's name: `#552 Swarm plank bots…`, `M1 #9 · Sessions…`. */
export function issueIn(name: string): number | null {
  const m = /#(\d+)\b/.exec(name);
  return m ? Number(m[1]) : null;
}

/**
 * The project a folder belongs to: the deepest worktree or project path that holds it, so a
 * session in `TheCapitol/.claude/worktrees/x` is the Capitol's, as is one in `TheCapitol/src`.
 */
export function projectFor(cwd: string, state: Snapshot): string | null {
  const at = key(cwd);
  let best: { length: number; projectId: string } | null = null;
  const consider = (path: string, projectId: string) => {
    const p = key(path);
    if ((at === p || at.startsWith(p + '/')) && (!best || p.length > best.length))
      best = { length: p.length, projectId };
  };
  for (const w of Object.values(state.worktrees)) consider(w.path, w.projectId);
  for (const p of Object.values(state.projects)) consider(p.path, p.id);
  return (best as { projectId: string } | null)?.projectId ?? null;
}

export async function listAgents(): Promise<CliSession[] | null> {
  const read = await readAgents();
  return Array.isArray(read) ? read : null;
}

/** `listAgents`, saying why when it can't (#31): claude missing, failing, or unreadable. */
export async function readAgents(): Promise<CliSession[] | SourceProblem> {
  const r = await run('claude', ['agents', '--json']).catch(() => null);
  if (!r || r.exitCode !== 0) return claudeProblem(r);
  return parseAgents(r.stdout) ?? claudeProblem(r);
}

/** The rows of `claude agents --json` that have what Signal needs; null if it isn't a list. */
export function parseAgents(stdout: string): CliSession[] | null {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  return rows
    .filter(
      (r): r is CliSession =>
        typeof r === 'object' &&
        r !== null &&
        (typeof r.pid === 'number' || isStarting(r)) &&
        typeof r.sessionId === 'string' &&
        typeof r.cwd === 'string',
    )
    .map((r) => ({
      ...r,
      pid: r.pid ?? 0,
      kind: r.kind ?? 'interactive',
      name: r.name ?? r.sessionId,
      status: r.status ?? (r as { state?: string }).state,
    }));
}

/**
 * A background session in its first second or so (#22 measured it): listed, `state: working`,
 * but with no process yet, so no pid and no status. It counts, with pid 0 until its process
 * shows up; otherwise a just-launched session would flicker off the Board and back.
 */
function isStarting(r: { kind?: unknown; pid?: unknown; state?: unknown }): boolean {
  return (
    r.kind === 'background' &&
    r.pid === undefined &&
    (r.state === 'working' || r.state === 'blocked')
  );
}

/**
 * Reads RSS for a set of pids. On Windows `wmic` is gone and a fresh PowerShell costs 1–4 s, so
 * one PowerShell stays open and answers `Get-Process` queries over stdin (~0.4 s each). It's
 * started with an argument array and no shell, like everything else (#2); the only text sent to
 * it is a list of integers. Elsewhere, `ps -o rss=` through run().
 */
export function processTable(): { rss: MemoryReader; close: () => void } {
  if (process.platform !== 'win32')
    return {
      rss: async (pids) => {
        const out = new Map<number, number>();
        if (pids.length === 0) return out;
        const r = await run('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')]);
        for (const line of r.stdout.split('\n')) {
          const [pid, kb] = line.trim().split(/\s+/).map(Number);
          if (pid && kb) out.set(pid, kb * 1024);
        }
        return out;
      },
      close: () => {},
    };

  const END = '<<signal:end>>';
  let shell: ResultPromise | undefined;
  let buffered = '';
  let waiting: ((text: string | null) => void) | undefined;
  let queue = Promise.resolve();

  const open = () => {
    const child = execa(
      spawnable('powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', '-'],
      {
        shell: false,
        reject: false,
        buffer: false,
        stdin: 'pipe',
        windowsHide: true,
      },
    );
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      buffered += chunk;
      const end = buffered.indexOf(END);
      if (end >= 0 && waiting) {
        const text = buffered.slice(0, end);
        buffered = buffered.slice(end + END.length);
        waiting(text);
        waiting = undefined;
      }
    });
    void child.finally(() => {
      if (shell === child) shell = undefined;
      waiting?.(null);
      waiting = undefined;
    });
    return child;
  };

  const ask = (pids: number[]) =>
    new Promise<string | null>((resolve) => {
      shell ??= open();
      buffered = '';
      const timeout = setTimeout(() => {
        // A wedged PowerShell is replaced on the next poll.
        shell?.kill();
        shell = undefined;
        resolve(null);
      }, 10_000);
      waiting = (text) => {
        clearTimeout(timeout);
        resolve(text);
      };
      const ids = pids.filter(Number.isInteger).join(',');
      shell.stdin!.write(
        `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | ` +
          `ForEach-Object { "$($_.Id) $($_.WorkingSet64)" }; '${END}'\n`,
      );
    });

  return {
    rss: (pids) => {
      const result = queue.then(async () => {
        const out = new Map<number, number>();
        if (pids.length === 0) return out;
        const text = await ask(pids);
        for (const line of (text ?? '').split('\n')) {
          const [pid, bytes] = line.trim().split(' ').map(Number);
          if (pid && bytes) out.set(pid, bytes);
        }
        return out;
      });
      queue = result.then(() => undefined);
      return result;
    },
    close: () => {
      shell?.stdin?.end();
      shell?.kill();
      shell = undefined;
    },
  };
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;
}
