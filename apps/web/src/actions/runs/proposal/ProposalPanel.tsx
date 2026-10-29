import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  LEVELS,
  asRequestProposal,
  issueKey,
  proposalBasis,
  isRunLive,
  runError,
  type FiledIssue,
  type Issue,
  type Level,
  type ProposedTicket,
  type RequestProposal,
  type Run,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { projectPath } from '../../../routes/project/route';
import { Button } from '../../../ui/primitives';
import { JsonPanel } from '../../JsonPanel';
import type { SkillPanelProps } from '../../seams';
import { useRequestStore } from '../../request/request';
import { useSkillRunStore } from '../skillRun';
import { askAgain, fileProposal, forgetDraft, loadDraft, saveDraft } from './act';
import {
  NOTE_MAX,
  bodyOfWorkLine,
  droppedDeps,
  editTicket,
  fileLabel,
  filedByKey,
  filedOf,
  filingsOf,
  graphOf,
  hashProposal,
  linesOf,
  mergeDraft,
  ordered,
  problemsOf,
  removeDep,
  startDraft,
  toFile,
  topLikelihood,
  type Draft,
  type Graph,
  type TicketPatch,
} from './model';
import './proposal.css';

/**
 * The panel for `request-work` (#108): where a proposal is read, judged and corrected in a
 * minute, then filed in one click. How the agent read the request heads it; likely duplicates
 * come first and unchecked; a small graph draws the order of work; each ticket is a card whose
 * title, why, sizes, dependencies, scope and done-when are edited in place, and which can be
 * merged into another. Every edit changes the proposal's hash, and filing (#106) is sent the
 * edited proposal with that hash. "Ask again" reruns the skill with the proposal and a note.
 */
export function ProposalPanel(props: SkillPanelProps) {
  const proposal = asRequestProposal(props.result);
  const runs = useSignal((s) => s.state.runs);
  const issues = useSignal((s) => s.state.issues);
  const navigate = useNavigate();
  // It shows in the Request Work pane (#107) or the skill-run overlay; leaving for an issue
  // closes whichever it is.
  const closeOverlay = useSkillRunStore((s) => s.close);
  const closePane = useRequestStore((s) => s.close);
  if (!proposal) return <JsonPanel {...props} />;
  return (
    <ProposalView
      key={props.run.id}
      run={props.run}
      proposal={proposal}
      runs={runs}
      issueOf={(n) => issues[issueKey(proposal.request.project, n)] ?? null}
      onOpenIssue={(n) => {
        closeOverlay();
        closePane();
        void navigate(projectPath(proposal.request.project, 'issues', { issue: n }));
      }}
      onFile={(p, hash) => fileProposal({ proposal: p, hash }).then(() => undefined)}
      onAskAgain={(p, note) => askAgain(props.run, p, note)}
    />
  );
}

export interface ProposalViewProps {
  run: Run;
  proposal: RequestProposal;
  runs: Record<string, Run>;
  issueOf: (n: number) => Issue | null;
  onOpenIssue: (n: number) => void;
  onFile: (proposal: RequestProposal, hash: string) => Promise<void>;
  onAskAgain: (proposal: RequestProposal, note: string) => Promise<void>;
  /** For tests and previews: a hash to show before `crypto.subtle` answers. */
  initialHash?: string | null;
}

