import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, MouseEvent } from 'react';
import {
  LAUNCH_EPIC_PATH,
  LAUNCH_MODELS,
  LAUNCH_MODES,
  LAUNCH_PATH,
  LAUNCH_TARGETS_PATH,
  closeOutSkill,
  closeOutText,
  cycleText,
  dockedSkills,
  epicBaseText,
  epicGraph,
  queuedText,
  skillCommand,
  skillDocPath,
  skillLabel,
  type EpicRunAnswer,
  type EpicRunBody,
  type LaunchAnswer,
  type LaunchBody,
  type LaunchOutcome,
  type LaunchTargetInfo,
  type Skill,
  type SkillDoc,
} from '@signal/shared';
import { Markdown } from '../../routes/project/focus/Markdown';
import { useSelectionStore } from '../../routes/project/issues/selection';
import { useSignal } from '../../store/signal';
import { signalFetch } from '../../token';
import { Pane } from '../../ui/Pane';
import { Button } from '../../ui/primitives';
import type { LaunchRequest } from '../launch';
import { skillGist, skillOrigin } from '../skills/model';
import { cancelQueued, placeIn, useRefusedMove, useSlots } from './budget';
import { leavesBehind, useSetup } from '../setup/setup';
import { liveEpicRun, liveEpicText } from '../../routes/field/epicRuns';
import { CancelEpicRun } from './CancelEpicRun';
import { QueueMoves } from './QueueMoves';
import { EpicGraph, EpicLegend } from './EpicGraph';
import {
  epicBlocker,
  epicPlanText,
  launchBlocker,
  layoutEpic,
  runningIssues,
  parseIssueList,
  previewSessions,
  slotsLine,
  stageOf,
  trustHint,
  useLaunchPrefs,
  type Stage,
} from './model';
import './launch.css';

const FROM: Record<LaunchRequest['from'], string> = {
  issues: 'the Issues tab',
  focus: 'Issue focus',
  dock: 'the skills dock',
  command: 'the command bar',
  field: 'the Working pane',
};

/** claude --cloud takes neither --model nor --permission-mode (#21 §6): the cloud picks. */
const CLOUD_HINT = 'not passed to the cloud, which picks its own';

const MODE_HINT: Record<LaunchBody['mode'], string> = {
  auto: 'claude decides what needs asking',
  acceptEdits: 'edits go ahead, commands ask',
  dontAsk: 'only what settings allow; nothing waits on you',
};

/** An epic runs each sub-issue in a new worktree (`checkEpicBody`, #165). */
const EPIC_HINT = 'an epic runs each sub-issue in its own new worktree';

/**
 * The launch form (#22, DESIGN.md §8): issues, skill, brief, model, where, one session per issue,
 * and the Vault note + presentation toggle. It posts to signald, which runs one `claude --bg` per
 * session, then follows each one here until it's on the Board: refused (claude's own words),
 * starting, linked to its session id, on the Board with the time it took.
 *
 * Opened on an epic (#166), it draws the sub-issues' dependency graph in place of the issue
 * picker, and Start posts the epic route (#165): the ready ones start through the queue, the
 * rest wait blocked until their blockers merge, and `/close-epic` waits behind them all.
 */
