import type { Database } from 'better-sqlite3';

/**
 * Versioned schema migrations. `PRAGMA user_version` records the last one applied; each runs
 * once, in its own transaction, in order. Never edit a migration that has shipped: add the
 * next one instead.
 *
 * Version 1 is DESIGN.md §7, with two deliberate differences:
 *   - issue.claimed_at replaces claim_age, which would go stale; the UI derives the age.
 *   - event.payload holds the event as JSON, so `/events` can replay it on resume.
 * List-valued columns (aliases, links, labels) hold JSON arrays.
 */
export const MIGRATIONS: readonly string[] = [
  /* 1 */ `
  CREATE TABLE project (
    id       TEXT PRIMARY KEY,
    name     TEXT NOT NULL,
    path     TEXT NOT NULL,
    remote   TEXT,
    aliases  TEXT NOT NULL DEFAULT '[]',
    hidden   INTEGER NOT NULL DEFAULT 0,
    links    TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE worktree (
    path            TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL,
    branch          TEXT,
    issue_n         INTEGER,
    dirty_count     INTEGER NOT NULL DEFAULT 0,
    unmerged_count  INTEGER NOT NULL DEFAULT 0,
    on_default      INTEGER NOT NULL DEFAULT 0,
    size_bytes      INTEGER,
    mtime           TEXT
  );
  CREATE INDEX worktree_project ON worktree (project_id);

  CREATE TABLE issue (
    project_id  TEXT NOT NULL,
    n           INTEGER NOT NULL,
    title       TEXT NOT NULL,
    state       TEXT NOT NULL,
    labels      TEXT NOT NULL DEFAULT '[]',
    updated_at  TEXT NOT NULL,
    claimed_by  TEXT,
    claimed_at  TEXT,
    PRIMARY KEY (project_id, n)
  );

  CREATE TABLE session (
    session_id  TEXT PRIMARY KEY,
    pid         INTEGER,
    project_id  TEXT,
    cwd         TEXT NOT NULL,
    kind        TEXT NOT NULL,
    name        TEXT NOT NULL,
    status      TEXT NOT NULL,
    issue_n     INTEGER,
    rss_bytes   INTEGER NOT NULL DEFAULT 0,
    started_at  TEXT NOT NULL,
    seen_at     TEXT NOT NULL
  );

  CREATE TABLE note (
    path        TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    date        TEXT,
    project_id  TEXT,
    cloud_only  INTEGER NOT NULL DEFAULT 0,
    mtime       TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE note_fts USING fts5 (path UNINDEXED, title, body);

  CREATE TABLE note_link (
    note_path  TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('direct', 'keyword', 'wiki')),
    target     TEXT NOT NULL CHECK (target IN ('issue', 'note', 'project')),
    ref        TEXT NOT NULL,
    PRIMARY KEY (note_path, kind, target, ref)
  );

  CREATE TABLE skill (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    scope           TEXT NOT NULL CHECK (scope IN ('global', 'repo', 'plugin')),
    project_id      TEXT,
    path            TEXT NOT NULL,
    description     TEXT,
    dashboard_json  TEXT
  );

  CREATE TABLE run (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('agent', 'skill', 'action')),
    args_json    TEXT NOT NULL,
    status       TEXT NOT NULL,
    started_at   TEXT NOT NULL,
    ended_at     TEXT,
    session_id   TEXT,
    result_json  TEXT
  );

  -- AUTOINCREMENT so ids are never reused after pruning: they are the SSE Last-Event-ID.
  CREATE TABLE event (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT NOT NULL,
    kind        TEXT NOT NULL,
    project_id  TEXT,
    ref         TEXT NOT NULL,
    summary     TEXT NOT NULL,
    payload     TEXT NOT NULL
  );
  `,
  /* 2 */ `
  -- #6: one row per project, from its main checkout. weekly is a JSON array, oldest week first.
  CREATE TABLE git_state (
    project_id           TEXT PRIMARY KEY,
    branch               TEXT,
    last_commit_at       TEXT,
    last_commit_subject  TEXT,
    dirty_count          INTEGER NOT NULL DEFAULT 0,
    weekly               TEXT NOT NULL DEFAULT '[]',
    weeks_from           TEXT NOT NULL

  // >>> PLACEHOLDER for migration 2, which #6 (git collector) owns. It's a no-op here only so
  // that #7's migration lands at version 3. When #6 and #7 are both in, replace this entry with
  // #6's real migration 2. Never ship a database that has applied this placeholder. <<<
  /* 2 */ `-- placeholder for #6 (git)`,

  // Migration 3 (#7, GitHub collector): when an issue closed, for Landed today, and each
  // project's latest CI runs on its default branch.
  /* 3 */ `
  ALTER TABLE issue ADD COLUMN closed_at TEXT;

  CREATE TABLE ci_run (
    project_id  TEXT NOT NULL,
    id          INTEGER NOT NULL,
    workflow    TEXT NOT NULL,
    run_number  INTEGER NOT NULL,
    status      TEXT NOT NULL,
    conclusion  TEXT,
    sha         TEXT NOT NULL,
    url         TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (project_id, id)
  );
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Brings the database up to SCHEMA_VERSION. Returns the versions it applied. */
export function migrate(db: Database): number[] {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > SCHEMA_VERSION) {
    throw new Error(
      `The Signal database is at schema ${current}, newer than this signald (${SCHEMA_VERSION}).`,
    );
  }
  const applied: number[] = [];
  for (let version = current + 1; version <= SCHEMA_VERSION; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version - 1]!);
      db.pragma(`user_version = ${version}`);
    })();
    applied.push(version);
  }
  return applied;
}
