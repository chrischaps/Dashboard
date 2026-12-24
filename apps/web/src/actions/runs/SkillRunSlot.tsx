import { createElement, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, MouseEvent } from 'react';
import {
  isRunLive,
  isSkillRunDenied,
  isSkillRunInvalid,
  runError,
  skillCommand,
  skillLabel,
  type Run,
  type Skill,
  type SkillInput,
  type SkillInputValue,
  type SkillRunDenied,
} from '@signal/shared';
import { ImagesField, TextField } from './InputFields';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { Button } from '../../ui/primitives';
import { JsonPanel } from '../JsonPanel';
import { skillPanelFor } from '../seams';
import { SkillCopyNote, useSkillCopy } from '../skills/InstallSkill';
import { openSkillRun, runTime, runsOf, trayOf, useSkillRunStore } from './skillRun';
import { FullRunOf } from './ResultPending';
import './runs.css';

type Values = Record<string, SkillInputValue>;

const MODELS = [
  { value: '', label: 'default model' },
  { value: 'haiku', label: 'haiku' },
  { value: 'sonnet', label: 'sonnet' },
  { value: 'opus', label: 'opus' },
];

/**
 * A skill with a JSON result, run from the dock or the command bar (#26): its inputs as a form
 * (straight to the run when it has none), then the run as it goes, then its answer in the
 * panel registered for it (`skillPanelFor`, `JsonPanel` when there's none). An answer that
 * broke its schema is shown as invalid, with the reasons, next to what came back.
 *
 * A skill Signal carries runs its installed copy, which a merged fix doesn't reach (#205). When
 * that copy is behind, the overlay says so with the update beside it (#316): before a run, which
 * then waits for a press even when there's nothing to fill in, and on a run that failed. A run
 * that is done has its panel to say it.
 * Mounted once at the app's root, beside the launch slot.
 */
export function SkillRunSlot() {
  const open = useSkillRunStore((s) => s.open);
  const skill = useSignal((s) => (open ? s.state.skills[open.skillId] : undefined));
  if (!open) return <RunTray />;
  return <SkillRunDialog key={open.skillId} skill={skill ?? null} />;
}

/**
 * While the overlay is shut (#98): a pill in the corner for each skill still running, and for
 * each answer that came back while you were elsewhere. A click opens it; × puts an answer away.
 */
