import type { RequestFileRequest, RequestFileStarted, RequestProposal, Run } from '@signal/shared';
import { signalFetch } from '../../../token';
import { useSkillRunStore } from '../skillRun';
import { NOTE_MAX, uploadIdsOf, type Draft } from './model';

// What the proposal panel (#108) asks signald to do: file the proposal Chris sees (#106), or run
// request-work again with his note (#105). And the drafts he leaves behind, kept per run.

export const REQUEST_FILE_PATH = '/api/requests/file';

/** Sends the proposal and the hash the panel showed. Throws with signald's reason. */
export async function fileProposal(request: RequestFileRequest): Promise<RequestFileStarted> {
  const res = await signalFetch(REQUEST_FILE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<RequestFileStarted> & {
    error?: string;
    problems?: string[];
  };
  if (!res.ok || !body.runId) {
    const why = body.error ?? `signald said ${res.status}`;
    throw new Error(body.problems?.length ? `${why}: ${body.problems.join('; ')}` : why);
  }
  return body as RequestFileStarted;
}

/**
 * Runs request-work again on the same request and pictures, with the proposal as it stands and
 * what's wrong with it (`previous`, `note`: SKILL.md "Asked again"). The overlay follows the
 * new run, and its answer arrives in this panel.
 */
export async function askAgain(run: Run, proposal: RequestProposal, note: string): Promise<void> {
  const store = useSkillRunStore.getState();
  if (!run.skillId) throw new Error('this run has no skill to ask again');
  const images = uploadIdsOf(run);
  await store.start({
    skillId: run.skillId,
    projectId: run.projectId,
    inputs: {
      request: proposal.request.text,
      ...(images.length ? { images } : {}),
      note: note.trim().slice(0, NOTE_MAX),
      previous: JSON.stringify(proposal, null, 2),
    },
  });
  const error = useSkillRunStore.getState().error;
  if (error) throw new Error(error);
}

// --- Drafts: an edit outlives closing the overlay ------------------------------------------------

const DRAFTS_KEY = 'signal.proposals.drafts';
const DRAFTS_KEEP = 40;

interface Saved {
  proposal: RequestProposal;
  checked: string[];
  at: string;
}

function readAll(): Record<string, Saved> {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, Saved>) : {};
  } catch {
    return {};
  }
}

/** The draft Chris left for this run, if he changed anything. */
export function loadDraft(runId: string): Draft | null {
  const s = readAll()[runId];
  if (!s?.proposal || !Array.isArray(s.checked)) return null;
  return { proposal: s.proposal, checked: new Set(s.checked) };
}

export function saveDraft(runId: string, d: Draft): void {
  try {
    const all = readAll();
    all[runId] = { proposal: d.proposal, checked: [...d.checked], at: new Date().toISOString() };
    const keep = Object.entries(all)
      .sort((a, b) => b[1].at.localeCompare(a[1].at))
      .slice(0, DRAFTS_KEEP);
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    // Best effort: without storage, closing the overlay forgets the edits.
  }
}

export function forgetDraft(runId: string): void {
  try {
    const all = readAll();
    delete all[runId];
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(all));
  } catch {
    // As above.
  }
}
