import { mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import {
  LIVE_RUN_STATUSES,
  RUN_WINDOW,
  STREAM_WINDOW,
  issueKey,
  pullKey,
  quotaMoved,
  type GitState,
  type GithubLag,
  type GithubQuota,
  type CiRun,
  type DiskState,
  type Issue,
  type SubIssueLink,
  type Note,
  type Patch,
  type Project,
  type PullRequest,
  type PullReview,
  type Run,
  type ServedBuild,
  type Session,
  type Skill,
  type SignalEvent,
  type Snapshot,
  type SourceHealth,
  type SourceName,
  type SourceProblem,
  type Sources,
  type StreamEntry,
  type SweepProgress,
  type ProgressPatch,
  type UsageReading,
  type Worktree,
  sameHealth,
  usageFloor,
  usageHour,
} from '@signal/shared';
import { EventBus } from './bus.js';
import { describe } from './describe.js';
import { LagMeter, type LagBefore } from './lag.js';
import { migrate } from './migrations.js';

export interface StoreOptions {
  /** A file path, or ':memory:' for tests. */
  path: string;
  /** How many events the log keeps for Last-Event-ID resumes. */
  retain?: number;
  now?: () => Date;
  /**
   * The lag meter's view of this machine (#275): its name as claims carry it, and when it
   * started. `startedAt: null` replays a log, whose own quota readings mark its starts.
   */
  lag?: { host?: string; startedAt?: number | null };
}

/**
 * The daemon's state, in SQLite (DESIGN.md §5, §7). Collectors call `publish()`; it writes the
 * change and its Stream row in one transaction, then hands the resulting patch to every
 * subscriber. `snapshot()` reads the whole picture back, which is what a cold start paints.
 */
export class Store {
  private readonly bus = new EventBus<Patch>();
  private readonly retain: number;
  private readonly now: () => Date;
  private sincePrune = 0;
  /** The commit this signald runs (#126). Held in memory: it's this process's, not history. */
  private build: ServedBuild | null = null;
  /** Each collector's health (#31). Also in memory: a restart starts every source afresh. */
  private sources: Sources = {};
  /** GitHub's hourly budget (#181). In memory too: it's an hour's reading, not history. */
  private quota: GithubQuota | null = null;
  /** The worktrees' drive (#277). In memory: the next read is a minute away. */
  private disk: DiskState | null = null;
  /** How far Signal trails GitHub (#275): an hour and a day of samples, in memory. */
  private readonly lag: LagMeter;
  /** The snapshot's tables at the cursor they were read at (#307). */
  private held: Tables | null = null;
  /**
   * Each executing sweep's progress (#303). In memory and off the event log: it moves every
   * second or two, and a hundred-item sweep logged as `run.updated` rows would push everything
   * else out of the Stream's window. Replaced whole on each change, as snapshots share it.
   */
  private progress: Record<string, SweepProgress> = {};
  private readonly progressBus = new EventBus<ProgressPatch>();

  static open(options: StoreOptions): Store {
    if (options.path !== ':memory:') mkdirSync(dirname(options.path), { recursive: true });
    const db = new Database(options.path);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    migrate(db);
    return new Store(db, options);
  }

  private constructor(
    readonly db: Database.Database,
    options: StoreOptions,
  ) {
    this.retain = options.retain ?? 10_000;
    this.now = options.now ?? (() => new Date());
    this.lag = new LagMeter({
      host: options.lag?.host ?? hostname(),
      startedAt:
        options.lag?.startedAt === undefined ? this.now().getTime() : options.lag.startedAt,
      claimedBy: (projectId, n) =>
        strOrNull(
          (
            this.stmt('SELECT claimed_by FROM issue WHERE project_id = ? AND n = ?').get(
              projectId,
              n,
            ) as Row | undefined
          )?.claimed_by,
        ),
    });
  }

  /** Applies one event. Returns the patch that subscribers received. */
  publish(event: SignalEvent): Patch {
    return this.publishAll([event])[0]!;
  }

  /** Applies several events in one transaction, so a collector's batch lands all at once. */
  publishAll(events: readonly SignalEvent[]): Patch[] {
    const patches = this.db.transaction(() => events.map((e) => this.write(e)))();
    this.sincePrune += patches.length;
    if (this.sincePrune >= 256) this.prune();
    for (const patch of patches) this.bus.emit(patch);
    return patches;
  }

  subscribe(listener: (patch: Patch) => void): () => void {
    return this.bus.subscribe(listener);
  }

  /**
   * A running sweep's latest progress (#303), or null once it has none. Kept in memory and
   * handed to `subscribeProgress` listeners, never logged: it has no event id.
   */
  reportProgress(runId: string, progress: SweepProgress | null): void {
    if (!progress && !(runId in this.progress)) return;
    const next = { ...this.progress };
    if (progress) next[runId] = progress;
    else delete next[runId];
    this.progress = next;
    this.progressBus.emit({ runId, progress });
  }

  /** Every running sweep's progress (#303), for the heartbeat. */
  runProgress(): Record<string, SweepProgress> {
    return this.progress;
  }

  subscribeProgress(listener: (patch: ProgressPatch) => void): () => void {
    return this.progressBus.subscribe(listener);
  }

  /** The commit this signald runs (#126), without reading the whole snapshot. */
  servedBuild(): ServedBuild | null {
    return this.build;
  }

  /** Each source's health (#31), for the heartbeat. */
  sourceHealth(): Sources {
    return this.sources;
  }

  /**
   * A collector says how its last read went (#31): `problem` null for a good read. A change of
   * state or problem is published as `source.health`, so it reaches the Stream; a read that
   * only moves the clock is kept here and goes out with the next snapshot or heartbeat. The
   * first good read is quiet too: a restart shouldn't fill the Stream with "reading again".
   */
  reportSource(source: SourceName, everyMs: number, problem: SourceProblem | null): void {
    const held = this.sources[source];
    const at = this.now().toISOString();
    const next: SourceHealth = {
      source,
      state: problem ? 'error' : 'ok',
      okAt: problem ? (held?.okAt ?? null) : at,
      checkedAt: at,
      everyMs,
      problem,
    };
    if (sameHealth(held, next) || (!held && !problem)) {
      this.sources = { ...this.sources, [source]: next };
      return;
    }
    this.publish({ kind: 'source.health', health: next });
  }

  /** The latest GitHub quota reading (#181), for the heartbeat. */
  githubQuota(): GithubQuota | null {
    return this.quota;
  }

  /**
   * A new reading of GitHub's budget (#181). A new window, a pause or a change of tone is
   * published as `github.quota`; a reading that only moves the numbers is kept here and goes
   * out with the next snapshot or heartbeat, so a minute's polling doesn't crowd the Stream's
   * window the way #31's clock-only reads would.
   */
  reportQuota(next: GithubQuota): void {
    if (!quotaMoved(this.quota, next)) {
      this.lag.quota(next, this.now().getTime());
      this.quota = next;
      return;
    }
    this.publish({ kind: 'github.quota', quota: next });
  }

  /** How far Signal trails GitHub over the last hour and day, per source (#275). */
  githubLag(): GithubLag {
    return this.lag.report(this.now().getTime());
  }

  /** The id of the last logged event, 0 if there are none. */
  cursor(): number {
    return (this.stmt('SELECT coalesce(max(id), 0) AS id FROM event').get() as { id: number }).id;
  }

  /**
   * The whole picture. The tables' part is read once per cursor and shared until the next
   * publish (#307): every table write goes through `write()`, which logs an event and so moves
   * the cursor, and a full read was ~100 ms that collectors asked for many times a minute.
   * What's held in memory is added fresh on each call, as it changes without a publish.
   *
   * Callers share the tables' part, so they must not change it. Under tests it's frozen, so
   * a caller that tries fails there instead of corrupting every later read.
   */
  snapshot(): Snapshot {
    if (this.held?.cursor !== this.cursor()) this.held = frozenInTests(this.readTables());
    return {
      ...this.held,
      build: this.build,
      github: this.quota,
      disk: this.disk,
      sources: this.sources,
      progress: this.progress,
    };
  }

  /** The snapshot's tables as they stand now, without the parts held in memory. */
  private readTables(): Tables {
    // One read transaction, so the cursor matches the rows.
    return this.db.transaction(() => ({
      cursor: this.cursor(),
      projects: keyBy(this.all('SELECT * FROM project').map(toProject), (p) => p.id),
      worktrees: keyBy(this.all('SELECT * FROM worktree').map(toWorktree), (w) => w.path),
      issues: keyBy(this.all('SELECT * FROM issue').map(toIssue), (i) =>
        issueKey(i.projectId, i.n),
      ),
      sessions: keyBy(this.all('SELECT * FROM session').map(toSession), (s) => s.sessionId),
      notes: keyBy(this.all('SELECT * FROM note').map(toNote), (n) => n.path),
      git: keyBy(this.all('SELECT * FROM git_state').map(toGitState), (g) => g.projectId),
      ci: groupBy(
        this.all('SELECT * FROM ci_run ORDER BY created_at DESC, id DESC').map(toCiRun),
        (r) => r.projectId,
      ),
      pulls: keyBy(this.all('SELECT * FROM pull_request').map(toPullRequest), (p) =>
        pullKey(p.projectId, p.n),
      ),
      skills: keyBy(this.all('SELECT * FROM skill').map(toSkill), (s) => s.id),
      // Every live run, however old, and the newest RUN_WINDOW that have ended (#290).
      runs: keyBy(
        [
          ...this.liveRuns(),
          ...this.stmt(
            `SELECT * FROM run WHERE status NOT IN ${LIVE_IN} ORDER BY started_at DESC, id DESC LIMIT ?`,
          )
            .all(RUN_WINDOW)
            .map((row) => toRun(row as Row)),
        ],
        (r) => r.id,
      ),
      usage: {
        latest: this.usageLatest(),
        hours: Object.fromEntries(
          this.all('SELECT hour, session_pct FROM usage_hour').map((r) => [
            str(r.hour),
            r.session_pct as number,
          ]),
        ),
      },
      stream: this.stmt(
        'SELECT id, at, kind, project_id, ref, summary FROM event ORDER BY id DESC LIMIT ?',
      )
        .all(STREAM_WINDOW)
        .map((row) => toStreamEntry(row as Row)),
    }))();
  }

  /**
   * The patches after `cursor`, oldest first, or null when the log can't bridge the gap
   * (it was pruned past that point, or the cursor is from another database). Null means
   * "send a snapshot instead".
   */
  since(cursor: number): Patch[] | null {
    const { lo, hi } = this.stmt('SELECT min(id) AS lo, max(id) AS hi FROM event').get() as {
      lo: number | null;
      hi: number | null;
    };
    if (cursor < 0 || cursor > (hi ?? 0)) return null;
    if (lo !== null && cursor < lo - 1) return null;
    return this.stmt('SELECT * FROM event WHERE id > ? ORDER BY id')
      .all(cursor)
      .map((row) => ({
        entry: toStreamEntry(row as Row),
        event: JSON.parse((row as Row).payload as string) as SignalEvent,
      }));
  }

  /** One run row, for `actions/runs.ts` to update; null when there's no such run. */
  run(id: string): Run | null {
    const row = this.stmt('SELECT * FROM run WHERE id = ?').get(id) as Row | undefined;
    return row ? toRun(row) : null;
  }

  /**
   * One run's result as it's stored, JSON text, for `GET /api/runs/:id/result` (#308) to send
   * without parsing it: null when it has none, undefined when there's no such run.
   */
  runResultJson(id: string): string | null | undefined {
    const row = this.stmt('SELECT result_json FROM run WHERE id = ?').get(id) as Row | undefined;
    return row ? strOrNull(row.result_json) : undefined;
  }

  /**
   * Every run still `blocked`, `queued`, `running` or `paused`, however old (#132, #165, #153):
   * a launch queue, an epic waiting on a merge or a paused session must never lose its oldest
   * entry to RUN_WINDOW. `snapshot()` carries these too, beside the newest ended runs (#290).
   */
  liveRuns(): Run[] {
    return this.all(`SELECT * FROM run WHERE status IN ${LIVE_IN}`).map(toRun);
  }

  /** The sessions as the sessions collector last listed them, without the rest of the picture. */
  sessions(): Session[] {
    return this.all('SELECT * FROM session').map(toSession);
  }

  private usageLatest(): UsageReading | null {
    const row = this.stmt('SELECT reading FROM usage_latest WHERE id = 1').get() as Row | undefined;
    return row ? (JSON.parse(str(row.reading)) as UsageReading) : null;
  }

  close(): void {
    this.db.close();
  }

  private write(event: SignalEvent): Patch {
    const before = this.lagBefore(event);
    this.applyToTables(event);
    const at = this.now().toISOString();
    if (event.kind === 'github.quota') this.lag.quota(event.quota, Date.parse(at));
    else this.lag.observe(event, Date.parse(at), before);
    const d = describe(event);
    const id = Number(
      this.stmt(
        'INSERT INTO event (at, kind, project_id, ref, summary, payload) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(at, event.kind, d.projectId, d.ref, d.summary, JSON.stringify(event)).lastInsertRowid,
    );
    return { entry: { id, at, kind: event.kind, ...d }, event };
  }

  /** The rows an event is about to replace, for the lag meter to tell what GitHub changed. */
  private lagBefore(e: SignalEvent): LagBefore {
    if (e.kind === 'issue.updated') {
      const row = this.stmt(
        'SELECT updated_at, state, labels FROM issue WHERE project_id = ? AND n = ?',
      ).get(e.issue.projectId, e.issue.n) as Row | undefined;
      return {
        issue: row
          ? {
              updatedAt: str(row.updated_at),
              state: str(row.state),
              labels: JSON.parse(str(row.labels)) as string[],
            }
          : null,
      };
    }
    if (e.kind === 'ci.runs') {
      const rows = this.stmt('SELECT id, status, conclusion FROM ci_run WHERE project_id = ?').all(
        e.projectId,
      ) as Row[];
      return {
        runs: rows.length
          ? new Map(
              rows.map((r) => [
                r.id as number,
                { status: str(r.status), conclusion: strOrNull(r.conclusion) },
              ]),
            )
          : null,
      };
    }
    return {};
  }

  private applyToTables(e: SignalEvent): void {
    switch (e.kind) {
      case 'project.upserted': {
        const p = e.project;
        this.stmt(
          `INSERT OR REPLACE INTO project (id, name, path, remote, aliases, hidden, links,
             default_branch, claim_style)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          p.id,
          p.name,
          p.path,
          p.remote,
          json(p.aliases),
          +p.hidden,
          json(p.links),
          p.defaultBranch ?? null,
          p.claimStyle ?? null,
        );
        return;
      }
      case 'project.removed':
        this.stmt('DELETE FROM project WHERE id = ?').run(e.id);
        return;
      case 'worktree.upserted': {
        const w = e.worktree;
        this.stmt(
          `INSERT OR REPLACE INTO worktree (path, project_id, branch, issue_n, dirty_count,
             unmerged_count, on_default, size_bytes, mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          w.path,
          w.projectId,
          w.branch,
          w.issueN,
          w.dirtyCount,
          w.unmergedCount,
          +w.onDefault,
          w.sizeBytes,
          w.mtime,
        );
        return;
      }
      case 'worktree.removed':
        this.stmt('DELETE FROM worktree WHERE path = ?').run(e.path);
        return;
      case 'issue.updated': {
        const i = e.issue;
        this.stmt(
          `INSERT OR REPLACE INTO issue (project_id, n, title, state, labels, updated_at,
             claimed_by, claimed_at, closed_at, created_at, sub_issues_total, sub_issues_completed,
             sub_issue_links, sub_issues_unread)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          i.projectId,
          i.n,
          i.title,
          i.state,
          json(i.labels),
          i.updatedAt,
          i.claimedBy,
          i.claimedAt,
          i.closedAt ?? null,
          i.createdAt ?? null,
          i.subIssues?.total ?? null,
          i.subIssues?.completed ?? null,
          i.subIssueLinks ? json(i.subIssueLinks) : null,
          i.subIssuesUnread || null,
        );
        return;
      }
      case 'claim.taken':
        this.stmt(
          'UPDATE issue SET claimed_by = ?, claimed_at = ? WHERE project_id = ? AND n = ?',
        ).run(e.by, e.at, e.projectId, e.n);
        return;
      case 'claim.released':
        this.stmt(
          'UPDATE issue SET claimed_by = NULL, claimed_at = NULL WHERE project_id = ? AND n = ?',
        ).run(e.projectId, e.n);
        return;
      case 'session.status': {
        const s = e.session;
        this.stmt(
          `INSERT OR REPLACE INTO session (session_id, pid, project_id, cwd, kind, name, status,
             issue_n, rss_bytes, started_at, seen_at, status_since)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          s.sessionId,
          s.pid,
          s.projectId,
          s.cwd,
          s.kind,
          s.name,
          s.status,
          s.issueN,
          s.rssBytes,
          s.startedAt,
          s.seenAt,
          s.statusSince ?? null,
        );
        return;
      }
      case 'session.ended':
        this.stmt('DELETE FROM session WHERE session_id = ?').run(e.sessionId);
        return;
      case 'note.added': {
        const n = e.note;
        this.stmt(
          `INSERT OR REPLACE INTO note (path, title, date, project_id, cloud_only, mtime)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(n.path, n.title, n.date, n.projectId, +n.cloudOnly, n.mtime);
        return;
      }
      // Git (#6)
      case 'git.updated': {
        const g = e.git;
        this.stmt(
          `INSERT OR REPLACE INTO git_state (project_id, branch, last_commit_at,
             last_commit_subject, dirty_count, weekly, weeks_from) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          g.projectId,
          g.branch,
          g.lastCommitAt,
          g.lastCommitSubject,
          g.dirtyCount,
          json(g.weekly),
          g.weeksFrom,
        );
        return;
      }
      case 'git.removed':
        this.stmt('DELETE FROM git_state WHERE project_id = ?').run(e.projectId);
        return;
      // Vault (#18). note_fts, note_link and the rest belong to the Vault index (vault/index.ts).
      case 'notes.synced': {
        const remove = this.stmt('DELETE FROM note WHERE path = ?');
        for (const path of e.removed) remove.run(path);
        const upsert = this.stmt(
          `INSERT OR REPLACE INTO note (path, title, date, project_id, cloud_only, mtime)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const n of e.upserted)
          upsert.run(n.path, n.title, n.date, n.projectId, +n.cloudOnly, n.mtime);
        return;
      }
      // Skills and runs (#24)
      case 'skills.synced': {
        const remove = this.stmt('DELETE FROM skill WHERE id = ?');
        for (const id of e.removed) remove.run(id);
        const upsert = this.stmt(
          `INSERT OR REPLACE INTO skill (id, name, scope, project_id, path, description,
             dashboard_json, problem) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const k of e.upserted)
          upsert.run(
            k.id,
            k.name,
            k.source,
            k.projectId,
            k.path,
            k.description,
            k.dashboard ? json(k.dashboard) : null,
            k.problem ?? null,
          );
        return;
      }
      case 'run.updated': {
        const r = e.run;
        this.stmt(
          `INSERT OR REPLACE INTO run (id, kind, args_json, status, started_at, ended_at,
             session_id, result_json, target, url, project_id, issue_n, skill_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          r.id,
          r.kind,
          json(r.args),
          r.status,
          r.startedAt,
          r.endedAt,
          r.sessionId,
          r.result === null || r.result === undefined ? null : json(r.result),
          r.target,
          r.url,
          r.projectId,
          r.issueN,
          r.skillId,
        );
        return;
      }
      // GitHub (#7)
      case 'ci.runs': {
        this.stmt('DELETE FROM ci_run WHERE project_id = ?').run(e.projectId);
        const insert = this.stmt(
          `INSERT OR REPLACE INTO ci_run (project_id, id, workflow, run_number, status, conclusion,
             sha, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const r of e.runs)
          insert.run(
            e.projectId,
            r.id,
            r.workflow,
            r.runNumber,
            r.status,
            r.conclusion,
            r.sha,
            r.url,
            r.createdAt,
            r.updatedAt,
          );
        return;
      }
      // Pull requests (#77)
      case 'pr.opened':
      case 'pr.checks':
      case 'pr.merged':
      case 'pr.updated': {
        const p = e.pr;
        this.stmt(
          `INSERT OR REPLACE INTO pull_request (project_id, n, title, url, state, is_draft,
             head_ref, head_sha, base_ref, mergeable, merge_state, checks, additions, deletions,
             changed_files, comments, closes, issue_n, presentation, created_at, updated_at,
             merged_at, review, default_ref)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          p.projectId,
          p.n,
          p.title,
          p.url,
          p.state,
          +p.isDraft,
          p.headRef,
          p.headSha,
          p.baseRef,
          p.mergeable,
          p.mergeState,
          p.checks,
          p.additions,
          p.deletions,
          p.changedFiles,
          p.comments,
          json(p.closes),
          p.issueN,
          p.presentation,
          p.createdAt,
          p.updatedAt,
          p.mergedAt,
          p.review ? json(p.review) : null,
          p.defaultRef ?? null,
        );
        return;
      }
      case 'pr.removed':
        this.stmt('DELETE FROM pull_request WHERE project_id = ? AND n = ?').run(e.projectId, e.n);
        return;
      // Claude usage (#88): as `withReading` does it in the UI.
      case 'usage.reading': {
        const r = e.reading;
        const held = this.usageLatest();
        const latest = held && held.observedAt > r.observedAt ? held : r;
        if (latest === r)
          this.stmt('INSERT OR REPLACE INTO usage_latest (id, reading) VALUES (1, ?)').run(json(r));
        if (r.session)
          this.stmt(
            `INSERT INTO usage_hour (hour, session_pct) VALUES (?, ?)
             ON CONFLICT (hour) DO UPDATE SET session_pct = max(session_pct, excluded.session_pct)`,
          ).run(usageHour(r.observedAt), r.session.usedPct);
        this.stmt('DELETE FROM usage_hour WHERE hour < ?').run(usageFloor(latest.observedAt));
        return;
      }
      // A stale installed skill (#316): logged for the Stream, kept nowhere.
      case 'skill.behind':
        return;
      // The served build (#126): logged for the Stream, kept only in memory.
      case 'build.checked':
        this.build = e.build;
        return;
      // GitHub quota (#181): logged for the Stream, kept only in memory.
      case 'github.quota':
        this.quota = e.quota;
        return;
      // The worktrees' drive (#277): logged for the Stream, kept only in memory.
      case 'disk.checked':
        this.disk = e.disk;
        return;
      // Source health (#31): logged for the Stream, kept only in memory.
      case 'source.health':
        this.sources = { ...this.sources, [e.health.source]: e.health };
        return;
    }
  }

  private prune(): void {
    this.sincePrune = 0;
    this.stmt('DELETE FROM event WHERE id <= (SELECT max(id) FROM event) - ?').run(this.retain);
  }

  private readonly statements = new Map<string, Database.Statement>();
  private stmt(sql: string): Database.Statement {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  private all(sql: string): Row[] {
    return this.stmt(sql).all() as Row[];
  }
}

type Row = Record<string, unknown>;

/** What `snapshot()` reads from the tables; the rest it holds in memory. */
type Tables = Omit<Snapshot, 'build' | 'github' | 'disk' | 'sources'>;

/** Freezes `value` all the way down when running under vitest; returns it as is otherwise. */
function frozenInTests<T>(value: T): T {
  if (!process.env.VITEST) return value;
  const freeze = (v: unknown) => {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
    Object.freeze(v);
    for (const child of Object.values(v)) freeze(child);
  };
  freeze(value);
  return value;
}

const json = (value: unknown) => JSON.stringify(value);
const str = (v: unknown) => v as string;
const strOrNull = (v: unknown) => (v ?? null) as string | null;
const numOrNull = (v: unknown) => (v ?? null) as number | null;

/** `('blocked', 'queued', 'running', 'paused')`, for SQL: constants, never input. */
const LIVE_IN = `(${LIVE_RUN_STATUSES.map((s) => `'${s}'`).join(', ')})`;

function groupBy<T>(items: T[], key: (item: T) => string): Record<string, T[]> {
  const groups: Record<string, T[]> = {};
  for (const item of items) (groups[key(item)] ??= []).push(item);
  return groups;
}

function keyBy<T>(items: T[], key: (item: T) => string): Record<string, T> {
  return Object.fromEntries(items.map((item) => [key(item), item]));
}

const toProject = (r: Row): Project => ({
  id: str(r.id),
  name: str(r.name),
  path: str(r.path),
  remote: strOrNull(r.remote),
  aliases: JSON.parse(str(r.aliases)) as string[],
  hidden: r.hidden === 1,
  links: JSON.parse(str(r.links)) as string[],
  // Only when it's known, so a project read before #200 compares equal to a fresh scan's.
  ...(r.default_branch != null ? { defaultBranch: str(r.default_branch) } : {}),
  // #209: only Soba's style is stored; absent is claim-branch, so older rows read as before.
  ...(r.claim_style === 'issue-branch' ? { claimStyle: 'issue-branch' as const } : {}),
});

const toWorktree = (r: Row): Worktree => ({
  path: str(r.path),
  projectId: str(r.project_id),
  branch: strOrNull(r.branch),
  issueN: numOrNull(r.issue_n),
  dirtyCount: r.dirty_count as number,
  unmergedCount: r.unmerged_count as number,
  onDefault: r.on_default === 1,
  sizeBytes: numOrNull(r.size_bytes),
  mtime: strOrNull(r.mtime),
});

const toIssue = (r: Row): Issue => ({
  projectId: str(r.project_id),
  n: r.n as number,
  title: str(r.title),
  state: r.state as Issue['state'],
  labels: JSON.parse(str(r.labels)) as string[],
  updatedAt: str(r.updated_at),
  claimedBy: strOrNull(r.claimed_by),
  claimedAt: strOrNull(r.claimed_at),
  // Absent while open, as collectors send it, so a replayed snapshot matches a fresh one.
  ...(r.closed_at ? { closedAt: str(r.closed_at) } : {}),
  ...(r.created_at ? { createdAt: str(r.created_at) } : {}),
  ...(r.sub_issues_total
    ? {
        subIssues: {
          total: r.sub_issues_total as number,
          completed: (r.sub_issues_completed as number | null) ?? 0,
        },
      }
    : {}),
  ...(r.sub_issue_links
    ? { subIssueLinks: JSON.parse(str(r.sub_issue_links)) as SubIssueLink[] }
    : {}),
  ...(r.sub_issues_unread ? { subIssuesUnread: r.sub_issues_unread as number } : {}),
});

const toCiRun = (r: Row): CiRun => ({
  projectId: str(r.project_id),
  id: r.id as number,
  workflow: str(r.workflow),
  runNumber: r.run_number as number,
  status: r.status as CiRun['status'],
  conclusion: strOrNull(r.conclusion),
  sha: str(r.sha),
  url: str(r.url),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
});

const toPullRequest = (r: Row): PullRequest => ({
  projectId: str(r.project_id),
  n: r.n as number,
  title: str(r.title),
  url: str(r.url),
  state: r.state as PullRequest['state'],
  isDraft: r.is_draft === 1,
  headRef: str(r.head_ref),
  headSha: str(r.head_sha),
  baseRef: str(r.base_ref),
  mergeable: r.mergeable as PullRequest['mergeable'],
  mergeState: str(r.merge_state),
  checks: strOrNull(r.checks) as PullRequest['checks'],
  additions: r.additions as number,
  deletions: r.deletions as number,
  changedFiles: r.changed_files as number,
  comments: r.comments as number,
  closes: JSON.parse(str(r.closes)) as number[],
  issueN: numOrNull(r.issue_n),
  presentation: strOrNull(r.presentation),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  mergedAt: strOrNull(r.merged_at),
  // Only when there is one, like the collector's, so the two never disagree.
  ...(r.review ? { review: JSON.parse(str(r.review)) as PullReview } : {}),
  ...(r.default_ref ? { defaultRef: str(r.default_ref) } : {}),
});

const toSession = (r: Row): Session => ({
  sessionId: str(r.session_id),
  pid: numOrNull(r.pid),
  projectId: strOrNull(r.project_id),
  cwd: str(r.cwd),
  kind: str(r.kind),
  name: str(r.name),
  status: r.status as Session['status'],
  issueN: numOrNull(r.issue_n),
  rssBytes: r.rss_bytes as number,
  startedAt: str(r.started_at),
  seenAt: str(r.seen_at),
  ...(r.status_since ? { statusSince: str(r.status_since) } : {}),
});

const toNote = (r: Row): Note => ({
  path: str(r.path),
  title: str(r.title),
  date: strOrNull(r.date),
  projectId: strOrNull(r.project_id),
  cloudOnly: r.cloud_only === 1,
  mtime: str(r.mtime),
});

const toGitState = (r: Row): GitState => ({
  projectId: str(r.project_id),
  branch: strOrNull(r.branch),
  lastCommitAt: strOrNull(r.last_commit_at),
  lastCommitSubject: strOrNull(r.last_commit_subject),
  dirtyCount: r.dirty_count as number,
  weekly: JSON.parse(str(r.weekly)) as number[],
  weeksFrom: str(r.weeks_from),
});

const toSkill = (r: Row): Skill => ({
  id: str(r.id),
  name: str(r.name),
  source: r.scope as Skill['source'],
  projectId: strOrNull(r.project_id),
  path: str(r.path),
  description: strOrNull(r.description),
  dashboard: r.dashboard_json ? (JSON.parse(str(r.dashboard_json)) as Skill['dashboard']) : null,
  // Absent when clean, as the registry sends it.
  ...(r.problem ? { problem: str(r.problem) } : {}),
});

const toRun = (r: Row): Run => ({
  id: str(r.id),
  kind: r.kind as Run['kind'],
  args: JSON.parse(str(r.args_json)) as string[],
  status: r.status as Run['status'],
  startedAt: str(r.started_at),
  endedAt: strOrNull(r.ended_at),
  sessionId: strOrNull(r.session_id),
  result: r.result_json ? (JSON.parse(str(r.result_json)) as unknown) : null,
  target: strOrNull(r.target) as Run['target'],
  url: strOrNull(r.url),
  projectId: strOrNull(r.project_id),
  issueN: numOrNull(r.issue_n),
  skillId: strOrNull(r.skill_id),
});

const toStreamEntry = (r: Row): StreamEntry => ({
  id: r.id as number,
  at: str(r.at),
  kind: str(r.kind),
  projectId: strOrNull(r.project_id),
  ref: str(r.ref),
  summary: str(r.summary),
});
