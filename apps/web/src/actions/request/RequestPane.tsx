import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import {
  REQUEST_WORK_INSTALL_PATH,
  REQUEST_WORK_STATUS_PATH,
  isRunLive,
  requestWorkSkill,
  type RequestPaneKind,
  type RequestWorkInstalled,
  type RequestWorkStatus,
  type Run,
  type Skill,
  type SkillInput,
} from '@signal/shared';
import { useSignal } from '../../store/signal';
import { signalFetch } from '../../token';
import { Pane } from '../../ui/Pane';
import { Button } from '../../ui/primitives';
import { ImagesField, TextField } from '../runs/InputFields';
import { RunFailure } from '../runs/SkillRunSlot';
import { runTime, useSkillRunStore } from '../runs/skillRun';
import { ProposalPanel } from '../runs/proposal/ProposalPanel';
import { EMPTY_DRAFT, paneRun, pastRuns, useRequestStore, type RequestDraft } from './request';
import '../runs/runs.css';
import './request.css';

const PLACEHOLDER = 'What should change? A feature, a bug, an idea; as rough as you like.';

const KINDS: { value: RequestPaneKind; label: string }[] = [
  { value: 'decide', label: 'Let the agent decide' },
  { value: 'feature', label: 'Feature' },
  { value: 'bug', label: 'Bug' },
];

/** The text input as the skill declares it, or a stand-in while the skill isn't installed. */
const TEXT_INPUT: SkillInput = { name: 'request', label: 'Request', type: 'text', required: true };
const IMAGES_INPUT: SkillInput = {
  name: 'images',
  label: 'Screenshots',
  type: 'images',
  required: false,
};

/**
 * Request Work (#107): a calm place inside a project to say what you want, the moment you
 * think of it. Mounted once at the app's root, beside the skill-run slot; it opens from the
 * project shell's "Request work…" button, `R`, the command bar and the run tray.
 */
export function RequestSlot() {
  const open = useRequestStore((s) => s.open);
  if (!open) return null;
  return <RequestPane key={open.projectId} projectId={open.projectId} />;
}

function RequestPane({ projectId }: { projectId: string }) {
  const { drafts, error, busy, close, edit, submit } = useRequestStore();
  const draft = drafts[projectId] ?? EMPTY_DRAFT;
  const project = useSignal((s) => s.state.projects[projectId]);
  const skills = useSignal((s) => s.state.skills);
  const runs = useSignal((s) => s.state.runs);
  const skill = requestWorkSkill(skills, projectId);
  const run = paneRun(runs, skill?.id ?? null, projectId, draft);
  const name = project?.name ?? projectId;
  const status = useStatus(projectId, skill !== null);
  const [uploading, setUploading] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);

  // A run that came back done was the draft's submission: the field is clear for the next one.
  // A failed one keeps every word (#107).
  const doneRun = run?.status === 'done' && run.id === draft.runId ? run.id : null;
  useEffect(() => {
    if (doneRun && (draft.text || draft.images.length > 0))
      edit(projectId, { text: '', images: [], kind: 'decide' });
  }, [doneRun]); // eslint-disable-line react-hooks/exhaustive-deps

  // Shown finished is read: the tray lets it go (#98).
  const markSeen = useSkillRunStore((s) => s.markSeen);
  const finished = run && !isRunLive(run) ? run.id : null;
  useEffect(() => {
    if (finished) markSeen(finished);
  }, [finished, markSeen]);

  useEffect(() => {
    const field = dialog.current?.querySelector<HTMLElement>('#request-text');
    (field ?? dialog.current)?.focus();
  }, [run?.id]);

  const blocked = !skill
    ? 'the request-work skill isn’t installed'
    : status.value?.gh === 'signed-out' || status.value?.gh === 'missing'
      ? 'gh isn’t signed in'
      : null;
  const canSend = !run && !blocked && !busy && !uploading && draft.text.trim().length > 0;
  const send = () => {
    if (canSend && skill) void submit(projectId, skill);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  };
  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };

  const live = run !== null && isRunLive(run);
  const title = !run
    ? `Request work in ${name}`
    : live
      ? `Reading ${name}…`
      : run.status === 'done'
        ? `A proposal for ${name}`
        : 'The request didn’t come back';

  return (
    <div
      className="act-launch run-overlay req-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="req-title"
      tabIndex={-1}
      ref={dialog}
      onKeyDown={onKey}
      onClick={backdrop}
    >
      <Pane
        title="Request work"
        meta={`${name}${skill ? ` · /${skill.name}` : ''}`}
        className="act-launch-pane req-pane"
      >
        <div className="act-launch-head">
          <h2 id="req-title" className="act-launch-title req-title">
            {title}
          </h2>
          <Button
            variant="ghost"
            onClick={close}
            title={live ? 'It keeps going; the corner says when it’s ready' : 'Your draft is kept'}
          >
            {live ? 'keep running in background · esc' : 'close · esc'}
          </Button>
        </div>

        {!run && (
          <>
            <Readiness skill={skill} status={status.value} onInstalled={status.refresh} />
            <Compose
              key={draft.runId ?? 'new'}
              draft={draft}
              skill={skill}
              onEdit={(patch) => edit(projectId, patch)}
              onUploading={setUploading}
            />
            {error && (
              <p className="act-problem run-error" role="alert">
                Not started: {error}. Your draft is kept.
              </p>
            )}
            <div className="req-go">
              <span className="label req-saved">
                {draft.text ? 'draft kept here until it’s sent' : ''}
              </span>
              <Button type="button" onClick={send} disabled={!canSend} title={blocked ?? undefined}>
                {busy ? 'sending…' : uploading ? 'uploading…' : 'request'}
                <kbd className="req-kbd">ctrl ↵</kbd>
              </Button>
            </div>
          </>
        )}

        {run && live && <Running run={run} skill={skill} projectId={projectId} />}

        {run && run.status === 'done' && (
          <>
            {/* The proposal panel (#108): review, edit, file, or ask again. */}
            <ProposalPanel run={run} skill={skill} result={run.result} />
            <div className="req-go">
              <span className="label">took {runTime(run)}</span>
              <Button variant="ghost" onClick={() => edit(projectId, { runId: null })}>
                new request…
              </Button>
            </div>
          </>
        )}

        {run && !live && run.status !== 'done' && (
          <>
            <RunFailure run={run} skill={skill} />
            <div className="req-go">
              <span className="label">{draft.text ? 'your draft is kept' : ''}</span>
              <Button onClick={() => edit(projectId, { runId: null })}>edit and try again…</Button>
            </div>
          </>
        )}
      </Pane>
    </div>
  );
}

