import { isRunLive, requestWorkSkill } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { useSkillRunStore, isUnseen } from '../runs/skillRun';
import { EMPTY_DRAFT, openRequest, paneRun, useRequestStore } from './request';
import '../actions.css';
import './request.css';

/**
 * "Request work…" in the project shell, beside the skills dock (#107). It ends in `…` because a
 * pane follows the click (#73). A dot says a request is being read, or its proposal waits; a
 * small "draft" says there are words you haven't sent.
 */
export function RequestButton({ projectId }: { projectId: string }) {
  const draft = useRequestStore((s) => s.drafts[projectId]) ?? EMPTY_DRAFT;
  const skills = useSignal((s) => s.state.skills);
  const runs = useSignal((s) => s.state.runs);
  const seen = useSkillRunStore((s) => s.seen);
  const skill = requestWorkSkill(skills, projectId);
  const run = paneRun(runs, skill?.id ?? null, projectId, draft);
  const mark = !run
    ? null
    : isRunLive(run)
      ? 'running'
      : isUnseen(run, seen)
        ? run.status === 'done'
          ? 'ready'
          : 'failed'
        : null;
  const says =
    mark === 'running'
      ? 'reading your request'
      : mark === 'ready'
        ? 'a proposal is ready'
        : mark === 'failed'
          ? 'the last request failed'
          : draft.text && !draft.runId
            ? 'a draft is waiting'
            : null;
  return (
    <button
      type="button"
      className="req-open"
      data-run={mark ?? undefined}
      title={['Say what should change · R', says].filter(Boolean).join('\n')}
      onClick={() => openRequest(projectId)}
    >
      <span className="req-open-glyph" aria-hidden="true">
        +
      </span>
      Request work…
      {mark && <span className="act-run-mark" aria-label={says ?? undefined} />}
      {!mark && draft.text && !draft.runId && <span className="req-open-draft">draft</span>}
    </button>
  );
}
