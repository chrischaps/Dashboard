import type { Command } from '../actions/seams';
import { rank } from './fuzzy';
import { issueRef } from './goCommands';
import type { Recent } from './recents';

/** Where the bar was opened: decides what comes first. */
export interface Where {
  projectId: string | null;
  /** The issue in focus (`?issue=`), if any. */
  issue: number | null;
}

export type Section = 'recent' | 'here' | 'commands' | 'notes';

/** One line in the bar: the command, the label's matched letters, and which section it's in. */
export interface Row {
  command: Command;
  at: number[];
  section: Section;
}

export const ROW_LIMIT = 40;

const read = (c: Command) => ({ label: c.label, more: [...(c.keywords ?? []), c.hint] });

/** Commands that belong to where the bar was opened. */
export function isHere(c: Command, where: Where): boolean {
  if (!where.projectId) return false;
  if (where.issue !== null && c.id.endsWith(issueRef(where.projectId, where.issue))) return true;
  // A project's own verbs (`go:tab:<id>:issues`, `skill:repo:<id>:…`), not its issues'.
  return c.id.includes(`:${where.projectId}:`) || c.id.endsWith(`:${where.projectId}`);
}

/** What the bar shows before anything is typed: recent runs, then what's here. */
function resting(commands: readonly Command[], recents: readonly Recent[], where: Where): Row[] {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const out: Row[] = [];
  const add = (command: Command | undefined, section: Section) => {
    if (!command || seen.has(command.id)) return;
    seen.add(command.id);
    out.push({ command, at: [], section });
  };
  for (const r of recents) add(byId.get(r.id), 'recent');

  if (where.projectId) {
    const issue = where.issue !== null ? issueRef(where.projectId, where.issue) : null;
    if (issue) for (const c of commands) if (c.id.endsWith(`:${issue}`)) add(c, 'here');
    for (const c of commands) if (isHere(c, where) && !c.id.startsWith('go:issue')) add(c, 'here');
  } else {
    for (const c of commands) if (c.id.startsWith('go:project:')) add(c, 'here');
  }
  for (const c of commands) if (c.group === 'skill' || c.id === 'go:field') add(c, 'here');
  return out.slice(0, ROW_LIMIT);
}

/**
 * The bar's rows for what's typed: with nothing typed, recents and what's here; otherwise
 * every command the words match, best first, nudged toward recent ones and ones about here.
 */
export function listRows(
  commands: readonly Command[],
  query: string,
  recents: readonly Recent[],
  where: Where,
  limit = ROW_LIMIT,
): Row[] {
  if (!query.trim()) return resting(commands, recents, where).slice(0, limit);
  const recency = new Map(recents.map((r, i) => [r.id, recents.length - i]));
  const ofProject = where.projectId ? `:${where.projectId}#` : null;
  const ranked = rank(
    commands,
    query,
    read,
    (c) =>
      (recency.get(c.id) ?? 0) * 1.5 +
      (isHere(c, where) ? 6 : ofProject && c.id.includes(ofProject) ? 3 : 0),
  );
  return ranked.slice(0, limit).map((r) => ({ command: r.item, at: r.at, section: 'commands' }));
}

/** Notes (from #20's search) as rows, under the commands. */
export function noteRows(notes: readonly Command[], query: string, limit = 12): Row[] {
  return notes.slice(0, limit).map((command) => ({
    command,
    at: rank([command], query, (c) => ({ label: c.label }))[0]?.at ?? [],
    section: 'notes',
  }));
}