/** The panel without the store or the router. */
export function ProposalView(props: ProposalViewProps) {
  const { run, proposal, runs } = props;
  const [draft, setDraftState] = useState<Draft>(() => loadDraft(run.id) ?? startDraft(proposal));
  const setDraft = (d: Draft) => {
    setDraftState(d);
    saveDraft(run.id, d);
  };
  const reset = () => {
    forgetDraft(run.id);
    setDraftState(startDraft(proposal));
  };
  const edited = useMemo(
    () =>
      proposalBasis(draft.proposal) !== proposalBasis(proposal) ||
      !sameSet(draft.checked, startDraft(proposal).checked),
    [draft, proposal],
  );

  const filed = useMemo(() => toFile(draft), [draft]);
  const [hash, setHash] = useState<string | null>(props.initialHash ?? null);
  useEffect(() => {
    let live = true;
    void hashProposal(filed).then((h) => live && setHash(h));
    return () => {
      live = false;
    };
  }, [filed]);

  const filing = hash ? (filingsOf(runs, proposal.request.project, hash)[0] ?? null) : null;
  const done = filedOf(filing);
  const byKey = filedByKey(done);
  const locked = !!filing && (isRunLive(filing) || filing.status === 'done');
  const [hot, setHot] = useState<string | null>(null);

  const p = draft.proposal;
  const tickets = ordered(p);
  const graph = graphOf(draft);
  const patch = (key: string, change: TicketPatch) =>
    setDraft({ ...draft, proposal: editTicket(p, key, change) });
  const toggle = (key: string) => {
    const checked = new Set(draft.checked);
    if (!checked.delete(key)) checked.add(key);
    setDraft({ ...draft, checked });
  };

  return (
    <section className="pp" aria-label="Proposed tickets">
      <header className="pp-head">
        <p className="pp-summary">{p.summary}</p>
        <p className="pp-facts label">
          <span className="pp-kind" data-kind={p.kind}>
            {p.kind}
          </span>
          <span className="pp-work" data-new={workIsNew(p) || undefined}>
            {bodyOfWorkLine(p.bodyOfWork)}
          </span>
          <span>
            {p.tickets.length} {p.tickets.length === 1 ? 'ticket' : 'tickets'} · {p.request.project}
          </span>
        </p>
        <blockquote className="pp-request">{p.request.text}</blockquote>
      </header>

      {graph && (
        <OrderGraph
          graph={graph}
          proposal={p}
          issueOf={props.issueOf}
          hot={hot}
          setHot={setHot}
          onOpenIssue={props.onOpenIssue}
        />
      )}

      <ol className="pp-cards">
        {tickets.map((t) => (
          <TicketCard
            key={t.key}
            ticket={t}
            proposal={p}
            checked={draft.checked.has(t.key)}
            hot={hot === t.key}
            setHot={setHot}
            locked={locked}
            filedAs={byKey.get(t.key) ?? null}
            issueOf={props.issueOf}
            onOpenIssue={props.onOpenIssue}
            onToggle={() => toggle(t.key)}
            onPatch={(c) => patch(t.key, c)}
            onRemoveDep={(dep) => setDraft({ ...draft, proposal: removeDep(p, t.key, dep) })}
            onMergeInto={(into) => setDraft(mergeDraft(draft, into, t.key))}
          />
        ))}
      </ol>

      <FileBar
        draft={draft}
        filed={filed}
        hash={hash}
        filing={filing}
        edited={edited}
        onReset={reset}
        onFile={props.onFile}
      />

      {!locked && (
        <AskAgain onAsk={(note) => props.onAskAgain(filed.tickets.length ? filed : p, note)} />
      )}
    </section>
  );
}

const workIsNew = (p: RequestProposal) => typeof p.bodyOfWork === 'object' && 'new' in p.bodyOfWork;

// --- The order of work -----------------------------------------------------------------------

const NODE_W = 148;
const NODE_H = 34;
const COL_GAP = 44;
const ROW_GAP = 12;
const PAD = 6;

/**
 * Left to right: what the work waits on, then each ticket once what it waits on is in. Hollow
 * nodes are existing issues and open in Issue focus; the rest are this proposal's tickets, faint
 * when unchecked. Hovering a node lights its card, and the card lights its node.
 */
