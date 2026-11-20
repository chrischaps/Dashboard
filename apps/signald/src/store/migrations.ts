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
  );
  `,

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

  // Migration 4 (#12, Needs you): when an issue was opened, so the oldest decision comes first.
  // Rows from before it stay NULL until the next poll, which fills them in.
  /* 4 */ `
  ALTER TABLE issue ADD COLUMN created_at TEXT;
  `,

  // Migration 5 (#18, the Vault indexer). `note` and `note_fts` hold what the UI lists and
  // searches; these hold what the indexer knows beyond that.
  //   note_mention  every `#N`, `(#N)` and `owner/repo#N` a note writes, raw. Whether one is a
  //                 direct link depends on the note's project and the issue's repo, which is
  //                 #19's call; it writes the `direct` and `keyword` rows of note_link.
  //   note_meta     what the last index saw, so an unchanged note isn't read again, and the
  //                 note's frontmatter as JSON.
  /* 5 */ `
  CREATE TABLE note_mention (
    note_path  TEXT NOT NULL,
    repo       TEXT NOT NULL DEFAULT '',  -- 'owner/repo' when written owner/repo#N, else ''
    n          INTEGER NOT NULL,
    in_title   INTEGER NOT NULL,          -- 1: in the title (the filename), 0: in the body
    paren      INTEGER NOT NULL,          -- 1: written (#N) at least once
    PRIMARY KEY (note_path, repo, n, in_title)
  );
  CREATE INDEX note_mention_n ON note_mention (n);

  CREATE TABLE note_meta (
    path          TEXT PRIMARY KEY,
    size          INTEGER NOT NULL,
    mtime_ms      REAL NOT NULL,
    cloud_only    INTEGER NOT NULL,
    body_indexed  INTEGER NOT NULL,       -- 0 for a cloud-only note that wasn't hydrated
    fts_rowid     INTEGER NOT NULL,       -- its note_fts row, which can't be looked up by path
    frontmatter   TEXT                    -- JSON object, or NULL
  );

  CREATE INDEX note_project ON note (project_id);
  CREATE INDEX note_link_ref ON note_link (target, ref);
  `,

  // Migration 6 (#24, M4's seams). What a run needs beyond §7: where its session works, a page
  // to open, and what it acts on, so the UI can hang a run on its project, its issue and its
  // skill. `actions/runs.ts` writes these; #22 (launch) and #26 (skill runs) fill them.
  //   target   worktree | checkout | laptop | cloud (#21 measured each)
  //   url      a cloud session's page, a PR
  //   skill_id Skill.id, for a skill run or an agent launched with a skill
  // And the skill registry's one extra: what was wrong with a SKILL.md's frontmatter.
  /* 6 */ `
  ALTER TABLE run ADD COLUMN target TEXT
    CHECK (target IS NULL OR target IN ('worktree', 'checkout', 'laptop', 'cloud'));
  ALTER TABLE run ADD COLUMN url TEXT;
  ALTER TABLE run ADD COLUMN project_id TEXT;
  ALTER TABLE run ADD COLUMN issue_n INTEGER;
  ALTER TABLE run ADD COLUMN skill_id TEXT;
  CREATE INDEX run_started ON run (started_at);
  CREATE INDEX run_project ON run (project_id, issue_n);

  ALTER TABLE skill ADD COLUMN problem TEXT;
  `,

  // Migration 7 (#77, the PR collector): open PRs and those merged since local midnight. A row
  // goes when its PR closes unmerged or its merge day is over. closes is a JSON array of numbers.
  /* 7 */ `
  CREATE TABLE pull_request (
    project_id     TEXT NOT NULL,
    n              INTEGER NOT NULL,
    title          TEXT NOT NULL,
    url            TEXT NOT NULL,
    state          TEXT NOT NULL CHECK (state IN ('open', 'merged')),
    is_draft       INTEGER NOT NULL,
    head_ref       TEXT NOT NULL,
    head_sha       TEXT NOT NULL,
    base_ref       TEXT NOT NULL,
    mergeable      TEXT NOT NULL,
    merge_state    TEXT NOT NULL,
    checks         TEXT,
    additions      INTEGER NOT NULL,
    deletions      INTEGER NOT NULL,
    changed_files  INTEGER NOT NULL,
    comments       INTEGER NOT NULL,
    closes         TEXT NOT NULL DEFAULT '[]',
    issue_n        INTEGER,
    presentation   TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    merged_at      TEXT,
    PRIMARY KEY (project_id, n)
  );
  `,

  // Migration 8 (#88, Claude usage): the latest status-line reading, one row, whole, as JSON;
  // and the session window's peak % per hour for the last week, for the meter's sparkline.
  /* 8 */ `
  CREATE TABLE usage_latest (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    reading  TEXT NOT NULL
  );
  CREATE TABLE usage_hour (
    hour         TEXT PRIMARY KEY,
    session_pct  REAL NOT NULL
  );
  `,

  // Migration 9 (#81, Request changes): the newest "Changes requested:" review on a PR and the
  // commit it was on, as JSON ({ sha, at, url }); null when there's none.
  /* 9 */ `
  ALTER TABLE pull_request ADD COLUMN review TEXT;
  `,

  // Migration 10 (#106, filing a request): one row per proposal filed, by the hash Chris
  // approved. `filed` is file.mjs's record as JSON (labels made, the image commit, each issue's
  // number and id, the links made), saved after every step, so a retry files nothing twice.
  //   status  filing | filed | failed; a row left at filing means signald stopped mid-way
  /* 10 */ `
  CREATE TABLE requests (
    hash        TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL,
    text        TEXT NOT NULL,
    images      TEXT NOT NULL DEFAULT '[]',
    proposal    TEXT NOT NULL,
    filed       TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('filing', 'filed', 'failed')),
    error       TEXT,
    run_id      TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX requests_project ON requests (project_id);
  `,

  // Migration 11 (#134, epics): an issue's sub-issues as GitHub counts them, so the Board and
  // the Issues tab can tell an epic ready to close out. NULL for an issue with none, and for
  // rows from before it until the next poll fills them in.
  /* 11 */ `
  ALTER TABLE issue ADD COLUMN sub_issues_total INTEGER;
  ALTER TABLE issue ADD COLUMN sub_issues_completed INTEGER;
  `,

  // Migration 12 (#164, an epic's dependency graph): an open epic's sub-issues with their
  // blocked-by relations and Depends on lines, as JSON (SubIssueLink[]). NULL for anything that
  // isn't an open epic, and for an epic until the collector next reads it.
  /* 12 */ `
  ALTER TABLE issue ADD COLUMN sub_issue_links TEXT;
  `,

  // Migration 13 (#199): the repo's default branch as the poll that read a PR saw it, so a merge
  // into any other base (which GitHub never closes an issue for) can be told apart. NULL for PRs
  // stored before it, until the next poll reads them again.
  /* 13 */ `
  ALTER TABLE pull_request ADD COLUMN default_ref TEXT;
  `,

  // Migration 14 (#200, an epic run's base): the repo's default branch on the project too, so
  // Run this epic… can say where the work lands before any PR exists, and a PR on another base
  // can be flagged before it merges. NULL until the GitHub collector reads the repo.
  /* 14 */ `
  ALTER TABLE project ADD COLUMN default_branch TEXT;
  `,

  // Migration 15 (#209): how a project's claim tool claims an issue, so the Board offers Release
  // on a stale claim only where the claim is its own branch. NULL is `claim-branch`
  // (`scripts/issue.sh`); 'issue-branch' is Soba's `tools/claim.py`, whose claim is the work.
  /* 15 */ `
  ALTER TABLE project ADD COLUMN claim_style TEXT;
  `,

  // Migration 16 (#271): when a session's status last changed, so a page can say how long a
  // session holding an epic has sat idle. NULL for rows written before: read as `seen_at`.
  /* 16 */ `
  ALTER TABLE session ADD COLUMN status_since TEXT;
  `,

  // Migration 17 (#298): how many of an open epic's sub-issues its stored links don't hold, as
  // GitHub counted more than the read gave. NULL when they hold them all, and for rows from
  // before it, which the next poll reads again.
  /* 17 */ `
  ALTER TABLE issue ADD COLUMN sub_issues_unread INTEGER;
  `,

  // Migration 18 (#305): the process each live skill run started, so a signald that restarts
  // can end what the last one left running: claude's pid and when it started, which tells the
  // process apart from a later one given the same pid. The daemon's own; no event carries it.
  /* 18 */ `
  CREATE TABLE run_process (
    run_id     TEXT PRIMARY KEY,
    pid        INTEGER NOT NULL,
    created_ms INTEGER NOT NULL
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
