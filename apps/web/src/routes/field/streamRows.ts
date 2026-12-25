import { saysRoomShort, type StreamEntry } from '@signal/shared';
import { useSignal } from '../../store/signal';

/** The color a Stream row (and the pane edge it pulses) takes: what changed, never decoration. */
export type StreamTone = 'signal' | 'live' | 'attention' | 'muted';

/**
 * One line of the Stream pane (DESIGN.md §4): a claim, a session's state, a note, a CI result,
 * a pull request.
 */
export interface StreamRow {
  /** The event id, so rows and pulses can tell what's new. */
  id: number;
  at: string;
  kind: 'claim' | 'release' | 'session' | 'ended' | 'note' | 'ci' | 'run' | 'pr' | 'skill';
  projectId: string | null;
  ref: string;
  glyph: string;
  tone: StreamTone;
  text: string;
  /** Shown whole, past the two lines a row gets: rare, and its end is the point. */
  whole?: boolean;
}

const KINDS: Record<string, StreamRow['kind']> = {
  'claim.taken': 'claim',
  'claim.released': 'release',
  'session.status': 'session',
  'session.ended': 'ended',
  'note.added': 'note',
  'ci.runs': 'ci',
  // M4 (#22): a launch, a skill run or an action, each time it moves.
  'run.updated': 'run',
  // #316: the installed copy of a skill signald runs by itself is behind Signal's.
  'skill.behind': 'skill',
  // M7 (#77): a PR opened, its checks finished, merged. Other PR changes stay out.
  'pr.opened': 'pr',
  'pr.checks': 'pr',
  'pr.merged': 'pr',
};

/** How many rows the Stream keeps; the window behind it (`STREAM_WINDOW`) is wider. */
export const STREAM_ROWS = 60;

/**
 * The Stream from the event log, newest first. Every event already carries its one-line
 * summary; this keeps the kinds the Stream is about and drops repeats that say nothing new:
 * a session re-sent for its memory alone, a claim renewed, CI polled without a new result.
 * Each thread (one claim, one session, one project's CI, one note) shows a row only when its
 * summary differs from the one before it.
 */
export function streamRows(entries: readonly StreamEntry[], limit = STREAM_ROWS): StreamRow[] {
  const last = new Map<string, string>();
  const names = new Map<string, string>();
  const homes = new Map<string, string>();
  const rows: StreamRow[] = [];
  // Oldest first, so each entry is weighed against the one before it in its thread.
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    const kind = KINDS[e.kind];
    if (!kind) continue;
    // A run is queued for a moment before it starts or fails; that's the row worth a line.
    if (kind === 'run' && e.summary.endsWith(' · queued')) continue;
    const thread = `${threadOf(kind)}:${kind === 'ci' ? e.projectId : e.ref}`;
    const before = last.get(thread);
    last.set(thread, e.summary);
    if (kind === 'session') names.set(e.ref, sessionStatus(e.summary).name);
    if (kind === 'session' && e.projectId) homes.set(e.ref, e.projectId);
    if (before === e.summary) continue;
    rows.push({
      id: e.id,
      at: e.at,
      kind,
      // An ended session no longer says where it ran; its last status did.
      projectId: kind === 'ended' ? (homes.get(e.ref) ?? e.projectId) : e.projectId,
      ref: e.ref,
      ...look(kind, e, names),
    });
  }
  return rows.reverse().slice(0, limit);
}

const threadOf = (kind: StreamRow['kind']) =>
  kind === 'release' ? 'claim' : kind === 'ended' ? 'session' : kind;

/** signald's summary for a session is `<name> is <status>` (describe.ts). */
function sessionStatus(summary: string): { name: string; status: string } {
  const m = / is (\w+)$/.exec(summary);
  return m ? { name: summary.slice(0, m.index), status: m[1]! } : { name: summary, status: '' };
}

