import type { Database } from 'better-sqlite3';
import type { RequestProposal } from '@signal/shared';
import type { FilingRecord } from './filer.js';

export type RequestStatus = 'filing' | 'filed' | 'failed';

/** One row of `requests` (migration 10): a proposal being filed, or filed, by its hash. */
export interface RequestRow {
  hash: string;
  projectId: string;
  proposal: RequestProposal;
  filed: FilingRecord;
  status: RequestStatus;
  error: string | null;
  runId: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * The request records (#106). Filing's own bookkeeping, like the Vault index's tables: nothing
 * draws it, so it is written here directly rather than through `store.publish`. What the UI
 * sees is the run's result and the issues, which do go through the bus.
 */
export class RequestRecords {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get(hash: string): RequestRow | null {
    const row = this.db.prepare('SELECT * FROM requests WHERE hash = ?').get(hash) as
      Row | undefined;
    return row ? toRow(row) : null;
  }

  /** Rows for the same request (project and text) under another hash that filed something. */
  partlyFiledLike(p: RequestProposal, hash: string): RequestRow[] {
    return (
      this.db
        .prepare('SELECT * FROM requests WHERE project_id = ? AND text = ? AND hash != ?')
        .all(p.request.project, p.request.text, hash) as Row[]
    )
      .map(toRow)
      .filter((r) => r.status !== 'filed' && (r.filed.epic || Object.keys(r.filed.tickets).length));
  }

  /** Starts a row, or picks up the one this hash already has. */
  begin(hash: string, p: RequestProposal, fresh: FilingRecord, runId: string): RequestRow {
    const at = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO requests (hash, project_id, text, images, proposal, filed, status, run_id,
           created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'filing', ?, ?, ?)
         ON CONFLICT (hash) DO UPDATE SET status = 'filing', error = NULL,
           run_id = excluded.run_id, updated_at = excluded.updated_at`,
      )
      .run(
        hash,
        p.request.project,
        p.request.text,
        JSON.stringify(p.request.images),
        JSON.stringify(p),
        JSON.stringify(fresh),
        runId,
        at,
        at,
      );
    return this.get(hash)!;
  }

  save(hash: string, filed: FilingRecord): void {
    this.db
      .prepare('UPDATE requests SET filed = ?, updated_at = ? WHERE hash = ?')
      .run(JSON.stringify(filed), this.now().toISOString(), hash);
  }

  end(hash: string, status: Exclude<RequestStatus, 'filing'>, error: string | null): void {
    this.db
      .prepare('UPDATE requests SET status = ?, error = ?, updated_at = ? WHERE hash = ?')
      .run(status, error, this.now().toISOString(), hash);
  }
}

type Row = Record<string, unknown>;

const toRow = (r: Row): RequestRow => ({
  hash: r.hash as string,
  projectId: r.project_id as string,
  proposal: JSON.parse(r.proposal as string) as RequestProposal,
  filed: JSON.parse(r.filed as string) as FilingRecord,
  status: r.status as RequestStatus,
  error: (r.error ?? null) as string | null,
  runId: (r.run_id ?? null) as string | null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});
