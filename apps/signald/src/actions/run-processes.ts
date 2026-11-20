import type { Database } from 'better-sqlite3';
import { endTree, type ProcessRoot, type TreeDeps } from './tree.js';

/**
 * The process each live skill run started (#305), kept in the store's `run_process` table so
 * it survives the signald that wrote it, a crash as much as a clean stop. Recorded when claude
 * starts; ended (its whole tree killed) and forgotten when the run ends, when signald stops,
 * and on the next start for whatever a crash left.
 */
export interface RunProcesses {
  /** The process `runId` started, `createdMs` defaulting to now. */
  record(runId: string, pid: number, createdMs?: number): void;
  get(runId: string): ProcessRoot | null;
  /** Every run with a process on record. */
  runIds(): string[];
  /**
   * Kills what's left of `runId`'s tree and forgets it. Returns the pids it killed; none when
   * nothing is on record. A table that can't be read is logged and the record kept, for the
   * next try.
   */
  end(runId: string): Promise<number[]>;
  /** `end` for every run on record. */
  endAll(): Promise<number[]>;
}

export function runProcesses(
  db: Database,
  options: TreeDeps & { now?: () => number; log?: (line: string) => void } = {},
): RunProcesses {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.log(line));
  const get = (runId: string): ProcessRoot | null => {
    const row = db
      .prepare('SELECT pid, created_ms FROM run_process WHERE run_id = ?')
      .get(runId) as { pid: number; created_ms: number } | undefined;
    return row ? { pid: row.pid, createdMs: row.created_ms } : null;
  };
  const runIds = () =>
    (db.prepare('SELECT run_id FROM run_process').all() as { run_id: string }[]).map(
      (r) => r.run_id,
    );
  const end = async (runId: string): Promise<number[]> => {
    const root = get(runId);
    if (!root) return [];
    let killed: number[];
    try {
      killed = await endTree(root, options);
    } catch (e) {
      log(`runs: couldn't end run ${runId.slice(0, 8)}'s processes: ${(e as Error).message}`);
      return [];
    }
    // The store may have closed while we looked (a stop): the next start tries again.
    if (db.open) db.prepare('DELETE FROM run_process WHERE run_id = ?').run(runId);
    return killed;
  };
  return {
    record: (runId, pid, createdMs = now()) => {
      db.prepare(
        'INSERT OR REPLACE INTO run_process (run_id, pid, created_ms) VALUES (?, ?, ?)',
      ).run(runId, pid, createdMs);
    },
    get,
    runIds,
    end,
    // One at a time: each reads the process table, and a stop rarely has more than one or two.
    endAll: async () => {
      const killed: number[] = [];
      for (const id of runIds()) killed.push(...(await end(id)));
      return killed;
    },
  };
}