function look(
  kind: StreamRow['kind'],
  e: StreamEntry,
  names: Map<string, string>,
): Pick<StreamRow, 'glyph' | 'tone' | 'text' | 'whole'> {
  switch (kind) {
    case 'claim':
      return { glyph: '◇', tone: 'signal', text: e.summary };
    case 'release':
      return { glyph: '◇', tone: 'muted', text: e.summary };
    case 'session': {
      const { name, status } = sessionStatus(e.summary);
      const text = `${name} · ${status}`;
      if (status === 'working') return { glyph: '●', tone: 'live', text };
      if (status === 'waiting') return { glyph: '◆', tone: 'attention', text };
      if (status === 'failed') return { glyph: '✗', tone: 'attention', text };
      if (status === 'done') return { glyph: '✓', tone: 'muted', text };
      return { glyph: '○', tone: 'muted', text };
    }
    case 'ended':
      return { glyph: '○', tone: 'muted', text: `${names.get(e.ref) ?? e.ref.slice(0, 8)} ended` };
    case 'note':
      return { glyph: '¶', tone: 'signal', text: e.summary.replace(/^note: /, '') };
    case 'ci': {
      const result = /· (\w+)$/.exec(e.summary)?.[1];
      const text = e.summary.replace(/^CI /, '');
      if (result === 'success') return { glyph: '✓', tone: 'live', text };
      if (result === 'failure' || result === 'timed_out')
        return { glyph: '✗', tone: 'attention', text };
      return { glyph: '…', tone: 'muted', text };
    }
    case 'skill':
      // #316: the files it names are the point.
      return { glyph: '◆', tone: 'attention', text: e.summary, whole: true };
    case 'pr': {
      // signald's summaries are `PR #N opened · <title>`, `PR #N checks · <state>` and
      // `PR #N merged · <title>` (describe.ts).
      const text = e.summary.replace(/^PR /, '');
      if (e.kind === 'pr.merged') return { glyph: '⤵', tone: 'live', text };
      if (e.kind === 'pr.opened') return { glyph: '↗', tone: 'signal', text };
      const result = /· (\w+)$/.exec(e.summary)?.[1];
      if (result === 'success') return { glyph: '✓', tone: 'live', text };
      return { glyph: '✗', tone: 'attention', text };
    }
    case 'run': {
      // signald's summary is `<kind> <#N or skill> · <status>` (describe.ts).
      const status = /· (\w+)$/.exec(e.summary)?.[1];
      const text = e.summary.replace(/^agent /, 'launch ');
      if (status === 'running') return { glyph: '●', tone: 'live', text };
      if (status === 'failed') return { glyph: '✗', tone: 'attention', text };
      // #235: a merge that went past checks stays visible, not one more quiet tick.
      if (status === 'done' && text.includes(' · checks skipped: '))
        return { glyph: '◆', tone: 'attention', text };
      // #367: so does one that couldn't free enough disk space, with what holds the rest.
      if (status === 'done' && saysRoomShort(text))
        return { glyph: '◆', tone: 'attention', text, whole: true };
      if (status === 'done') return { glyph: '✓', tone: 'muted', text };
      return { glyph: '…', tone: 'muted', text };
    }
  }
}

// Every pane and the Stream read the same rows; derive them once per change to the log.
let cache: { entries: readonly StreamEntry[]; rows: StreamRow[] } | null = null;

/**
 * The rows for the log the store holds now. The log is a window of the last few hundred
 * events of every kind, so a burst of issue updates can push a claim out of it; rows that
 * fell out of the window stay for as long as the page is open.
 */
export function rowsFor(entries: readonly StreamEntry[]): StreamRow[] {
  if (cache?.entries === entries) return cache.rows;
  const oldest = entries.at(-1)?.id ?? Infinity;
  // Only while the windows overlap: a gap means rows between them were never seen.
  const overlaps = (cache?.entries[0]?.id ?? -Infinity) >= oldest;
  const kept = overlaps ? cache!.rows.filter((r) => r.id < oldest) : [];
  cache = { entries, rows: [...streamRows(entries), ...kept].slice(0, STREAM_ROWS) };
  return cache.rows;
}

export const useStreamRows = (): StreamRow[] => useSignal((s) => rowsFor(s.state.stream));

/** `14:02` today, `Oct 27` before. */
export function clock(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