export function LaunchForm({ request, onClose }: { request: LaunchRequest; onClose: () => void }) {
  const projects = useSignal((s) => s.state.projects);
  const [projectId, setProjectId] = useState<string>(request.projectId ?? '');
  const [issues, setIssues] = useState<number[]>([...request.issues]);
  const [skillId, setSkillId] = useState<string | null>(request.skillId);
  const [brief, setBrief] = useState('');
  const [perIssue, setPerIssue] = useState(true);
  const prefs = useLaunchPrefs();
  // Null while no folder is set for either: there's nothing to ask an agent for.
  const leaves = leavesBehind(useSetup((s) => s.status));
  const [targets, setTargets] = useState<LaunchTargetInfo[] | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentLaunch | null>(null);

  const skills = useSignal((s) => s.state.skills);
  const issueState = useSignal((s) => s.state.issues);
  const skill = skillId ? (skills[skillId] ?? null) : null;
  const offered = useMemo(() => dockedSkills(skills, projectId || null), [skills, projectId]);
  const preview = useMemo(
    () =>
      projectId && request.epic === undefined
        ? previewSessions({ issues: issueState }, projectId, issues, perIssue, skill?.name ?? null)
        : [],
    [issueState, projectId, issues, perIssue, skill, request.epic],
  );

  // Run this epic (#166): its graph as the snapshot has it now, so a merge redraws it.
  const epicN = request.epic ?? null;
  const epicIssue = epicN === null ? undefined : issueState[`${projectId}#${epicN}`];
  const runs = useSignal((s) => s.state.runs);
  const running = useMemo(() => runningIssues(runs, projectId), [runs, projectId]);
  const graph = useMemo(
    () => (epicIssue?.subIssueLinks?.length ? epicGraph(epicIssue, issueState) : null),
    [epicIssue, issueState],
  );
  const layout = useMemo(() => (graph ? layoutEpic(graph, running) : null), [graph, running]);
  // signald runs an epic only while no run of it is live (#182): say so, and offer the cancel.
  const sessions = useSignal((s) => s.state.sessions);
  const live = useMemo(
    () =>
      epicN === null ? null : liveEpicRun({ runs, sessions, issues: issueState }, projectId, epicN),
    [runs, sessions, issueState, projectId, epicN],
  );
  // #200: where the run's PRs must merge. Only a merge into the default branch closes an issue.
  const defaultBranch = projects[projectId]?.defaultBranch ?? null;
  // `/close-epic n` where the project has that skill; elsewhere signald asks for it in words.
  const closeOut = epicN === null ? '' : closeOutText(epicN, closeOutSkill(skills, projectId));

  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.focus(), []);

  useEffect(() => {
    const abort = new AbortController();
    signalFetch(LAUNCH_TARGETS_PATH, { signal: abort.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`signald answered ${res.status}`);
        setTargets((await res.json()) as LaunchTargetInfo[]);
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setError(`Can't read the targets: ${err.message}`);
      });
    return () => abort.abort();
  }, []);

  // A remembered target that isn't offered here (no laptop configured) falls back to the first.
  // An epic runs only in new worktrees, whatever was remembered.
  const offeredTargets =
    epicN === null ? targets : (targets?.filter((t) => t.target === 'worktree') ?? null);
  const target =
    epicN !== null
      ? 'worktree'
      : targets && !targets.some((t) => t.target === prefs.target)
        ? (targets[0]?.target ?? prefs.target)
        : prefs.target;

  const body: LaunchBody = {
    projectId,
    issues,
    skillId,
    brief,
    model: prefs.model,
    mode: prefs.mode,
    target,
    perIssue,
    present: prefs.present,
  };
  const blocker =
    epicN === null
      ? launchBlocker(body)
      : live
        ? `#${epicN} is already running`
        : epicBlocker(epicIssue, graph, running);
  const cloud = target === 'cloud';
  const slots = useSlots();
  const startsNow = layout ? layout.nodes.filter((n) => n.look === 'ready').length : 0;
  const slotNote = slotsLine(
    slots,
    target,
    epicN === null ? Math.max(preview.length, 1) : Math.max(startsNow, 1),
  );

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (blocker || sending) return;
    setSending(true);
    setError(null);
    const at = performance.now();
    const epicBody: EpicRunBody | null =
      epicN === null
        ? null
        : {
            projectId,
            epic: epicN,
            skillId,
            brief,
            model: prefs.model,
            mode: prefs.mode,
            target: 'worktree',
            present: prefs.present,
          };
    try {
      const res = await signalFetch(epicBody ? LAUNCH_EPIC_PATH : LAUNCH_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(epicBody ?? body),
      });
      const answer = (await res.json()) as LaunchAnswer | EpicRunAnswer | { error: string };
      if (!res.ok || 'error' in answer) {
        setError('error' in answer ? answer.error : `signald answered ${res.status}`);
        return;
      }
      setSent({
        at,
        outcomes: answer.outcomes,
        alreadyRunning: 'alreadyRunning' in answer ? answer.alreadyRunning : [],
      });
      // Sessions are starting: the Issues tab's picks have been used.
      if (!epicBody && answer.outcomes.some((o) => o.ok))
        useSelectionStore.getState().clear(projectId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const onKey = (e: KeyboardEvent) => {
    // Keys pressed in the form are the form's: the Issues tab under it listens on window for
    // j, k and x, and the shell for Esc, which would close Issue focus or the project.
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !sent) {
      e.preventDefault();
      void submit();
    }
  };
  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  const count = preview.length;
  const title =
    epicN !== null
      ? sent
        ? `Running epic #${epicN}`
        : `Run epic #${epicN}`
      : sent
        ? count === 1
          ? 'Sent'
          : `Sent ${count}`
        : skill
          ? skillLabel(skill)
          : count > 1
            ? `Send ${count} agents`
            : 'Send an agent';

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
      <Pane
        title="Launch"
        meta={`from ${FROM[request.from]}`}
        className={epicN === null ? 'act-launch-pane' : 'act-launch-pane act-launch-epic'}
      >
        <div className="act-launch-head">
          <h2 id="act-launch-title" className="act-launch-title">
            {title}
          </h2>
          <Button variant="ghost" onClick={onClose}>
            <span>
              close<span className="key-hint"> · esc</span>
            </span>
          </Button>
        </div>

        {sent ? (
          <Sent sent={sent} onClose={onClose} />
        ) : (
          <form className="lf" onSubmit={(e) => void submit(e)}>
            {!request.projectId && (
              <Field label="project">
                <select
                  className="lf-input"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                >
                  <option value="">pick one…</option>
                  {Object.values(projects)
                    .filter((p) => !p.hidden)
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}

            {epicN === null ? (
              <Field label="issues">
                <IssuePicker
                  issues={issues}
                  titles={(n) => issueState[`${projectId}#${n}`]?.title}
                  onChange={setIssues}
                />
              </Field>
            ) : (
              <section className="lf-epic" aria-labelledby="lf-epic-title">
                <header className="lf-epic-head">
                  <h3 id="lf-epic-title" className="label">
                    #{epicN} {epicIssue?.title ?? ''} · sub-issues
                  </h3>
                  {layout && <span className="lf-epic-plan">{epicPlanText(layout, closeOut)}</span>}
                </header>
                {/* #200: above the graph, so it's read before Start, however tall the graph. */}
                <p className="lf-epic-base">
                  <span className="label">lands on</span>
                  {defaultBranch && <code className="lf-epic-branch">{defaultBranch}</code>}
                  <span>{epicBaseText(defaultBranch)}</span>
                </p>
                {layout ? (
                  <>
                    <EpicGraph layout={layout} label={`Sub-issues of #${epicN}`} />
                    <EpicLegend />
                    {layout.external.length > 0 && (
                      <p className="lf-epic-outside">
                        <span className="label">outside the epic</span>{' '}
                        {layout.external
                          .map(
                            (x) =>
                              `${x.ref} ${x.state === 'unknown' ? 'never seen, so counted open' : x.state}`,
                          )
                          .join(' · ')}
                      </p>
                    )}
                  </>
                ) : null}
                <p className="lf-epic-terms">
                  Start launches only the ready ones, through the queue like any launch. Each of the
                  rest starts by itself once what it waits on merges, and <code>{closeOut}</code>{' '}
                  runs last, when every sub-issue is closed. <strong>Signal never merges:</strong>{' '}
                  only a merge you make lets the next one go.
                </p>
              </section>
            )}

            <Field label="skill">
              <select
                className="lf-input"
                value={skillId ?? ''}
                onChange={(e) => setSkillId(e.target.value || null)}
              >
                <option value="">none · a plain session</option>
                {skill && !offered.includes(skill) && (
                  <option value={skill.id}>{skillCommand(skill)}</option>
                )}
                {offered.map((s) => (
                  <option key={s.id} value={s.id}>
                    {skillCommand(s)} · {skillOrigin(s)}
                  </option>
                ))}
              </select>
              {skill && <SkillPeek skill={skill} />}
            </Field>

            <Field label="brief">
              <textarea
                className="lf-input lf-brief"
                rows={3}
                value={brief}
                placeholder={
                  issues.length > 0 ? 'optional: anything the issue doesn’t say' : 'what to do'
                }
                onChange={(e) => setBrief(e.target.value)}
              />
            </Field>

            <Field label="model" hint={cloud ? CLOUD_HINT : undefined}>
              <Segmented
                name="model"
                value={prefs.model}
                options={LAUNCH_MODELS}
                onChange={(model) => prefs.set({ model })}
              />
            </Field>

            <Field label="mode" hint={cloud ? CLOUD_HINT : MODE_HINT[prefs.mode]}>
              <Segmented
                name="mode"
                value={prefs.mode}
                options={LAUNCH_MODES}
                onChange={(mode) => prefs.set({ mode })}
              />
            </Field>

            <Field label="where" hint={epicN === null ? undefined : EPIC_HINT}>
              {offeredTargets ? (
                <div className="lf-targets" role="radiogroup" aria-label="where">
                  {offeredTargets.map((t) => (
                    <label key={t.target} className="lf-target" data-on={t.target === target}>
                      <input
                        type="radio"
                        name="target"
                        value={t.target}
                        checked={t.target === target}
                        onChange={() => prefs.set({ target: t.target })}
                      />
                      <span className="lf-target-label">{t.label}</span>
                      <span className="lf-target-note">{t.note}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <span className="label">reading…</span>
              )}
            </Field>

            <div className="lf-toggles">
              {issues.length > 1 && (
                <Toggle on={perIssue} onChange={setPerIssue}>
                  one session per issue
                </Toggle>
              )}
              {leaves && (
                <Toggle on={prefs.present} onChange={(present) => prefs.set({ present })}>
                  {leaves}
                </Toggle>
              )}
            </div>

            {preview.length > 0 && (
              <ol className="lf-preview" aria-label="what will start">
                {preview.map((p) => (
                  <li key={p.key} className="lf-trace">
                    <span className="lf-trace-name">{p.name}</span>
                    <span className="lf-trace-line" aria-hidden="true" />
                    <span className="lf-trace-where">
                      {cloud ? 'cloud' : `${prefs.model} · ${target}`}
                    </span>
                  </li>
                ))}
              </ol>
            )}

            {epicN !== null && live && (
              <div className="lf-epic-live" role="status">
                <p>{liveEpicText(epicN, live)}</p>
                <CancelEpicRun
                  projectId={projectId}
                  epic={epicN}
                  live={live}
                  onCancelled={() => setError(null)}
                />
              </div>
            )}

            {/* signald's 409 says what the panel above says, and goes with the run. */}
            {error && !(live && epicN !== null) && (
              <pre className="lf-error" role="alert">
                {error}
              </pre>
            )}

            <div className="lf-foot">
              <span className="label">
                {blocker ?? <span className="key-hint">ctrl enter</span>}
              </span>
              {slotNote && (
                <span
                  className="lf-slots"
                  data-full={slots.used >= (slots.budget ?? Infinity) || undefined}
                >
                  {slotNote}
                </span>
              )}
              <Button type="submit" disabled={!!blocker || sending || !targets}>
                {sending
                  ? 'starting…'
                  : epicN !== null
                    ? 'Start'
                    : count > 1
                      ? `Launch ${count}`
                      : 'Launch'}
              </Button>
            </div>
          </form>
        )}
      </Pane>
    </div>
  );
}

// --- After Launch: each session, followed until it's on the Board ---------------------------

interface SentLaunch {
  at: number;
  outcomes: LaunchOutcome[];
  /** An epic's open sub-issues that had a live run already, left to it (#165). */
  alreadyRunning: number[];
}

function Sent({ sent, onClose }: { sent: SentLaunch; onClose: () => void }) {
  const runs = useSignal((s) => s.state.runs);
  const sessions = useSignal((s) => s.state.sessions);
  // When each session first showed up in the state, for "on the Board in 1.4 s". Marked as the
  // patch lands (the store's subscribers run before React renders), not when it's painted.
  const [seen] = useState(() => new Map<string, number>());
  useEffect(() => {
    const mark = (ids: string[]) => {
      const now = performance.now();
      for (const id of ids) if (!seen.has(id)) seen.set(id, now);
    };
    mark(Object.keys(useSignal.getState().state.sessions));
    return useSignal.subscribe((s) => mark(Object.keys(s.state.sessions)));
  }, [seen]);

  const slots = useSlots();
  const stages = sent.outcomes.map((o) =>
    stageOf(o, runs[o.run.id], { sessions }, seen, sent.at, placeIn(slots, o.run)),
  );
  const onBoard = stages.every((s) => s.stage === 'board');
  const inCloud = stages.some((s) => s.stage === 'cloud');
  const refused = stages.filter((s) => s.stage === 'refused').length;
  const queued = stages.filter((s) => s.stage === 'queued').length;
  const blocked = stages.filter((s) => s.stage === 'blocked').length;
  const left = sent.alreadyRunning.map((n) => `#${n}`).join(', ');
  const note = onBoard
    ? 'all on the Board · closing'
    : refused === stages.length
      ? 'nothing started'
      : blocked > 0
        ? [
            `${blocked} blocked · each starts by itself when what it waits on merges`,
            queued > 0 && `${queued} queued`,
            left && `${left} already running, left to it`,
          ]
            .filter(Boolean)
            .join(' · ')
        : queued > 0
          ? `${queued === stages.length ? (queued === 1 ? 'queued' : `all ${queued} queued`) : `${queued} queued`} · ${slots.used} of ${slots.budget ?? '?'} slots used · each starts by itself when one frees`
          : inCloud && stages.every((s) => s.stage === 'cloud' || s.stage === 'board')
            ? 'started · the cloud has no Board row; its link is here, its claims on the Board'
            : refused > 0
              ? `${refused} refused · following the rest to the Board`
              : 'following each session to the Board';

  // Everything is on the Board: leave it on screen a beat, then close. A cloud launch stays
  // open, since its claude.ai link is the one place to follow it from (#21 §6).
  useEffect(() => {
    if (!onBoard) return;
    const t = setTimeout(onClose, 2400);
    return () => clearTimeout(t);
  }, [onBoard, onClose]);

  return (
    <div className="lf">
      <ol className="lf-preview" aria-live="polite">
        {sent.outcomes.map((o, i) => (
          <SentRow key={o.run.id} outcome={o} stage={stages[i]!} />
        ))}
      </ol>
      <div className="lf-foot">
        <span className="label">{note}</span>
        <Button variant="ghost" onClick={onClose}>
          done
        </Button>
      </div>
    </div>
  );
}

function SentRow({ outcome, stage }: { outcome: LaunchOutcome; stage: Stage }) {
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const refused = useRefusedMove(outcome.run.id);
  const cancel = async () => {
    setCancelling(true);
    setCancelError(await cancelQueued(outcome.run.id));
    setCancelling(false);
  };
  return (
    <li className="lf-trace" data-stage={stage.stage}>
      <span className="lf-trace-name">{outcome.name}</span>
      <span className="lf-trace-line" aria-hidden="true" />
      <span className="lf-trace-where">
        {stageText(stage)}
        {stage.stage === 'queued' && (
          <button
            type="button"
            className="lf-cancel"
            disabled={cancelling}
            aria-label={`Cancel ${outcome.name}, ${queuedText(stage.position, stage.of)}`}
            onClick={() => void cancel()}
          >
            {cancelling ? 'cancelling…' : 'cancel'}
          </button>
        )}
        {stage.stage === 'queued' && (
          <QueueMoves
            className="lf-moves"
            runId={outcome.run.id}
            name={outcome.name}
            position={stage.position}
            of={stage.of}
          />
        )}
      </span>
      {cancelError && <p className="label lf-warning">{cancelError}</p>}
      {refused && stage.stage !== 'queued' && <p className="label lf-warning">{refused}</p>}
      {stage.stage === 'refused' && (
        <div className="lf-refusal">
          <pre className="lf-error">{stage.error}</pre>
          {trustHint(stage.error) && (
            <p className="label">
              Signal won&apos;t get round trust: open a terminal in that folder and run{' '}
              <code className="act-cmd">claude</code> once.
            </p>
          )}
        </div>
      )}
      {outcome.warning && <p className="label lf-warning">{outcome.warning}</p>}
    </li>
  );
}

/**
 * "#9 and #12 didn’t finish", "#6 merged into feature/glow-up", or both: every sub-issue that
 * holds a blocked launch (#199, #202).
 */
function pausedText(stage: Extract<Stage, { stage: 'blocked' }>): string {
  const merged = new Set(stage.merged.map((m) => m.n));
  const failed = stage.paused.filter((n) => !merged.has(n)).map((n) => `#${n}`);
  return [
    ...(failed.length ? [`${failed.join(' and ')} didn’t finish`] : []),
    ...stage.merged.map((m) => `#${m.n} merged into ${m.into}`),
  ].join(', ');
}

function stageText(stage: Stage) {
  switch (stage.stage) {
    case 'refused':
      return '✗ refused';
    case 'queued':
      return `⧗ ${queuedText(stage.position, stage.of)}`;
    case 'blocked':
      return stage.paused.length > 0
        ? `◌ paused · ${pausedText(stage)}`
        : stage.stalled
          ? `⟲ stalled · ${cycleText(stage.stalled)}`
          : stage.closeOut
            ? `◌ blocked · runs when all ${stage.waitingOn.length} close`
            : `◌ blocked · waits on ${stage.waitingOn.join(', ')}`;
    case 'paused':
      return '‖ paused · resume it from the Field';
    case 'starting':
      return '… starting';
    case 'linked':
      return `◇ ${stage.sessionId.slice(0, 8)}`;
    case 'board':
      return `● on the Board${stage.ms !== null ? ` in ${(stage.ms / 1000).toFixed(1)} s` : ''}`;
    case 'cloud':
      return stage.url ? (
        <a href={stage.url} target="_blank" rel="noreferrer">
          ◇ open on claude.ai
        </a>
      ) : (
        '◇ cloud'
      );
    case 'ended':
      return `○ ${stage.status}`;
  }
}

// --- Parts -----------------------------------------------------------------------------------

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="lf-field">
      <span className="lf-label label">{label}</span>
      <div className="lf-control">
        {children}
        {hint && <span className="lf-hint">{hint}</span>}
      </div>
    </div>
  );
}

function Segmented<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="lf-seg" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <label key={o} className="lf-seg-opt" data-on={o === value}>
          <input
            type="radio"
            name={name}
            value={o}
            checked={o === value}
            onChange={() => onChange(o)}
          />
          {o}
        </label>
      ))}
    </div>
  );
}

