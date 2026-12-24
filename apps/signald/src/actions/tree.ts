import { run } from '../run.js';

/**
 * Process trees (#305). A skill run is `claude -p`, and what it starts through its Bash tool
 * (`bash` → `powershell -File inventory.ps1`) is its own process, which outlives claude: kill
 * claude alone, as execa does when signald exits, and the inventory runs on for twenty minutes
 * beside the retry. So a run that ends takes its whole tree with it.
 *
 * Windows keeps no tree, only each process's parent pid, which goes on naming a parent after it
 * has died, and which a new process can be given again. So a tree here is worked out from the
 * process table: from the root's pid and the time it started, each process whose parent is in
 * the tree and that started after that parent did. A pid that was reused is told by its start
 * time, so nobody else's process is touched.
 *
 * Unix is different in one way that matters: a process whose parent dies is handed to init, and
 * nothing says whose it was. So there a tree is found whole only while its root still runs, and
 * what claude left behind when it exited or was killed stays running.
 */

/** One row of the process table. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  /** When it started, in ms since the epoch. */
  createdMs: number;
  /** Its command line, '' when it can't be read. */
  command: string;
}

/** The process a run started: its pid and when it started (signald's clock, at the spawn). */
export interface ProcessRoot {
  pid: number;
  createdMs: number;
}

/**
 * How far two clocks may disagree about one start: signald stamps a spawn just after it, and
 * `ps` counts elapsed time in whole seconds.
 */
export const SLACK_MS = 3000;

/**
 * Claude's own background service and the sessions it hosts (#21): every `--bg` session lives
 * under it, so it is never part of a skill run's tree, even when a run's claude happened to be
 * the one that started it.
 */
const SHARED = /\bdaemon\s+run\b|--bg-pty-host\b/;

/**
 * The pids of `root`'s tree as `table` shows it: the root itself when it is still running (and
 * is still the process that was started, not a later one given its pid), and every live process
 * descended from it. Never this process, and never claude's background service or anything
 * under it. Parents come before their children.
 */
export function descendants(
  table: readonly ProcessRow[],
  root: ProcessRoot,
  self: number = process.pid,
): number[] {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const byParent = new Map<number, ProcessRow[]>();
  for (const p of table) {
    if (p.pid === p.ppid) continue;
    const list = byParent.get(p.ppid);
    if (list) list.push(p);
    else byParent.set(p.ppid, [p]);
  }
  const found: number[] = [];
  const seen = new Set<number>();
  const visit = (pid: number, since: number) => {
    // A live process holding this pid that isn't this node is a later one given it: only what
    // started before it can be this node's child.
    const holder = byPid.get(pid);
    const until = holder && !seen.has(pid) ? holder.createdMs : Infinity;
    for (const child of byParent.get(pid) ?? []) {
      if (seen.has(child.pid) || child.pid === self) continue;
      if (child.createdMs < since - SLACK_MS || child.createdMs >= until) continue;
      if (SHARED.test(child.command)) continue;
      seen.add(child.pid);
      found.push(child.pid);
      visit(child.pid, child.createdMs);
    }
  };
  const live = byPid.get(root.pid);
  if (live && Math.abs(live.createdMs - root.createdMs) <= SLACK_MS && live.pid !== self) {
    seen.add(live.pid);
    found.push(live.pid);
    visit(live.pid, live.createdMs);
  } else {
    // Gone (or its pid given to someone else): its children may still be running.
    visit(root.pid, root.createdMs);
  }
  return found;
}

/** #331: run() reads this table to end what ran too long, so this read ends by itself, sooner. */
const TABLE_READ = { timeoutMs: 30_000, alone: true };

/**
 * Every process now running. On Windows one PowerShell asks CIM (~0.3 s once started, measured
 * 2026-11-20); elsewhere `ps`. Throws when the table can't be read: a kill that can't see the
 * tree mustn't pretend it ended it.
 */
export async function processTable(): Promise<ProcessRow[]> {
  if (process.platform === 'win32') {
    const script =
      'Get-CimInstance Win32_Process | Where-Object { $_.CreationDate } | ForEach-Object { ' +
      '"{0}`t{1}`t{2}`t{3}" -f $_.ProcessId, $_.ParentProcessId, ' +
      '([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), ' +
      "(\"$($_.CommandLine)\" -replace '[\\r\\n\\t]', ' ') }";
    const r = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { input: '', ...TABLE_READ },
    );
    if (r.exitCode !== 0) throw new Error(`can't read the process table: ${r.stderr.trim()}`);
    return parseRows(r.stdout);
  }
  const now = Date.now();
  const r = await run('ps', ['-A', '-o', 'pid=,ppid=,etime=,args='], TABLE_READ);
  if (r.exitCode !== 0) throw new Error(`can't read the process table: ${r.stderr.trim()}`);
  return r.stdout
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      createdMs: now - elapsedMs(m[3]!),
      command: m[4] ?? '',
    }));
}

function parseRows(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [pid, ppid, created, ...rest] = line.split('\t');
    const row = {
      pid: Number(pid),
      ppid: Number(ppid),
      createdMs: Number(created),
      command: rest.join('\t').trim(),
    };
    if (Number.isInteger(row.pid) && row.pid > 0 && Number.isFinite(row.createdMs)) rows.push(row);
  }
  return rows;
}

/** `ps`'s `etime`, `[[dd-]hh:]mm:ss`, in ms. */
export function elapsedMs(etime: string): number {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime];
  const parts = (clock ?? '').split(':').map(Number).reverse();
  const [s = 0, m = 0, h = 0] = parts;
  return (((Number(days) * 24 + h) * 60 + m) * 60 + s) * 1000;
}

export interface TreeDeps {
  table?: () => Promise<ProcessRow[]>;
  kill?: (pid: number) => void;
}

/**
 * Ends `root`'s tree: kills every process in it, then looks again, since a parent can start a
 * child between the look and the kill, until a look finds nothing (three rounds at most).
 * Returns the pids it killed. Throws only when the process table can't be read.
 */
export async function endTree(root: ProcessRoot, deps: TreeDeps = {}): Promise<number[]> {
  const table = deps.table ?? processTable;
  const kill = deps.kill ?? defaultKill;
  const killed: number[] = [];
  for (let round = 0; round < 3; round++) {
    const pids = descendants(await table(), root).filter((p) => !killed.includes(p));
    if (pids.length === 0) break;
    for (const pid of pids) kill(pid);
    killed.push(...pids);
  }
  return killed;
}

/** `TerminateProcess` on Windows, SIGKILL elsewhere; one already gone is fine. */
function defaultKill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // It ended on its own between the look and the kill.
  }
}