/** The one field, the pictures, and the kind: nothing else is asked. */
function Compose({
  draft,
  skill,
  onEdit,
  onUploading,
}: {
  draft: RequestDraft;
  skill: Skill | null;
  onEdit: (patch: Partial<RequestDraft>) => void;
  onUploading: (busy: boolean) => void;
}) {
  const inputs = skill?.dashboard?.inputs ?? [];
  const text = inputs.find((i) => i.type === 'text') ?? TEXT_INPUT;
  const images = inputs.find((i) => i.type === 'images') ?? (skill ? null : IMAGES_INPUT);
  return (
    <div className="req-compose">
      <label htmlFor="request-text" className="req-sr">
        {PLACEHOLDER}
      </label>
      <div className="run-field-text req-field">
        <TextField
          id="request-text"
          input={text}
          value={draft.text}
          placeholder={PLACEHOLDER}
          onChange={(v) => onEdit({ text: v })}
        />
      </div>
      {images && (
        <ImagesField
          id="request-images"
          input={images}
          takesPaste
          initial={draft.images}
          onChange={() => {}}
          onKept={(kept) => onEdit({ images: kept })}
          onBusy={onUploading}
        />
      )}
      <fieldset className="req-kind">
        <legend className="label">kind</legend>
        {KINDS.map((k) => (
          <label
            key={k.value}
            className="req-kind-opt"
            data-on={draft.kind === k.value || undefined}
          >
            <input
              type="radio"
              name="request-kind"
              value={k.value}
              checked={draft.kind === k.value}
              onChange={() => onEdit({ kind: k.value })}
            />
            {k.label}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/** While it reads: the request as sent, a live trace, and how long it's been. */
function Running({ run, skill, projectId }: { run: Run; skill: Skill | null; projectId: string }) {
  const runs = useSignal((s) => s.state.runs);
  const sent = useRequestStore((s) => s.drafts[projectId]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const last = skill ? pastRuns(runs, skill.id, projectId)[0] : undefined;
  const mine = sent?.runId === run.id ? sent : null;
  return (
    <div className="req-running" aria-live="polite">
      {mine?.text && <blockquote className="req-quote">{mine.text}</blockquote>}
      {mine && mine.images.length > 0 && (
        <ul className="req-quote-shots" aria-label="Screenshots sent">
          {mine.images.map((i) =>
            i.thumb ? (
              <li key={i.id}>
                <img src={i.thumb} alt={i.name} />
              </li>
            ) : null,
          )}
        </ul>
      )}
      <p className="trace req-trace" data-live="true">
        <span className="trace-issue">agent</span>
        <span className="trace-line" aria-hidden="true" />
        <span className="trace-text">
          reading the project · <b>{runTime(run, now)}</b>
        </span>
      </p>
      <p className="label req-note">
        {last ? `the last one here took ${runTime(last)}. ` : ''}
        close this and carry on; the corner says when the proposal is ready.
      </p>
    </div>
  );
}

/**
 * What stands between you and a run: the skill not installed (Signal can install its own
 * copy), or `gh` not signed in. Writing is never blocked; only sending is.
 */
export function Readiness({
  skill,
  status,
  onInstalled,
}: {
  skill: Skill | null;
  status: RequestWorkStatus | null;
  onInstalled: () => void;
}) {
  const [installing, setInstalling] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const install = async (update = false) => {
    setInstalling(true);
    setSaid(null);
    try {
      const res = await signalFetch(REQUEST_WORK_INSTALL_PATH, {
        method: 'POST',
        ...(update
          ? { headers: { 'content-type': 'application/json' }, body: '{"update":true}' }
          : {}),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<RequestWorkInstalled> & {
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? `signald said ${res.status}`);
      setSaid(
        update
          ? `updated ${body.path}; the old copy is kept at ${body.keptAt}`
          : `installed to ${body.path}; it appears here in a moment`,
      );
      onInstalled();
    } catch (e) {
      setSaid(e instanceof Error ? e.message : String(e));
    } finally {
      setInstalling(false);
    }
  };

  if (!skill)
    return (
      <div className="req-ready" role="status">
        <p>
          <b>The request-work skill isn’t installed.</b> It reads your request against the project
          and proposes tickets.{' '}
          {status?.installable
            ? 'Signal carries a copy in skills/request-work.'
            : 'Copy skills/request-work from chrischaps/Dashboard into ~/.claude/skills.'}
        </p>
        {status?.installable && (
          <Button variant="ghost" onClick={() => void install(false)} disabled={installing}>
            {installing ? 'installing…' : 'install to ~/.claude/skills'}
          </Button>
        )}
        {said && <p className="label">{said}</p>}
      </div>
    );
  if (status && status.gh !== 'ok')
    return (
      <div className="req-ready" role="status">
        <p>
          <b>{status.gh === 'missing' ? 'There’s no gh here.' : 'gh isn’t signed in.'}</b> The agent
          reads this project’s issues through it.{' '}
          {status.gh === 'missing' ? (
            <>
              Install the GitHub CLI, then run <code className="act-cmd">gh auth login</code>.
            </>
          ) : (
            <>
              Run <code className="act-cmd">gh auth login</code>, then open this again.
            </>
          )}
        </p>
        {status.ghSaid && <p className="label">gh said: {status.ghSaid}</p>}
      </div>
    );
  // #101: this project runs the global copy, and it's older than Signal's. Sending still works,
  // as that older Request Work did; the update is offered, never forced.
  if (skill.source === 'global' && status?.installed === 'behind')
    return (
      <div className="req-ready req-behind" role="status">
        <p>
          <b>The installed request-work skill is behind Signal’s.</b> This project runs the copy in
          ~/.claude/skills, and{' '}
          {status.behind.length === 1 ? 'one file differs' : `${status.behind.length} files differ`}{' '}
          ({status.behind.slice(0, 3).join(', ')}
          {status.behind.length > 3 ? ', …' : ''}), so it proposes and files as an older Request
          Work did.
        </p>
        <Button variant="ghost" onClick={() => void install(true)} disabled={installing}>
          {installing ? 'updating…' : 'update from Signal’s copy'}
        </Button>
        {said && <p className="label">{said}</p>}
      </div>
    );
  return said ? (
    <p className="label req-note" role="status">
      {said}
    </p>
  ) : null;
}

/** `GET /api/request-work/status`, asked each time the pane opens and after an install. */
function useStatus(projectId: string, hasSkill: boolean) {
  const [value, setValue] = useState<RequestWorkStatus | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let live = true;
    signalFetch(`${REQUEST_WORK_STATUS_PATH}?projectId=${encodeURIComponent(projectId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<RequestWorkStatus>) : null))
      .then((s) => live && setValue(s))
      .catch(() => live && setValue(null));
    return () => {
      live = false;
    };
  }, [projectId, hasSkill, asked]);
  return { value, refresh: () => setAsked((n) => n + 1) };
}
