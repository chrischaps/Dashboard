import { RUN_WINDOW } from './actions.ts';
import { STREAM_WINDOW, type Patch, type SignalEvent, type Snapshot } from './events.ts';
import { issueKey, pullKey } from './model.ts';
import { emptyUsage, withReading } from './usage.ts';

export const emptySnapshot = (): Snapshot => ({
  cursor: 0,
  projects: {},
  worktrees: {},
  issues: {},
  sessions: {},
  notes: {},
  git: {},
  ci: {},
  pulls: {},
  skills: {},
  runs: {},
  usage: emptyUsage(),
  build: null,
  github: null,
  disk: null,
  sources: {},
  stream: [],
});

/**
 * Applies a patch to a snapshot and returns a new one; the inputs are not touched. It mirrors
 * what signald's store does in SQLite, so a client that applies every patch to the snapshot it
 * was sent ends up with what a fresh snapshot would show. Patches at or below the cursor are
 * ignored, which makes replays after a reconnect harmless.
 */
export function reduce(state: Snapshot, patch: Patch): Snapshot {
  if (patch.entry.id <= state.cursor) return state;
  const next: Snapshot = {
    ...applyEvent(state, patch.event),
    cursor: patch.entry.id,
    stream: [patch.entry, ...state.stream].slice(0, STREAM_WINDOW),
  };
  return next;
}

function applyEvent(s: Snapshot, e: SignalEvent): Snapshot {
  switch (e.kind) {
    case 'project.upserted':
      return { ...s, projects: { ...s.projects, [e.project.id]: e.project } };
    case 'project.removed':
      return { ...s, projects: without(s.projects, e.id) };
    case 'worktree.upserted':
      return { ...s, worktrees: { ...s.worktrees, [e.worktree.path]: e.worktree } };
    case 'worktree.removed':
      return { ...s, worktrees: without(s.worktrees, e.path) };
    case 'issue.updated':
      return { ...s, issues: { ...s.issues, [issueKey(e.issue.projectId, e.issue.n)]: e.issue } };
    case 'claim.taken':
    case 'claim.released': {
      const key = issueKey(e.projectId, e.n);
      const issue = s.issues[key];
      if (!issue) return s;
      const claim =
        e.kind === 'claim.taken'
          ? { claimedBy: e.by, claimedAt: e.at }
          : { claimedBy: null, claimedAt: null };
      return { ...s, issues: { ...s.issues, [key]: { ...issue, ...claim } } };
    }
    case 'session.status':
      return { ...s, sessions: { ...s.sessions, [e.session.sessionId]: e.session } };
    case 'session.ended':
      return { ...s, sessions: without(s.sessions, e.sessionId) };
    case 'note.added':
      return { ...s, notes: { ...s.notes, [e.note.path]: e.note } };
    // Git (#6)
    case 'git.updated':
      return { ...s, git: { ...s.git, [e.git.projectId]: e.git } };
    case 'git.removed':
      return { ...s, git: without(s.git, e.projectId) };
    // GitHub (#7)
    case 'ci.runs':
      return { ...s, ci: { ...s.ci, [e.projectId]: e.runs } };
    // Pull requests (#77)
    case 'pr.opened':
    case 'pr.checks':
    case 'pr.merged':
    case 'pr.updated':
      return { ...s, pulls: { ...s.pulls, [pullKey(e.pr.projectId, e.pr.n)]: e.pr } };
    case 'pr.removed':
      return { ...s, pulls: without(s.pulls, pullKey(e.projectId, e.n)) };
    // Vault (#18)
    case 'notes.synced': {
      const notes = { ...s.notes };
      for (const path of e.removed) delete notes[path];
      for (const note of e.upserted) notes[note.path] = note;
      return { ...s, notes };
    }
    // Skills and runs (#24)
    case 'skills.synced': {
      const skills = { ...s.skills };
      for (const id of e.removed) delete skills[id];
      for (const skill of e.upserted) skills[skill.id] = skill;
      return { ...s, skills };
    }
    case 'run.updated':
      return { ...s, runs: newestRuns({ ...s.runs, [e.run.id]: e.run }) };
    // Claude usage (#88)
    case 'usage.reading':
      return { ...s, usage: withReading(s.usage, e.reading) };
    // The served build (#126)
    case 'build.checked':
      return { ...s, build: e.build };
    // GitHub quota (#181)
    case 'github.quota':
      return { ...s, github: e.quota };
    // The worktrees' drive (#277)
    case 'disk.checked':
      return { ...s, disk: e.disk };
    // Source health (#31)
    case 'source.health':
      return { ...s, sources: { ...s.sources, [e.health.source]: e.health } };
  }
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/** Keeps the newest `RUN_WINDOW` runs, as the store's snapshot does. */
function newestRuns(runs: Snapshot['runs']): Snapshot['runs'] {
  const all = Object.values(runs);
  if (all.length <= RUN_WINDOW) return runs;
  all.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
  return Object.fromEntries(all.slice(0, RUN_WINDOW).map((r) => [r.id, r]));
}
