import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import {
  skillCommand,
  skillDocPath,
  skillLabel,
  type Session,
  type Skill,
  type SkillDoc,
} from '@signal/shared';
import { Markdown } from '../routes/project/focus/Markdown';
import { useSignal } from '../store/signal';
import { signalFetch } from '../token';
import { Pane } from '../ui/Pane';
import { Button } from '../ui/primitives';
import type { LaunchRequest } from './launch';
import { skillGist, skillOrigin } from './skills/model';
import './actions.css';

const FROM: Record<LaunchRequest['from'], string> = {
  issues: 'the Issues tab',
  focus: 'Issue focus',
  dock: 'the skills dock',
  command: 'the command bar',
};

/**
 * The launch slot until #22 (#24): it shows what was asked for, so every caller can be wired
 * and seen working now, and says plainly that nothing runs from here yet. For a skill it also
 * shows its SKILL.md, and the slash command that runs it in any Claude session today.
 */
export function LaunchPlaceholder({
  request,
  onClose,
}: {
  request: LaunchRequest;
  onClose: () => void;
}) {
  const skill = useSignal((s) => (request.skillId ? s.state.skills[request.skillId] : undefined));
  const project = useSignal((s) =>
    request.projectId ? s.state.projects[request.projectId] : null,
  );
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Ahead of the shell's own Esc, which would close Issue focus or the project under this.
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  const where = project?.name ?? request.projectId ?? 'the Field (no project yet)';
  const issues = request.issues.map((n) => `#${n}`).join(' ');

  return (
    <div
      className="act-launch"
      role="dialog"
      aria-modal="true"
      aria-labelledby="act-launch-title"
      tabIndex={-1}
      ref={dialog}
      onKeyDown={onKey}
      onClick={backdrop}
    >
      <Pane title="Launch" meta={`from ${FROM[request.from]}`} className="act-launch-pane">
        <div className="act-launch-head">
          <h2 id="act-launch-title" className="act-launch-title">
            {skill ? skillLabel(skill) : issues ? `Send an agent to ${issues}` : 'Send an agent'}
          </h2>
          <Button variant="ghost" onClick={onClose}>
            close · esc
          </Button>
        </div>

        <p className="act-soon" role="note">
          <span className="act-soon-mark" aria-hidden="true">
            ◇
          </span>
          <span>
            Nothing runs from here yet. The launch form and its runner arrive with <b>#22</b>
            {skill?.dashboard?.result === 'json' && (
              <>
                ; this skill&apos;s JSON result becomes a panel with <b>#26</b>
              </>
            )}
            .
          </span>
        </p>

        <dl className="act-launch-facts">
          <dt>project</dt>
          <dd>{where}</dd>
          <dt>issues</dt>
          <dd>{issues || 'none picked'}</dd>
          {skill && <SkillFacts skill={skill} />}
          {request.skillId && !skill && (
            <>
              <dt>skill</dt>
              <dd>{request.skillId} · no longer in the registry</dd>
            </>
          )}
        </dl>

        {skill && <SkillPeek skill={skill} />}
      </Pane>
    </div>
  );
}

function SkillFacts({ skill }: { skill: Skill }) {
  const d = skill.dashboard;
  return (
    <>
      <dt>skill</dt>
      <dd>
        <code className="act-cmd">{skillCommand(skill)}</code> · {skillOrigin(skill)}
        {d && ` · scope ${d.scope}`}
      </dd>
      {d && d.inputs.length > 0 && (
        <>
          <dt>inputs</dt>
          <dd>
            {d.inputs
              .map((i) => `${i.label} (${i.type}${i.required ? ', required' : ''})`)
              .join(' · ')}
          </dd>
        </>
      )}
      {d && (
        <>
          <dt>result</dt>
          <dd>
            {d.result === 'json'
              ? `one JSON object${d.schema ? `, checked against ${d.schema.split('/').pop()}` : ''}`
              : 'a plain session'}
          </dd>
        </>
      )}
      {skill.problem && (
        <>
          <dt>note</dt>
          <dd className="act-problem">{skill.problem}</dd>
        </>
      )}
      <dt>today</dt>
      <dd>
        type <code className="act-cmd">{skillCommand(skill)}</code> in any Claude session
      </dd>
    </>
  );
}

type DocState =
  { status: 'loading' } | { status: 'ok'; body: string } | { status: 'error'; error: string };

/** The skill's SKILL.md, read from signald on open (bodies don't ride the snapshot). */
function SkillPeek({ skill }: { skill: Skill }) {
  const [doc, setDoc] = useState<{ id: string; state: DocState } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const settle = (state: DocState) => setDoc({ id: skill.id, state });
    signalFetch(skillDocPath(skill.id), { signal: abort.signal })
      .then(async (res) => {
        if (res.ok) settle({ status: 'ok', body: ((await res.json()) as SkillDoc).body });
        else settle({ status: 'error', error: `signald answered ${res.status}` });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) settle({ status: 'error', error: err.message });
      });
    return () => abort.abort();
  }, [skill.id]);
  const state: DocState = doc?.id === skill.id ? doc.state : { status: 'loading' };
  const gist = skillGist(skill, 400);

  return (
    <details className="act-peek">
      <summary>
        <span className="label">SKILL.md</span> {gist}
      </summary>
      {state.status === 'ok' ? (
        <div className="act-peek-body">
          <Markdown source={state.body} />
        </div>
      ) : (
        <p className="label">{state.status === 'loading' ? 'reading…' : state.error}</p>
      )}
    </details>
  );
}

/** The Sessions tab's last cell until #23: where Attach, Stop and Remove will be. */
export function SessionActionsPlaceholder({ session }: { session: Session; projectId: string }) {
  return (
    <span
      className="act-session-soon label"
      title={`Attach, Stop and Remove for ${session.name || session.sessionId} arrive with #23`}
    >
      #23
    </span>
  );
}
