import {
  SKILL_RUN_PATH,
  type RequestFileRequest,
  type RequestFileStarted,
  type RequestProposal,
  type Run,
  type SkillRunRequest,
  type SkillRunStarted,
} from '@signal/shared';
import { signalFetch } from '../../../token';
import { useRequestStore } from '../../request/request';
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
 * Runs request-work again on the same request, pictures and kind, with the proposal as it
 * stands and what's wrong with it (`previous`, `note`: SKILL.md "Asked again"). Whichever view
 * shows this run follows the new one: the Request Work pane (#107), where request-work runs
 * open, or the skill-run overlay. Its answer arrives in this panel.
 */
export async function askAgain(run: Run, proposal: RequestProposal, note: string): Promise<void> {
  if (!run.skillId) throw new Error('this run has no skill to ask again');
  const images = uploadIdsOf(run);
  const kind = kindOf(run);
  const request: SkillRunRequest = {
    skillId: run.skillId,
    projectId: run.projectId,
    inputs: {
      request: proposal.request.text,
      ...(images.length ? { images } : {}),
      ...(kind ? { kind } : {}),
      note: note.trim().slice(0, NOTE_MAX),
      previous: JSON.stringify(proposal, null, 2),
    },
  };
  const res = await signalFetch(SKILL_RUN_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<SkillRunStarted> & {
    error?: string;
  };
  if (!res.ok || !body.run) throw new Error(body.error ?? `signald said ${res.status}`);
  follow(run, body.run.id);
}

/** Points the view showing `from` at the run that replaces it. */
function follow(from: Run, runId: string): void {
  const pane = useRequestStore.getState();
  if (from.projectId && pane.open?.projectId === from.projectId)
    pane.edit(from.projectId, { runId });
  const overlay = useSkillRunStore.getState().open;
  if (overlay) useSkillRunStore.setState({ open: { ...overlay, runId }, error: null });
}

/** The `kind=` a run was sent (#107's pane), read back from its prompt line. */
export function kindOf(run: Pick<Run, 'args'>): 'feature' | 'bug' | null {
  const m = /(?:^|\s)kind=(feature|bug)(?=\s|$)/.exec(run.args.join(' '));
  return m ? (m[1] as 'feature' | 'bug') : null;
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
