import {
  SOURCE_LABEL,
  cleanupLine,
  roomLine,
  diskLow,
  gb,
  skippedLine,
  type PullRequest,
  type SignalEvent,
} from '@signal/shared';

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
    // Pull requests (#77). The Stream shows the first three (apps/web streamRows.ts).
    case 'pr.opened':
      return pull(e.pr, `PR #${e.pr.n} opened · ${e.pr.title}`);
    case 'pr.checks':
      return pull(e.pr, `PR #${e.pr.n} checks · ${e.pr.checks ?? 'none'}`);
    case 'pr.merged':
      return pull(e.pr, `PR #${e.pr.n} merged · ${e.pr.title}`);
    case 'pr.updated':
      return pull(e.pr, `PR #${e.pr.n} ${e.pr.title} · ${e.pr.isDraft ? 'draft' : e.pr.state}`);
    case 'pr.removed':
      return {
        projectId: e.projectId,
        ref: `${e.projectId}#${e.n}`,
        summary: `PR #${e.n} is off the list`,
      };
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
    // A stale installed skill (#316): what differs, and where the update is.
    case 'skill.behind':
      return {
        projectId: null,
        ref: `skill:${e.name}`,
        summary:
          `the installed ${e.name} skill, which Signal runs by itself, differs from this ` +
          `checkout’s in ${e.behind.join(', ')} · the update is under Skills`,
      };
    case 'run.updated': {
      const r = e.run;
      const what = r.skillId ?? (r.issueN !== null ? `#${r.issueN}` : r.kind);
      // #235: a merge past checks names them; the status stays last, as the Stream reads it there.
      // #277: a cleanup on close says what it reclaimed and what it kept, and why. So does a run
      // that made room (#351).
      const skipped = skippedLine(r.result) ?? cleanupLine(r.result) ?? roomLine(r.result);
      return {
        projectId: r.projectId,
        ref: r.id,
        summary: `${r.kind} ${what}${skipped ? ` · ${skipped}` : ''} · ${r.status}`,
      };
    }
    // The worktrees' drive (#277)
    case 'disk.checked': {
      const d = e.disk;
      const low = diskLow(d) ? ` · under ${gb(d.lowBytes)}, builds may start failing` : '';
      return {
        projectId: null,
        ref: 'disk',
        summary: `disk: ${gb(d.freeBytes)} free of ${gb(d.totalBytes)} on ${d.drive}${low}`,
      };
    }
    // Claude usage (#88)
    case 'usage.reading': {
      const { session, week, host } = e.reading;
      const pct = (w: { usedPct: number } | null) => (w ? `${Math.round(w.usedPct)}%` : '—');
      return {
        projectId: null,
        ref: 'usage',
        summary: `usage: session ${pct(session)} · week ${pct(week)} · ${host}`,
      };
    }
    // The served build (#126)
    case 'build.checked': {
      const b = e.build;
      const against =
        b.behind === null
          ? `no origin/${b.base}`
          : `${b.behind} behind, ${b.ahead} ahead of ${b.base}`;
      return {
        projectId: null,
        ref: 'build',
        summary: `serving ${b.branch ?? '(detached)'} @ ${b.commit.slice(0, 7)} · ${against}`,
      };
    }
    // GitHub quota (#181)
    case 'github.quota': {
      const { graphql: g, signalUsed, pausedUntil } = e.quota;
      const n = (v: number) => v.toLocaleString('en-US');
      const parts = [g ? `${n(g.used)} of ${n(g.limit)} GraphQL points` : 'no GraphQL reading'];
      if (g) parts.push(`Signal's ${n(signalUsed)}`);
      if (pausedUntil) parts.push(`Signal paused until ${pausedUntil.slice(11, 16)} UTC`);
      return { projectId: null, ref: 'github-quota', summary: `github: ${parts.join(' · ')}` };
    }
    // Source health (#31)
    case 'source.health': {
      const h = e.health;
      const name = SOURCE_LABEL[h.source];
      return {
        projectId: null,
        ref: `source:${h.source}`,
        summary: h.problem ? `${name}: ${h.problem.message}` : `${name} reads again`,
      };
    }
  }
}

/** A PR's row hangs on its key, like its issue's, so the Stream can thread it. */
const pull = (pr: PullRequest, summary: string): Description => ({
  projectId: pr.projectId,
  ref: `${pr.projectId}#${pr.n}`,
  summary,
});