function OrderGraph({
  graph,
  proposal,
  issueOf,
  hot,
  setHot,
  onOpenIssue,
}: {
  graph: Graph;
  proposal: RequestProposal;
  issueOf: (n: number) => Issue | null;
  hot: string | null;
  setHot: (k: string | null) => void;
  onOpenIssue: (n: number) => void;
}) {
  const w = graph.cols * NODE_W + (graph.cols - 1) * COL_GAP + PAD * 2;
  const h = graph.rows * NODE_H + (graph.rows - 1) * ROW_GAP + PAD * 2;
  const at = new Map(
    graph.nodes.map((n) => [
      n.id,
      { x: PAD + n.col * (NODE_W + COL_GAP), y: PAD + n.row * (NODE_H + ROW_GAP) },
    ]),
  );
  const titleOf = (id: string) =>
    id.startsWith('#')
      ? (issueOf(Number(id.slice(1)))?.title ?? 'an existing issue')
      : (proposal.tickets.find((t) => t.key === id)?.title ?? id);

  return (
    <figure className="pp-graph" aria-label="The order of work">
      <figcaption className="label">order of work · left lands first</figcaption>
      <div className="pp-graph-scroll">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          width={w}
          height={h}
          role="img"
          aria-label={graph.edges
            .map((e) => `${e.to.toUpperCase()} waits on ${e.from.toUpperCase()}`)
            .join('; ')}
        >
          {graph.edges.map((e) => {
            const a = at.get(e.from)!;
            const b = at.get(e.to)!;
            const x1 = a.x + NODE_W;
            const y1 = a.y + NODE_H / 2;
            const x2 = b.x;
            const y2 = b.y + NODE_H / 2;
            const mid = (x1 + x2) / 2;
            return (
              <path
                key={`${e.from}-${e.to}`}
                className="pp-edge"
                data-dropped={e.dropped || undefined}
                data-hot={hot === e.from || hot === e.to || undefined}
                d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2 - 4},${y2}`}
                markerEnd="url(#pp-arrow)"
              />
            );
          })}
          <defs>
            <marker
              id="pp-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" className="pp-arrow" />
            </marker>
          </defs>
          {graph.nodes.map((n) => {
            const { x, y } = at.get(n.id)!;
            const label = n.existing ? n.id : n.id.toUpperCase();
            const open = () => {
              if (n.existing) onOpenIssue(Number(n.id.slice(1)));
              else
                document
                  .getElementById(`pp-card-${n.id}`)
                  ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            };
            return (
              <g
                key={n.id}
                className="pp-node"
                data-existing={n.existing || undefined}
                data-off={!n.checked || undefined}
                data-dup={n.duplicate || undefined}
                data-hot={hot === n.id || undefined}
                transform={`translate(${x},${y})`}
                tabIndex={0}
                role="button"
                aria-label={`${label} ${titleOf(n.id)}${n.existing ? ', open in Issue focus' : ''}`}
                onMouseEnter={() => setHot(n.id)}
                onMouseLeave={() => setHot(null)}
                onFocus={() => setHot(n.id)}
                onBlur={() => setHot(null)}
                onClick={open}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    open();
                  }
                }}
              >
                <title>{titleOf(n.id)}</title>
                <rect width={NODE_W} height={NODE_H} rx={n.existing ? NODE_H / 2 : 3} />
                <text x={n.existing ? 14 : 10} y={NODE_H / 2 + 4} className="pp-node-key">
                  {label}
                </text>
                <text x={n.existing ? 52 : 30} y={NODE_H / 2 + 4} className="pp-node-title">
                  {clip(titleOf(n.id), n.existing ? 13 : 16)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// --- A ticket --------------------------------------------------------------------------------

function TicketCard({
  ticket: t,
  proposal,
  checked,
  hot,
  setHot,
  locked,
  filedAs,
  issueOf,
  onOpenIssue,
  onToggle,
  onPatch,
  onRemoveDep,
  onMergeInto,
}: {
  ticket: ProposedTicket;
  proposal: RequestProposal;
  checked: boolean;
  hot: boolean;
  setHot: (k: string | null) => void;
  locked: boolean;
  filedAs: FiledIssue | null;
  issueOf: (n: number) => Issue | null;
  onOpenIssue: (n: number) => void;
  onToggle: () => void;
  onPatch: (c: TicketPatch) => void;
  onRemoveDep: (dep: string) => void;
  onMergeInto: (into: string) => void;
}) {
  const others = proposal.tickets.filter((o) => o.key !== t.key);
  const top = topLikelihood(t);
  const dup = t.duplicateOf ? Number(t.duplicateOf.slice(1)) : null;
  const dupIssue = dup ? issueOf(dup) : null;
  const titleOf = (ref: string) =>
    ref.startsWith('#')
      ? (issueOf(Number(ref.slice(1)))?.title ?? null)
      : (proposal.tickets.find((o) => o.key === ref)?.title ?? null);

  return (
    <li
      id={`pp-card-${t.key}`}
      className="pp-card"
      data-off={!checked || undefined}
      data-dup={dup ? true : undefined}
      data-hot={hot || undefined}
      data-filed={filedAs ? true : undefined}
      onMouseEnter={() => setHot(t.key)}
      onMouseLeave={() => setHot(null)}
    >
      {dup && (
        <p className="pp-dup">
          <span className="label">may duplicate</span>
          <button type="button" className="pp-issue-link" onClick={() => onOpenIssue(dup)}>
            #{dup} {dupIssue?.title ?? ''}
          </button>
          {dupIssue && (
            <span className="pp-state label" data-state={dupIssue.state}>
              {dupIssue.state}
            </span>
          )}
        </p>
      )}

      <div className="pp-card-head">
        <input
          type="checkbox"
          className="pp-check"
          checked={checked}
          disabled={locked}
          onChange={onToggle}
          aria-label={`File ${t.key.toUpperCase()}: ${t.title}`}
        />
        <span className="pp-key" aria-hidden="true">
          {t.key.toUpperCase()}
        </span>
        {filedAs ? (
          <a className="pp-filed" href={filedAs.url} target="_blank" rel="noreferrer">
            <b>#{filedAs.n}</b> {filedAs.title}
          </a>
        ) : (
          // A title wraps rather than clipping at phone width; it stays one line of text.
          <Grow
            className="pp-title"
            value={t.title}
            readOnly={locked}
            rows={1}
            label={`${t.key.toUpperCase()}'s title`}
            onChange={(title) => onPatch({ title: title.replace(/\s*\r?\n\s*/g, ' ') })}
          />
        )}
        <span className="pp-sizes">
          <LevelPick
            name="impact"
            value={t.impact.level}
            reason={t.impact.reason}
            disabled={locked}
            onChange={(level) => onPatch({ impact: { ...t.impact, level } })}
          />
          <LevelPick
            name="complexity"
            value={t.complexity.level}
            reason={t.complexity.reason}
            disabled={locked}
            onChange={(level) => onPatch({ complexity: { ...t.complexity, level } })}
          />
        </span>
      </div>

      <Grow
        className="pp-why"
        value={t.why}
        readOnly={locked}
        label={`${t.key.toUpperCase()}'s why`}
        onChange={(why) => onPatch({ why })}
      />

      <p className="pp-meta">
        <span className="pp-kind-small label">{t.kind}</span>
        {t.labels.map((l) => (
          <span key={l} className="pp-label">
            {l}
          </span>
        ))}
        {t.dependsOn.length > 0 && (
          <span className="pp-deps">
            <span className="label">after</span>
            {t.dependsOn.map((d) => (
              <span
                key={d}
                className="pp-dep"
                data-existing={d.startsWith('#') || undefined}
                title={titleOf(d) ?? undefined}
              >
                {d.startsWith('#') ? (
                  <button
                    type="button"
                    className="pp-issue-link"
                    onClick={() => onOpenIssue(Number(d.slice(1)))}
                  >
                    {d}
                  </button>
                ) : (
                  d.toUpperCase()
                )}
                {!locked && (
                  <button
                    type="button"
                    className="pp-x"
                    aria-label={`${t.key.toUpperCase()} no longer waits on ${d.toUpperCase()}`}
                    onClick={() => onRemoveDep(d)}
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </span>
        )}
        {t.risks.length > 0 && (
          <span className="pp-risk-count" data-level={top ?? undefined}>
            {t.risks.length} {t.risks.length === 1 ? 'risk' : 'risks'} · {top}
          </span>
        )}
        {!locked && others.length > 0 && (
          <select
            className="pp-merge"
            value=""
            aria-label={`Merge ${t.key.toUpperCase()} into another ticket`}
            onChange={(e) => e.target.value && onMergeInto(e.target.value)}
          >
            <option value="">merge into…</option>
            {others.map((o) => (
              <option key={o.key} value={o.key}>
                {o.key.toUpperCase()} · {clip(o.title, 40)}
              </option>
            ))}
          </select>
        )}
      </p>

      <details className="pp-more">
        <summary className="label">
          scope {t.scope.length} · done when {t.doneWhen.length}
          {t.risks.length > 0 && ` · risks ${t.risks.length}`}
        </summary>
        <div className="pp-more-body">
          <Lines
            key={`scope:${t.scope.join('\n')}`}
            title="scope"
            items={t.scope}
            readOnly={locked}
            onChange={(scope) => onPatch({ scope })}
          />
          <Lines
            key={`done:${t.doneWhen.join('\n')}`}
            title="done when"
            items={t.doneWhen}
            readOnly={locked}
            onChange={(doneWhen) => onPatch({ doneWhen })}
          />
          {t.risks.length > 0 && (
            <table className="pp-risks">
              <thead>
                <tr>
                  <th>risk</th>
                  <th>likelihood</th>
                  <th>mitigation</th>
                </tr>
              </thead>
              <tbody>
                {t.risks.map((r) => (
                  <tr key={r.risk}>
                    <td>{r.risk}</td>
                    <td data-level={r.likelihood}>{r.likelihood}</td>
                    <td>{r.mitigation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="pp-reasons">
            <b>Impact {t.impact.level}.</b> {t.impact.reason}{' '}
            <b>Complexity {t.complexity.level}.</b> {t.complexity.reason}
          </p>
        </div>
      </details>
    </li>
  );
}

/** A size as a small chip: the level is a select, the reason its hover. */
function LevelPick({
  name,
  value,
  reason,
  disabled,
  onChange,
}: {
  name: string;
  value: Level;
  reason: string;
  disabled: boolean;
  onChange: (l: Level) => void;
}) {
  return (
    <label className="pp-level" data-name={name} data-level={value} title={reason}>
      <span>{name}</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Level)}>
        {LEVELS.map((l) => (
          <option key={l}>{l}</option>
        ))}
      </select>
    </label>
  );
}

/** A textarea that grows with what's in it, styled as the text it edits. */
function Grow({
  value,
  onChange,
  readOnly,
  className,
  label,
  rows = 2,
}: {
  value: string;
  onChange: (v: string) => void;
  readOnly: boolean;
  className: string;
  label: string;
  rows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    // Where CSS sizes it (`field-sizing: content`), a measured height would pin it to the
    // width it was first drawn at.
    if (!el || CSS.supports?.('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className={`pp-grow ${className}`}
      rows={rows}
      value={value}
      readOnly={readOnly}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * A list edited as lines, one item per line, kept as typed until the field is left. The card
 * keys it by its items, so a merge or an undo starts it again from what the ticket says.
 */
function Lines({
  title,
  items,
  readOnly,
  onChange,
}: {
  title: string;
  items: string[];
  readOnly: boolean;
  onChange: (items: string[]) => void;
}) {
  const [text, setText] = useState(items.join('\n'));
  return (
    <div className="pp-lines" onBlur={() => text !== items.join('\n') && onChange(linesOf(text))}>
      <span className="label">{title} · one per line</span>
      <Grow
        className="pp-lines-text"
        value={text}
        readOnly={readOnly}
        label={title}
        onChange={setText}
      />
    </div>
  );
}

// --- Filing ----------------------------------------------------------------------------------

function FileBar({
  draft,
  filed,
  hash,
  filing,
  edited,
  onReset,
  onFile,
}: {
  draft: Draft;
  filed: RequestProposal;
  hash: string | null;
  filing: Run | null;
  edited: boolean;
  onReset: () => void;
  onFile: (p: RequestProposal, hash: string) => Promise<void>;
}) {
  const problems = problemsOf(draft);
  const dropped = droppedDeps(draft);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const result = filedOf(filing);
  const live = !!filing && isRunLive(filing);
  const total = filed.tickets.length + (workIsNew(filed) ? 1 : 0);
  const made = (result?.tickets.length ?? 0) + (result?.epic ? 1 : 0);

  const go = async () => {
    if (!hash) return;
    setPosting(true);
    setError(null);
    try {
      await onFile(filed, hash);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPosting(false);
    }
  };

  let status: ReactNode = null;
  if (filing?.status === 'done' && result) {
    status = (
      <div className="pp-done" role="status">
        <p>
          <b>Filed.</b> {made} {made === 1 ? 'issue' : 'issues'} in {result.repo}
          {result.links.subIssues + result.links.blockedBy > 0 &&
            `, linked: ${result.links.subIssues} sub-issues, ${result.links.blockedBy} blocked-by`}
          .
        </p>
        {result.epic && (
          <p>
            epic{' '}
            <a href={result.epic.url} target="_blank" rel="noreferrer">
              #{result.epic.n} {result.epic.title}
            </a>
          </p>
        )}
        {result.warnings.map((w) => (
          <p key={w} className="pp-warn">
            {w}
          </p>
        ))}
      </div>
    );
  } else if (live) {
    status = (
      <p className="pp-progress label" role="status" aria-live="polite">
        <span className="run-dot" aria-hidden="true" /> filing · {made} of {total}
      </p>
    );
  } else if (filing?.status === 'failed') {
    status = (
      <p className="act-problem" role="alert">
        Filing stopped after {made} of {total}: {result?.error ?? runError(filing)}. Filing again
        continues from there and files nothing twice.
      </p>
    );
  }

  const locked = !!filing && (live || filing.status === 'done');
  return (
    <footer className="pp-file">
      {status}
      {!locked && (
        <>
          {dropped.length > 0 && (
            <p className="pp-note">
              {dropped
                .map((d) => `${d.key.toUpperCase()} no longer waits on ${d.dep.toUpperCase()}`)
                .join('; ')}
              , which isn't checked.
            </p>
          )}
          {problems.length > 0 && (
            <ul className="pp-problems" role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {error && <p className="act-problem">Not filed: {error}</p>}
          <div className="pp-go">
            <span className="label pp-hash" title={hash ?? undefined}>
              {hash ? `proposal ${hash.slice(7, 15)}` : 'hashing…'}
              {edited && ' · edited'}
            </span>
            {edited && (
              <Button variant="ghost" onClick={onReset}>
                undo my edits
              </Button>
            )}
            <Button disabled={!hash || posting || problems.length > 0} onClick={() => void go()}>
              {posting
                ? 'filing…'
                : filing?.status === 'failed'
                  ? 'File the rest'
                  : fileLabel(filed)}
            </Button>
          </div>
          <p className="pp-hint label">
            Nothing is filed until you press it. Closing keeps this proposal and your edits under
            this run.
          </p>
        </>
      )}
    </footer>
  );
}

// --- Ask again -------------------------------------------------------------------------------

function AskAgain({ onAsk }: { onAsk: (note: string) => Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!note.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAsk(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <form className="pp-again" onSubmit={(e) => void submit(e)}>
      <label htmlFor="pp-again-note" className="label">
        not right? tell the agent
      </label>
      <div className="pp-again-row">
        <textarea
          id="pp-again-note"
          rows={1}
          maxLength={NOTE_MAX}
          value={note}
          placeholder="this is one ticket, not three"
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit(e);
          }}
        />
        <Button variant="ghost" type="submit" disabled={!note.trim() || busy}>
          {busy ? 'asking…' : 'Ask again'}
        </Button>
      </div>
      {error && <p className="act-problem">Not asked: {error}</p>}
    </form>
  );
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
