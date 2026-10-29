import type { SignalEvent } from '@signal/shared';

export interface Description {
  projectId: string | null;
  /** What the event is about: an issue key, a path, a session id. */
  ref: string;
  /** One line for the Stream. */
  summary: string;
}

/** Turns an event into its Stream row. */
export function describe(e: SignalEvent): Description {
  switch (e.kind) {
    case 'project.upserted':
      return {
        projectId: e.project.id,
        ref: e.project.id,
        summary: `${e.project.name} is tracked`,
      };
    case 'project.removed':
      return { projectId: e.id, ref: e.id, summary: `${e.id} is no longer tracked` };
    case 'worktree.upserted':
      return {
        projectId: e.worktree.projectId,
        ref: e.worktree.path,
        summary: `worktree ${e.worktree.branch ?? '(detached)'} · ${e.worktree.dirtyCount} dirty`,
      };
    case 'worktree.removed':
      return { projectId: null, ref: e.path, summary: `worktree removed: ${e.path}` };
    case 'issue.updated':
      return {
        projectId: e.issue.projectId,
        ref: `${e.issue.projectId}#${e.issue.n}`,
        summary: `#${e.issue.n} ${e.issue.title} · ${e.issue.state}`,
      };
    case 'claim.taken':
      return {
        projectId: e.projectId,
        ref: `${e.projectId}#${e.n}`,
        summary: `#${e.n} claimed by ${e.by}`,
      };
    case 'claim.released':
      return { projectId: e.projectId, ref: `${e.projectId}#${e.n}`, summary: `#${e.n} released` };
    case 'session.status':
      return {
        projectId: e.session.projectId,
        ref: e.session.sessionId,
        summary: `${e.session.name} is ${e.session.status}`,
      };
    case 'session.ended':
      return { projectId: null, ref: e.sessionId, summary: `session ${e.sessionId} ended` };
    case 'note.added':
      return { projectId: e.note.projectId, ref: e.note.path, summary: `note: ${e.note.title}` };
    // Git (#6)
    case 'git.updated':
      return {
        projectId: e.git.projectId,
        ref: e.git.projectId,
        summary: `${e.git.branch ?? '(detached)'} · ${e.git.lastCommitSubject ?? 'no commits'}`,
      };
    case 'git.removed':
      return { projectId: e.projectId, ref: e.projectId, summary: `git: ${e.projectId} dropped` };
    // GitHub (#7)
    case 'ci.runs': {
      const latest = e.runs[0];
      return {
        projectId: e.projectId,
        ref: latest?.url ?? e.projectId,
        summary: latest
          ? `CI ${latest.workflow} #${latest.runNumber} · ${latest.conclusion ?? latest.status}`
          : 'no CI runs',
      };
    }
    // Vault (#18)
    case 'notes.synced': {
      const parts = [`${e.upserted.length} indexed`];
      if (e.removed.length > 0) parts.push(`${e.removed.length} removed`);
      return { projectId: null, ref: 'vault', summary: `Vault: ${parts.join(', ')}` };
    }
    // Skills and runs (#24)
    case 'skills.synced': {
      const parts = [`${e.upserted.length} updated`];
      if (e.removed.length > 0) parts.push(`${e.removed.length} removed`);
      return { projectId: null, ref: 'skills', summary: `skills: ${parts.join(', ')}` };
    }
    case 'run.updated': {
      const r = e.run;
      const what = r.skillId ?? (r.issueN !== null ? `#${r.issueN}` : r.kind);
      return { projectId: r.projectId, ref: r.id, summary: `${r.kind} ${what} · ${r.status}` };
    }
  }
}
