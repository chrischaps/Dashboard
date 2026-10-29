import { create } from 'zustand';
import {
  sessionActionPath,
  type Session,
  type SessionActionResponse,
  type SessionVerb,
  type Snapshot,
} from '@signal/shared';
import { signalFetch } from '../../token';

// Session control (#23): which rows can be acted on, what Remove will do to the folder, and
// the one request each verb makes. SessionActions.tsx draws it; the command bar (#25) reaches
// the same verbs through `sessionCommands`.

/** `claude --bg` sessions are claude's to stop and remove; interactive ones belong to the app. */
export const isManaged = (s: Pick<Session, 'kind'>): boolean => s.kind === 'background';

export const VERB_LABEL: Record<SessionVerb, string> = {
  attach: 'Attach',
  desktop: 'Open in desktop',
  stop: 'Stop',
  remove: 'Remove',
};

/** Stop and Remove ask first, in the page; Attach and Open in desktop just go. */
export const CONFIRMS: ReadonlySet<SessionVerb> = new Set(['stop', 'remove']);

/**
 * A row's verb button. Stop and Remove only open their confirmation, so they end in `…`
 * (#73, the rule is beside `Button` in ui/primitives.tsx); the confirmation's own go button
 * says the bare verb.
 */
export const verbButtonLabel = (verb: SessionVerb): string =>
  CONFIRMS.has(verb) ? `${VERB_LABEL[verb]}…` : VERB_LABEL[verb];

/** A verb's button while its request is out: a gerund, so it never reads as `Stop…`. */
export const BUSY_LABEL: Record<SessionVerb, string> = {
  attach: 'attaching…',
  desktop: 'opening…',
  stop: 'stopping…',
  remove: 'removing…',
};

const pathKey = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const leaf = (p: string) =>
  p
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() ?? p;

/**
 * What `claude rm` will do to the session's folder, as #21 found it (spike §4):
 *   - a worktree claude made with `--worktree` (branch `worktree-<name>`) goes, branch and
 *     all, unless it holds uncommitted changes or unpushed commits: then it's kept, and rm
 *     says why;
 *   - any other folder (a checkout, a worktree made some other way) is left as it is.
 * The transcript is always kept.
 */
export interface RemovePlan {
  tone: 'deletes' | 'keeps';
  folder: string;
  lines: string[];
}

export function removePlan(
  session: Pick<Session, 'cwd'>,
  state: Pick<Snapshot, 'worktrees'>,
): RemovePlan {
  const at = pathKey(session.cwd);
  const wt = Object.values(state.worktrees).find((w) => pathKey(w.path) === at);
  const transcript = 'The conversation’s transcript is kept.';
  if (wt?.branch?.startsWith('worktree-')) {
    const lines = [
      `Deletes the worktree ${leaf(wt.path)} and its branch ${wt.branch}.`,
      wt.dirtyCount > 0
        ? `It has ${wt.dirtyCount} uncommitted change${wt.dirtyCount === 1 ? '' : 's'} now, so claude will keep it and say so.`
        : 'If it holds uncommitted changes or unpushed commits, claude keeps it and says why.',
      transcript,
    ];
    return { tone: 'deletes', folder: wt.path, lines };
  }
  return {
    tone: 'keeps',
    folder: session.cwd,
    lines: [
      `Stops the session and forgets the job. ${leaf(session.cwd)} is left as it is: claude didn’t make it for this session.`,
      transcript,
    ],
  };
}

export const STOP_LINES = [
  'Stops the background job. The conversation is kept, and so is its worktree, if it has one.',
  'It leaves this list; Remove (or `claude rm`) clears the job and the worktree.',
];

/** POST one verb. Resolves with signald's answer, or an error-shaped one if it never came. */
export async function postSessionAction(
  sessionId: string,
  verb: SessionVerb,
  body?: { discard: string },
): Promise<SessionActionResponse | { error: string }> {
  try {
    const res = await signalFetch(sessionActionPath(sessionId, verb), {
      method: 'POST',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as Partial<SessionActionResponse> & {
      error?: string;
    };
    if (json.verb) return json as SessionActionResponse;
    return { error: json.error ?? `signald answered ${res.status}` };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/**
 * The open confirmation, if any: one at a time across the page. A row opens its own; the
 * command bar opens a row's (`ask`) after going to the Sessions tab. `discard` is the second
 * step of a kept Remove.
 */
export type ConfirmVerb = SessionVerb | 'discard';

export const useSessionConfirm = create<{
  pending: { sessionId: string; verb: ConfirmVerb } | null;
  ask: (sessionId: string, verb: ConfirmVerb) => void;
  clear: () => void;
}>((set) => ({
  pending: null,
  ask: (sessionId, verb) => set({ pending: { sessionId, verb } }),
  clear: () => set({ pending: null }),
}));
