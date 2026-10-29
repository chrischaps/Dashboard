import { useCallback, useMemo, useState } from 'react';
import type { ReviewDraft, ReviewSpot } from '@signal/shared';

/**
 * Line comments not yet sent (#81), kept in this browser until they are, so a reload doesn't
 * lose them. One key per PR and head commit: a comment is about the lines of one commit, so a
 * push hides the drafts written on the old head rather than pinning them to lines that moved.
 * Storage can be missing or refuse (a private window, a full quota): every read and write is
 * wrapped, and the drafts then live only as long as the pane.
 */
export interface DraftSet {
  drafts: ReviewDraft[];
  summary: string;
}

const PREFIX = 'signal.review.v1:';
const EMPTY: DraftSet = { drafts: [], summary: '' };

export const draftKey = (projectId: string, n: number, sha: string): string =>
  `${PREFIX}${projectId}#${n}@${sha}`;

function read(key: string): DraftSet {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return EMPTY;
    const v = JSON.parse(raw) as Partial<DraftSet>;
    return {
      drafts: Array.isArray(v.drafts) ? v.drafts : [],
      summary: typeof v.summary === 'string' ? v.summary : '',
    };
  } catch {
    return EMPTY;
  }
}

function write(key: string, set: DraftSet): void {
  try {
    if (set.drafts.length === 0 && !set.summary.trim()) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, JSON.stringify(set));
  } catch {
    // Kept in memory only.
  }
}

/** Drafts this browser holds for the PR on other heads than `sha`: written before a push. */
export function olderDrafts(
  projectId: string,
  n: number,
  sha: string,
): { sha: string; count: number }[] {
  const out: { sha: string; count: number }[] = [];
  try {
    const store = globalThis.localStorage;
    if (!store) return out;
    const prefix = `${PREFIX}${projectId}#${n}@`;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(prefix) || key === draftKey(projectId, n, sha)) continue;
      const count = read(key).drafts.length;
      if (count > 0) out.push({ sha: key.slice(prefix.length), count });
    }
  } catch {
    // Nothing to offer.
  }
  return out;
}

export function forgetDrafts(projectId: string, n: number, sha: string): void {
  write(draftKey(projectId, n, sha), EMPTY);
}

let seq = 0;
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

export interface Drafts extends DraftSet {
  /** The commit they're written on; null until the PR is read. */
  sha: string | null;
  add(spot: ReviewSpot, body: string): void;
  edit(id: string, body: string): void;
  remove(id: string): void;
  setSummary(summary: string): void;
  clear(): void;
}

/** The drafts on the head PR focus shows, saved as they change. */
export function useDrafts(projectId: string, n: number, sha: string | null): Drafts {
  const key = sha ? draftKey(projectId, n, sha) : null;
  const [state, setState] = useState<{ key: string | null; set: DraftSet }>(() => ({
    key,
    set: key ? read(key) : EMPTY,
  }));
  // A new head (or PR) reads its own drafts, until the first change makes them state.
  const stored = useMemo(() => (key ? read(key) : EMPTY), [key]);
  const set = state.key === key ? state.set : stored;

  const change = useCallback(
    (f: (s: DraftSet) => DraftSet) =>
      setState((was) => {
        if (!key) return was;
        const next = f(was.key === key ? was.set : read(key));
        write(key, next);
        return { key, set: next };
      }),
    [key],
  );

  return {
    ...set,
    sha,
    add: (spot, body) =>
      change((s) => ({
        ...s,
        drafts: [...s.drafts, { ...spot, id: newId(), body, at: new Date().toISOString() }],
      })),
    edit: (id, body) =>
      change((s) => ({ ...s, drafts: s.drafts.map((d) => (d.id === id ? { ...d, body } : d)) })),
    remove: (id) => change((s) => ({ ...s, drafts: s.drafts.filter((d) => d.id !== id) })),
    setSummary: (summary) => change((s) => ({ ...s, summary })),
    clear: () => change(() => EMPTY),
  };
}
