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
} from '@signal/shared';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { Button } from '../../ui/primitives';
import { JsonPanel } from '../JsonPanel';
import { skillPanelFor } from '../seams';
import { runTime, runsOf, useSkillRunStore } from './skillRun';
import './runs.css';

type Values = Record<string, string | number | boolean>;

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
 * Mounted once at the app's root, beside the launch slot.
 */
export function SkillRunSlot() {
  const open = useSkillRunStore((s) => s.open);
  const skill = useSignal((s) => (open ? s.state.skills[open.skillId] : undefined));
  if (!open) return null;
  return <SkillRunDialog key={open.skillId} skill={skill ?? null} />;
}

function SkillRunDialog({ skill }: { skill: Skill | null }) {
  const { open, error, busy, close, start } = useSkillRunStore();
  const allRuns = useSignal((s) => s.state.runs);
  const runs = open ? runsOf(allRuns, open.skillId) : [];
  const run = open?.runId ? (runs.find((r) => r.id === open.runId) ?? null) : null;
  const inputs = skill?.dashboard?.inputs ?? [];
  const [values, setValues] = useState<Values>(() => defaults(inputs));
  const [model, setModel] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);

  const go = () => {
    if (!open || !skill || busy) return;
    void start({
      skillId: skill.id,
      projectId: open.projectId,
      inputs: values,
      model: model || undefined,
    });
  };

  // No inputs to ask for: a click on the skill is the run.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || !open || open.runId || !skill || inputs.length > 0) return;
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
          <Button variant="ghost" onClick={close}>
            close · esc
          </Button>
        </div>

        {!skill && <p className="act-problem">This skill is no longer in the registry.</p>}

        {skill && showForm && (
          <form className="run-form" onSubmit={submit}>
            {inputs.map((input) => (
              <Field
                key={input.name}
                input={input}
                value={values[input.name]}
                onChange={(v) => setValues((old) => ({ ...old, [input.name]: v }))}
              />
            ))}
            <div className="run-form-go">
              <ModelPick value={model} onChange={setModel} />
              <Button type="submit" disabled={busy}>
                {busy ? 'starting…' : `run ${skillCommand(skill)}`}
              </Button>
            </div>
          </form>
        )}

        {error && <p className="act-problem run-error">Not started: {error}</p>}
        {!run && !showForm && !error && <p className="run-status label">starting…</p>}

        {run && <RunView run={run} skill={skill} />}

        {skill && run && !isRunLive(run) && (
          <div className="run-again">
            {inputs.length === 0 && <ModelPick value={model} onChange={setModel} />}
            <Button
              variant="ghost"
              onClick={() => (inputs.length > 0 ? show(null) : go())}
              disabled={busy}
            >
              {inputs.length > 0 ? 'change inputs…' : 'run again'}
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
function RunView({ run, skill }: { run: Run; skill: Skill | null }) {
  const live = isRunLive(run);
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

  if (run.status === 'done') {
    return (
      <div className="run-view">
        {head}
        {/* The registry hands back a component; it's a lookup, not one made here. */}
        {createElement(skillPanelFor(skill?.name ?? null), { run, skill, result: run.result })}
      </div>
    );
  }

  return (
    <div className="run-view">
      {head}
      <RunFailure run={run} skill={skill} />
    </div>
  );
}

/**
 * Why a run failed: the tool calls claude denied (#90), the schema problems with what came
 * back, or the error alone.
 */
export function RunFailure({ run, skill }: { run: Run; skill: Skill | null }) {
  const invalid = isSkillRunInvalid(run.result) ? run.result : null;
  const denied = isSkillRunDenied(run.result) ? run.result : null;
  return (
    <>
      <div className="run-invalid" role="alert">
        <p className="run-invalid-title">
          {denied ? 'Tools denied' : invalid ? 'Invalid result' : 'Failed'} ·{' '}
          <span>{runError(run)}</span>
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
        {denied && (
          <ul className="run-problems run-denials">
            {denied.denials.map((d, i) => (
              <li key={i}>
                <code>{d.tool}</code> <code className="run-denied-input">{d.input}</code>
              </li>
            ))}
          </ul>
        )}
        {denied?.said && <p className="run-said">{denied.said}</p>}
      </div>
      {invalid && <JsonPanel run={run} skill={skill} result={invalid.value} />}
    </>
  );
}

function Field({
  input,
  value,
  onChange,
}: {
  input: SkillInput;
  value: string | number | boolean | undefined;
  onChange: (v: string | number | boolean) => void;
}) {
  const id = `run-in-${input.name}`;
  const label = (
    <label htmlFor={id} className="label">
      {input.label}
      {input.required && <span aria-hidden="true"> *</span>}
    </label>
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