function Toggle({
  on,
  onChange,
  children,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="lf-toggle" data-on={on}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="lf-toggle-mark" aria-hidden="true" />
      {children}
    </label>
  );
}

function IssuePicker({
  issues,
  titles,
  onChange,
}: {
  issues: number[];
  titles: (n: number) => string | undefined;
  onChange: (issues: number[]) => void;
}) {
  const [text, setText] = useState('');
  const add = () => {
    const more = parseIssueList(text);
    if (more.length > 0) onChange([...new Set([...issues, ...more])]);
    setText('');
  };
  return (
    <div className="lf-issues">
      {issues.map((n) => (
        <button
          key={n}
          type="button"
          className="lf-issue"
          title={titles(n)}
          aria-label={`Remove #${n}`}
          onClick={() => onChange(issues.filter((x) => x !== n))}
        >
          #{n}
          {titles(n) && <span className="lf-issue-title">{titles(n)}</span>}
          <span aria-hidden="true">×</span>
        </button>
      ))}
      <input
        className="lf-input lf-issue-add"
        value={text}
        placeholder={issues.length ? 'add #' : '#557, #558'}
        aria-label="Add issues by number"
        onChange={(e) => setText(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            add();
          }
        }}
      />
    </div>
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

  return (
    <details className="act-peek">
      <summary>
        <span className="label">SKILL.md</span> {skillGist(skill, 400)}
        {skill.dashboard?.result === 'json' && ' · its JSON result becomes a panel with #26'}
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