function RunTray() {
  const runs = useSignal((s) => s.state.runs);
  const skills = useSignal((s) => s.state.skills);
  const seen = useSkillRunStore((s) => s.seen);
  const markSeen = useSkillRunStore((s) => s.markSeen);
  const tray = trayOf(runs, seen);
  const live = tray.some((t) => t.mark === 'running');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  if (tray.length === 0) return null;
  return (
    <ul className="run-tray" aria-label="Skill runs" aria-live="polite">
      {tray.map(({ mark, run }) => {
        const skill = run.skillId ? skills[run.skillId] : undefined;
        const name = skill ? skillLabel(skill) : (run.skillId ?? 'skill');
        const said =
          mark === 'running'
            ? `running · ${runTime(run, now)}`
            : mark === 'ready'
              ? `ready · took ${runTime(run)}`
              : 'failed';
        return (
          <li key={run.id} className="run-tray-item" data-mark={mark}>
            <button
              type="button"
              className="run-tray-open"
              title={mark === 'running' ? 'Watch it run' : 'Open the answer'}
              onClick={() =>
                openSkillRun({ skillId: run.skillId!, projectId: run.projectId, runId: run.id })
              }
            >
              <span className="run-dot" aria-hidden="true" />
              <b>{name}</b> <span className="label">{said}</span>
            </button>
            {mark !== 'running' && (
              <button
                type="button"
                className="run-tray-x"
                aria-label={`Put away ${name}'s answer`}
                onClick={() => markSeen(run.id)}
              >
                ×
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function SkillRunDialog({ skill }: { skill: Skill | null }) {
  const { open, error, busy, close, start, keepDraft } = useSkillRunStore();
  const allRuns = useSignal((s) => s.state.runs);
  const runs = open ? runsOf(allRuns, open.skillId) : [];
  const run = open?.runId ? (runs.find((r) => r.id === open.runId) ?? null) : null;
  // A hidden input is a panel's to send (#108), never asked for here.
  const inputs = (skill?.dashboard?.inputs ?? []).filter((i) => !i.hidden);
  // What you typed outlives the dialog (#195): a failed run says it's kept, so it is.
  const [values, setValues] = useState<Values>(
    () => (open && useSkillRunStore.getState().drafts[open.skillId]) || defaults(inputs),
  );
  const skillId = open?.skillId;
  useEffect(() => {
    if (skillId) keepDraft(skillId, values);
  }, [skillId, values, keepDraft]);
  const [model, setModel] = useState('');
  // Images still uploading, by input (#104): the run waits for them.
  const [uploading, setUploading] = useState<Record<string, boolean>>({});
  const waiting = Object.values(uploading).some(Boolean);
  const firstImages = inputs.find((i) => i.type === 'images')?.name;
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);

  const failed = !!run && !isRunLive(run) && run.status !== 'done';
  const copy = useSkillCopy(skill, open?.runId ? failed : true);
  // Once behind, it waits for a press, even after the update: that press was for the update.
  const [held, setHeld] = useState(false);
  if (copy.behind && !open?.runId && !held) setHeld(true);

  const go = () => {
    if (!open || !skill || busy || waiting) return;
    void start({
      skillId: skill.id,
      projectId: open.projectId,
      inputs: values,
      model: model || undefined,
    });
  };

  // No inputs to ask for: a click on the skill is the run, unless its copy is behind (#316).
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !open || open.runId || !skill || inputs.length > 0) return;
    if (copy.pending || held) return;
    asked.current = true;
    go();
  });

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    go();
  };
  const show = (runId: string | null) => {
    if (!open) return;
    asked.current = true;
    useSkillRunStore.setState({ open: { ...open, runId }, error: null });
  };

  const title = skill ? skillLabel(skill) : (open?.skillId ?? 'Skill');
  const showForm = !run && inputs.length > 0;
  const waits = held && !open?.runId && !showForm && !busy;
  const againLabel = inputs.length > 0 ? 'change inputs…' : 'run again';

  return (
    <div
      className="act-launch run-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="run-title"
      tabIndex={-1}
      ref={dialog}
      onKeyDown={onKey}
      onClick={backdrop}
    >
      <Pane
        title="Skill"
        meta={skill ? `${skillCommand(skill)} · answer as a panel` : 'not in the registry'}
        className="act-launch-pane run-pane"
      >
        <div className="act-launch-head">
          <h2 id="run-title" className="act-launch-title">
            {title}
          </h2>
          <Button
            variant="ghost"
            onClick={close}
            title={
              run && isRunLive(run)
                ? 'It keeps running; the corner says when it’s ready'
                : undefined
            }
          >
            <span>
              {run && isRunLive(run) ? 'keep running in background' : 'close'}
              <span className="key-hint"> · esc</span>
            </span>
          </Button>
        </div>

        {!skill && <p className="act-problem">This skill is no longer in the registry.</p>}

        {!open?.runId && <SkillCopyNote copy={copy} />}

        {skill && showForm && (
          <form className="run-form" onSubmit={submit}>
            {inputs.map((input) => (
              <Field
                key={input.name}
                input={input}
                value={values[input.name]}
                takesPaste={input.name === firstImages}
                onChange={(v) => setValues((old) => ({ ...old, [input.name]: v }))}
                onBusy={(b) => setUploading((old) => ({ ...old, [input.name]: b }))}
              />
            ))}
            <div className="run-form-go">
              <ModelPick value={model} onChange={setModel} />
              <Button type="submit" disabled={busy || waiting}>
                {busy ? 'starting…' : waiting ? 'uploading…' : `run ${skillCommand(skill)}`}
              </Button>
            </div>
          </form>
        )}

        {error && <p className="act-problem run-error">Not started: {error}</p>}
        {!run && !showForm && !error && !waits && (
          <p className="run-status label">
            {copy.pending ? 'checking the installed copy…' : 'starting…'}
          </p>
        )}
        {skill && waits && (
          <div className="run-again">
            <ModelPick value={model} onChange={setModel} />
            <Button variant={copy.behind ? 'ghost' : undefined} onClick={go}>
              {copy.behind ? 'run the installed copy anyway' : `run ${skillCommand(skill)}`}
            </Button>
          </div>
        )}

        {run && <RunView run={run} skill={skill} again={againLabel} />}
        {failed && <SkillCopyNote copy={copy} />}

        {skill && run && !isRunLive(run) && (
          <div className="run-again">
            {inputs.length === 0 && <ModelPick value={model} onChange={setModel} />}
            <Button
              variant="ghost"
              onClick={() => (inputs.length > 0 ? show(null) : go())}
              disabled={busy}
            >
              {againLabel}
            </Button>
          </div>
        )}

        {runs.length > 1 && (
          <nav className="run-history" aria-label="Earlier runs">
            <span className="label">runs</span>
            {runs.slice(0, 8).map((r) => (
              <button
                key={r.id}
                type="button"
                className="run-chip"
                data-status={r.status}
                aria-current={r.id === run?.id || undefined}
                title={new Date(r.startedAt).toLocaleString()}
                onClick={() => show(r.id)}
              >
                {r.status} · {runTime(r)}
              </button>
            ))}
          </nav>
        )}
      </Pane>
    </div>
  );
}

/** One run: live, done (the skill's panel), or failed (invalid with why, or the error). */
function RunView({ run, skill, again }: { run: Run; skill: Skill | null; again: string }) {
  const live = isRunLive(run);
  const markSeen = useSkillRunStore((s) => s.markSeen);
  // The last name the registry gave: updating a skill moves its folder aside for a moment
  // (#205), and a panel that fell back to JSON then would lose what it was showing.
  const [name, setName] = useState(skill?.name ?? null);
  if (skill && skill.name !== name) setName(skill.name);
  // Shown finished is read: it won't wait in the tray or reopen on the next click (#98).
  useEffect(() => {
    if (!live) markSeen(run.id);
  }, [live, run.id, markSeen]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [live]);

  const head = (
    <p className="run-status label" data-status={run.status}>
      <span className="run-dot" aria-hidden="true" />
      {run.status} · {runTime(run, now)}
      {modelOf(run) && ` · ${modelOf(run)}`}
    </p>
  );
  if (live)
    return (
      <div className="run-view" aria-live="polite">
        {head}
      </div>
    );

  return (
    <div className="run-view">
      {head}
      {/* A big result isn't in the snapshot (#308): it's read when the run is shown. */}
      <FullRunOf run={run}>
        {(run) =>
          run.status === 'done' ? (
            // The registry hands back a component; it's a lookup, not one made here.
            createElement(skillPanelFor(name), { run, skill, result: run.result })
          ) : (
            <RunFailure run={run} skill={skill} again={again} />
          )
        }
      </FullRunOf>
    </div>
  );
}

/**
 * Why a run failed: the tool calls claude denied (#90), the schema problems with what came
 * back, or the error alone. `again` names the button beside it that tries again, so a denial
 * can say which one to press (#195).
 */
export function RunFailure({
  run,
  skill,
  again,
}: {
  run: Run;
  skill: Skill | null;
  again?: string;
}) {
  const invalid = isSkillRunInvalid(run.result) ? run.result : null;
  const denied = isSkillRunDenied(run.result) ? run.result : null;
  if (denied) return <RunDenied denied={denied} skill={skill} again={again} />;
  return (
    <>
      <div className="run-invalid" role="alert">
        <p className="run-invalid-title">
          {invalid ? 'Invalid result' : 'Failed'} · <span>{runError(run)}</span>
        </p>
        {invalid && (
          <ul className="run-problems">
            {invalid.problems.map((p) => (
              <li key={p}>
                <code>{p.split(':')[0]}</code>
                {p.slice(p.indexOf(':'))}
              </li>
            ))}
          </ul>
        )}
      </div>
      {invalid && <JsonPanel run={run} skill={skill} result={invalid.value} />}
    </>
  );
}

/**
 * A run stopped because the agent tried something its skill doesn't allow (#195): said for the
 * person who ran it (what was refused, that nothing they wrote is lost, what to do), with the
 * `allowed-tools` detail folded away for the skill's author. Written here from the denials, not
 * from the stored error, so runs from before #195 read the same way.
 */
function RunDenied({
  denied,
  skill,
  again,
}: {
  denied: SkillRunDenied;
  skill: Skill | null;
  again?: string;
}) {
  const one = denied.denials.length === 1;
  const name = skill ? skillCommand(skill) : 'the skill';
  const wrote = (skill?.dashboard?.inputs ?? []).length > 0;
  return (
    <div className="run-invalid run-denied" role="alert">
      <p className="run-invalid-title">
        Stopped · <span>the agent tried to do something this skill isn’t allowed to</span>
      </p>
      <p className="run-denied-lead">{one ? 'What it tried:' : 'What it tried, in order:'}</p>
      <ul className="run-problems run-denials">
        {denied.denials.map((d, i) => (
          <li key={i}>
            <code>{d.tool}</code> <code className="run-denied-input">{d.input}</code>
          </li>
        ))}
      </ul>
      {denied.said && (
        <p className="run-said">
          <span className="run-said-who">It said: </span>
          {denied.said}
        </p>
      )}
      <p className="run-denied-next">
        {wrote && 'Nothing you wrote is lost. '}
        {again ? (
          <>
            Press <b>{again}</b> to run it again
          </>
        ) : (
          'Run it again'
        )}
        : the agent may find a way it’s allowed to take. If it stops here again, the skill needs a
        fix, not you: report {name}, with the {one ? 'command' : 'commands'} above.
      </p>
      <details className="run-denied-author">
        <summary>for the skill’s author</summary>
        <p>
          A skill run has nobody to approve a permission prompt, so{' '}
          {one ? 'this call was' : 'these calls were'} denied. To let {name} make{' '}
          {one ? 'it' : 'them'}, add {one ? 'the tool' : 'the tools'} to <code>allowed-tools</code>{' '}
          in <code>{skill?.path ?? 'its SKILL.md'}</code>.
        </p>
      </details>
    </div>
  );
}

function Field({
  input,
  value,
  takesPaste,
  onChange,
  onBusy,
}: {
  input: SkillInput;
  value: SkillInputValue | undefined;
  takesPaste: boolean;
  onChange: (v: SkillInputValue) => void;
  onBusy: (busy: boolean) => void;
}) {
  const id = `run-in-${input.name}`;
  const label = (
    <label htmlFor={id} className="label">
      {input.label}
      {input.required && <span aria-hidden="true"> *</span>}
    </label>
  );
  if (input.type === 'text')
    return (
      <div className="run-field run-field-text">
        {label}
        <TextField
          id={id}
          input={input}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
        />
      </div>
    );
  if (input.type === 'images')
    return (
      <div className="run-field">
        {label}
        <ImagesField
          id={id}
          input={input}
          takesPaste={takesPaste}
          onChange={onChange}
          onBusy={onBusy}
        />
      </div>
    );
  if (input.type === 'boolean')
    return (
      <div className="run-field run-field-check">
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </div>
    );
  if (input.type === 'choice')
    return (
      <div className="run-field">
        {label}
        <select
          id={id}
          value={String(value ?? '')}
          required={input.required}
          onChange={(e) => onChange(e.target.value)}
        >
          {!input.required && <option value="">—</option>}
          {(input.options ?? []).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      </div>
    );
  const numeric = input.type === 'number' || input.type === 'issue';
  return (
    <div className="run-field">
      {label}
      <input
        id={id}
        type={numeric ? 'number' : 'text'}
        min={input.type === 'issue' ? 1 : undefined}
        required={input.required}
        value={value === undefined ? '' : String(value)}
        placeholder={input.type === 'issue' ? '#' : undefined}
        onChange={(e) => onChange(numeric ? Number(e.target.value) : e.target.value)}
      />
    </div>
  );
}

function ModelPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select
      className="run-model"
      aria-label="Model"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {MODELS.map((m) => (
        <option key={m.value} value={m.value}>
          {m.label}
        </option>
      ))}
    </select>
  );
}

function defaults(inputs: SkillInput[]): Values {
  const out: Values = {};
  for (const i of inputs) if (i.default !== undefined) out[i.name] = i.default;
  return out;
}

/** The `--model` a run was started with, from its args. */
function modelOf(run: Run): string | null {
  const i = run.args.indexOf('--model');
  return i >= 0 ? (run.args[i + 1] ?? null) : null;
}
