import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation } from 'react-router';
import {
  EPIC_FULL_TEXT,
  epicFull,
  epicStage,
  issueKey,
  partlyRead,
  subIssueProgress,
  type DecisionMemo,
  type Issue,
  type PullRequest,
  type SubIssues,
} from '@signal/shared';
import { AddToEpicRun } from '../../../actions/launch/AddToEpicRun';
import { CancelEpicRun } from '../../../actions/launch/CancelEpicRun';
import { runnableEpic } from '../../../actions/launch/model';
import { CarriedSkillNote } from '../../../actions/skills/InstallSkill';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { Button, Chip, asksFirst } from '../../../ui/primitives';
import {
  EPIC_STEPS,
  epicProgress,
  liveEpicRun,
  progressText,
  type EpicItem,
  type EpicStep,
} from '../../field/epicRuns';
import { age, webUrl } from '../../field/model';
import { NEEDS_DECISION } from '../../field/needs';
import { ISSUE_PARAM, PR_PARAM } from '../route';
import { ISSUE_ACTIONS } from './actions';
import { IssueSessions } from './IssueSessions';
import { Markdown } from './Markdown';
import { Presentations } from './Presentations';
import { noteHref, useIssueThreads, type ThreadsState } from './threads';
import { useIssueDetail } from './useIssueDetail';
import './focus.css';

const DAY = 86_400_000;

/**
 * Issue focus (#17, DESIGN.md §4): one issue over the project shell, with what deciding needs
 * in one place. The title, state and labels come from the snapshot and paint at once; the body
 * and comment count are fetched from signald as it opens. Above the body, its decision memo
 * when one has been drafted (#68). Beside it: the presentations that show the issue's change,
 * the session at work on it with its controls (#217), the Vault's threads on it (#19) and the
 * actions. An epic says how far its sub-issues are, and
 * once they're all closed, that it's ready to close out (#134). While Signal runs it, where each
 * sub-issue of the run stands (#167).
 */
export function IssueFocus({
  projectId,
  issue,
  onClose,
}: {
  projectId: string;
  issue: number;
  onClose: () => void;
}) {
  const known = useSignal((s) => s.state.issues[issueKey(projectId, issue)]);
  const project = useSignal((s) => s.state.projects[projectId]);
  const skills = useSignal((s) => s.state.skills);
  const loaded = useIssueDetail(projectId, issue);
  const threads = useIssueThreads(projectId, issue);
  const detail = loaded.detail;
  const [now] = useState(() => Date.now());
  const dialog = useRef<HTMLDivElement>(null);

  // The dialog takes focus as it opens, so Tab starts inside it.
  useEffect(() => dialog.current?.querySelector<HTMLElement>('.ifocus-close')?.focus(), []);

  const title = detail?.title ?? known?.title ?? null;
  const state = detail?.state ?? known?.state;
  const labels = detail?.labels ?? known?.labels ?? [];
  const deciding = state === 'open' && labels.includes(NEEDS_DECISION);
  const web = webUrl(project?.remote ?? null);
  const href = detail?.url ?? (web ? `${web}/issues/${issue}` : null);
  const opened = detail?.createdAt ?? known?.createdAt;
  const target = { projectId, issue, detail };
  // The snapshot's counts are polled each minute; a cached detail can be older than the last
  // sub-issue closing, which needn't touch the epic's updatedAt.
  const subIssues = known ? known.subIssues : detail?.subIssues;
  const epic = state ? epicStage({ state, labels, subIssues }) : null;
  // `Run this epic…` (#166): an epic with sub-issues still open.
  const runnable = state ? runnableEpic({ state, labels, subIssues }) : false;

  const meta = [
    state
      ? epic === 'closeout'
        ? '◈ ready to close out'
        : state === 'open'
          ? '◇ open'
          : '■ closed'
      : null,
    subIssueProgress({ subIssues }),
    // #298: at GitHub's cap an agent's attempt to link a follow-up fails, so the pane says so.
    state === 'open' && epicFull({ subIssues }) ? EPIC_FULL_TEXT : null,
    opened ? `opened ${age((now - Date.parse(opened)) / DAY)} ago` : null,
    detail?.author ? `by ${detail.author}` : null,
    detail ? `${detail.comments} ${detail.comments === 1 ? 'comment' : 'comments'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <div
      className="pshell-focus ifocus-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ifocus-title"
      ref={dialog}
      onClick={backdrop}
    >
      <Pane
        title={`${project?.name ?? projectId} · #${issue}`}
        meta={meta || 'loading…'}
        tone={deciding ? 'attention' : 'signal'}
        className="ifocus"
      >
        <div className="ifocus-head">
          <h2 id="ifocus-title" className="ifocus-title">
            {title ?? `#${issue}`}
          </h2>
          <Button variant="ghost" className="ifocus-close" onClick={onClose}>
            <span>
              close<span className="key-hint"> · esc</span>
            </span>
          </Button>
        </div>

        {labels.length > 0 && (
          <ul className="ifocus-labels" aria-label="Labels">
            {labels.map((l) => (
              <li key={l}>
                <Chip tone={l === NEEDS_DECISION && deciding ? 'attention' : 'neutral'}>{l}</Chip>
              </li>
            ))}
          </ul>
        )}

        <div className="ifocus-grid">
          <article
            className="ifocus-body"
            aria-label="Issue body"
            aria-busy={loaded.status === 'loading'}
          >
            {state === 'open' && known && <PartlyRead epic={known} />}
            <EpicRun projectId={projectId} epic={issue} />
            {epic === 'closeout' && <CloseOut issue={issue} subIssues={subIssues!} />}
            {detail?.memo && <Memo memo={detail.memo} />}
            {loaded.status === 'ok' ? (
              detail!.body.trim() ? (
                <Markdown source={detail!.body} />
              ) : (
                <p className="label">no description</p>
              )
            ) : loaded.status === 'loading' ? (
              <p className="label ifocus-loading">reading the issue from github…</p>
            ) : (
              <p className="ifocus-error">
                <span className="label">couldn't read the body</span>
                <span>{loaded.error}</span>
              </p>
            )}
          </article>

          <aside className="ifocus-side">
            <Presentations projectId={projectId} issue={issue} detail={loaded} threads={threads} />
            <Pulls projectId={projectId} issue={issue} />
            <IssueSessions projectId={projectId} issue={issue} />
            <Threads state={threads} issue={issue} projectId={projectId} />
            <section className="ifocus-actions" aria-labelledby="ifocus-actions">
              <h3 id="ifocus-actions" className="label">
                act
              </h3>
              {ISSUE_ACTIONS.filter((a) => (deciding || !a.deciding) && (runnable || !a.epic)).map(
                (a) => {
                  const why = a.blocked?.(skills, projectId) ?? null;
                  const run = why ? null : a.run;
                  // A missing skill is said in full under the button, with its install (#156).
                  const note =
                    (why && a.needs ? `needs the ${a.needs.name} skill: install it below` : why) ??
                    (a.key === 'memo' && detail?.memo ? redraft(detail.memo) : a.pending);
                  return (
                    <Fragment key={a.key}>
                      <Button
                        variant="ghost"
                        className="ifocus-action"
                        aria-disabled={run ? undefined : true}
                        title={run ? undefined : note}
                        onClick={() => run?.(target)}
                      >
                        <span>{asksFirst(a.label, a.asks)}</span>
                        {note && <span className="ifocus-soon">{note}</span>}
                      </Button>
                      {/* #156: the skill it runs, installed from here when it's missing. */}
                      {a.needs && (
                        <CarriedSkillNote
                          name={a.needs.name}
                          skill={a.needs.find(skills, projectId)}
                          compact
                        />
                      )}
                    </Fragment>
                  );
                },
              )}
              {href && (
                <a
                  className="button ifocus-action ifocus-github"
                  data-variant={deciding ? 'attention' : 'primary'}
                  href={href}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open in GitHub ↗
                </a>
              )}
            </section>
          </aside>
        </div>
      </Pane>
    </div>
  );
}

/**
 * The decision memo (#68): the newest comment the decision-memo skill posted, drawn above the
 * body because it's what deciding reads first. Its heading links the comment on GitHub, where
 * the talk about it goes on.
 */
function Memo({ memo }: { memo: DecisionMemo }) {
  return (
    <section className="ifocus-memo" id="memo" aria-labelledby="ifocus-memo">
      <header className="ifocus-memo-head">
        <h3 id="ifocus-memo" className="label">
          ✎ decision memo
        </h3>
        <span className="ifocus-terms">
          drafted {day(memo.createdAt)}
          {memo.drafts > 1 && ` · draft ${memo.drafts}`}
          {' · '}
          <a href={memo.url} target="_blank" rel="noreferrer noopener">
            on GitHub ↗
          </a>
        </span>
      </header>
      <Markdown source={memo.body} />
    </section>
  );
}

/**
 * An epic whose sub-issues are all closed (#134). Their tests passed one by one; the epic's own
 * Done-when, the whole feature end to end, hasn't been tried yet. #101 sat here at 7/7 while
 * filing from Signal still failed.
 */
/**
 * An epic whose sub-issues Signal read only in part (#298): GitHub counted more than it gave.
 * Signal won't launch it, add to its run, or start its close-out until a read holds them all, and
 * this says why, where Run this epic… would otherwise look as if it simply hadn't tried.
 */
function PartlyRead({ epic }: { epic: Pick<Issue, 'n' | 'subIssuesUnread' | 'subIssueLinks'> }) {
  const why = partlyRead(epic);
  if (!why) return null;
  const read = epic.subIssueLinks?.length ?? 0;
  return (
    <section className="ifocus-partread" role="note" aria-labelledby="ifocus-partread">
      <h3 id="ifocus-partread" className="label">
        ◐ read in part
      </h3>
      <p>
        {why}. It holds {read} of them; the graph, a launch and the close-out all wait for a read
        that holds every one.
      </p>
    </section>
  );
}

function CloseOut({ issue, subIssues }: { issue: number; subIssues: SubIssues }) {
  return (
    <section className="ifocus-closeout" aria-labelledby="ifocus-closeout">
      <h3 id="ifocus-closeout" className="label">
        ◈ ready to close out
      </h3>
      <p>
        All {subIssues.total} sub-issues are closed. This epic closes once its own{' '}
        <strong>Done when</strong> holds, tried end to end on the running system rather than by the
        sub-issues' tests. Anything that fails becomes a new sub-issue.
      </p>
      <p className="ifocus-terms">
        <code>/close-epic {issue}</code>
      </p>
    </section>
  );
}

/** What each step looks like in the run's list. */
const STEP_GLYPH: Record<EpicStep, string> = {
  done: '✓',
  review: '◆',
  running: '●',
  queued: '⧗',
  blocked: '⧖',
  paused: '⏸',
  stalled: '⟲',
  failed: '✗',
  stopped: '■',
  outside: '○',
};

const STEP_WORD: Record<EpicStep, string> = {
  done: 'closed',
  review: 'finished · PR to merge',
  running: 'running',
  queued: 'queued for a slot',
  blocked: 'blocked',
  paused: 'paused',
  stalled: 'stalled',
  failed: 'failed',
  stopped: 'stopped',
  outside: 'not in this run',
};

/**
 * An epic Signal is running (#165, #167): where each sub-issue stands, and the close-out after
 * them. Sub-issues linked since it launched are listed as not in this run, with Add (#291). Drawn while any run of it is live; Cancel epic run (#182) takes back what still waits,
 * and the section with it once no session of the run carries on.
 */
export function EpicRun({ projectId, epic }: { projectId: string; epic: number }) {
  const runs = useSignal((s) => s.state.runs);
  const issues = useSignal((s) => s.state.issues);
  const progress = useMemo(
    () => epicProgress({ runs, issues }, projectId, epic),
    [runs, issues, projectId, epic],
  );
  const sessions = useSignal((s) => s.state.sessions);
  const live = useMemo(
    () => liveEpicRun({ runs, sessions, issues }, projectId, epic),
    [runs, sessions, issues, projectId, epic],
  );
  if (!progress) return null;
  return (
    <section className="ifocus-epicrun" aria-labelledby="ifocus-epicrun">
      <header className="ifocus-epicrun-head">
        <h3 id="ifocus-epicrun" className="label">
          ▸ epic run
        </h3>
        <span className="ifocus-terms">{progressText(progress)}</span>
      </header>
      <div className="ifocus-epicrun-bar" aria-hidden="true">
        {EPIC_STEPS.filter((s) => progress.counts[s]).map((s) => (
          <span key={s} data-step={s} style={{ flexGrow: progress.counts[s] }} />
        ))}
      </div>
      {progress.stalled && <CycleStall cycle={progress.stalled} />}
      <ol className="ifocus-epicrun-list">
        {progress.items.map((i) => (
          <li key={`${i.n}${i.closeOut ? 'c' : ''}`} data-step={i.step}>
            <span className="ifocus-epicrun-glyph" aria-hidden="true">
              {STEP_GLYPH[i.step]}
            </span>
            <span className="ifocus-epicrun-n">{i.closeOut ? '◈' : `#${i.n}`}</span>
            <span className="ifocus-epicrun-title">{i.title}</span>
            <span className="ifocus-epicrun-step">{stepNote(i, progress.stalled)}</span>
          </li>
        ))}
      </ol>
      <AddToEpicRun
        projectId={projectId}
        epic={epic}
        outside={progress.outside}
        canAdd={progress.canAdd}
      />
      {live && <CancelEpicRun projectId={projectId} epic={epic} live={live} />}
    </section>
  );
}

/**
 * A row's note. A stalled one says where it stands against the cycle the stall line names, rather
 * than naming the cycle again on every row; one held by another cycle names its own.
 */
function stepNote(i: EpicItem, cycle: readonly number[] | null): string {
  if (!i.stalled) return i.note ?? STEP_WORD[i.step];
  if (i.stalled.join() !== cycle?.join()) return i.note ?? STEP_WORD[i.step];
  if (i.closeOut) return 'stalled · held by the cycle';
  return i.stalled.includes(i.n) ? 'stalled · in the cycle' : 'stalled · behind the cycle';
}

/**
 * What stalls the run (#288): sub-issues that depend on each other, so none of them can start
 * and nor can anything behind them. Named and linked, each to its Issue focus, since the fix is
 * on them: a Depends on line or a blocked-by relation that shouldn't be there.
 */
function CycleStall({ cycle }: { cycle: readonly number[] }) {
  const { pathname } = useLocation();
  const link = (n: number) => (
    <Link
      key={n}
      className="ifocus-stall-n"
      to={{ pathname, search: `?${ISSUE_PARAM}=${n}` }}
      title={`Open #${n} in Issue focus`}
    >
      #{n}
    </Link>
  );
  const round = cycle.length === 2 ? [cycle[0]!, cycle[1]!] : [...cycle, cycle[0]!];
  const joint = cycle.length === 2 ? ' ↔ ' : ' → ';
  return (
    <p className="ifocus-stall" role="status">
      <span className="ifocus-stall-glyph" aria-hidden="true">
        ⟲
      </span>
      <span>
        <strong>stalled:</strong>{' '}
        {round.map((n, k) => (
          <Fragment key={k}>
            {k > 0 && joint}
            {link(n)}
          </Fragment>
        ))}{' '}
        depend on each other
        <span className="ifocus-stall-hint">
          {cycle.length === 2
            ? 'Neither can start until one stops waiting on the other'
            : 'None of them can start until one stops waiting on the one before it'}
          , so nothing behind them can either. Fix a Depends on line or a blocked-by relation on
          GitHub, and the run carries on by itself.
        </span>
      </span>
    </p>
  );
}

/** Under the memo button once one exists: drafting again adds a newer one. */
const redraft = (memo: DecisionMemo) =>
  `one drafted ${day(memo.createdAt)}; this drafts a newer one`;

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * The PRs for this issue (#79): ones that close it, or whose branch is named for it. Each opens
 * in PR focus over the same tab. Nothing is drawn when there are none.
 */
function Pulls({ projectId, issue }: { projectId: string; issue: number }) {
  const { pathname } = useLocation();
  const all = useSignal((s) => s.state.pulls);
  const pulls = Object.values(all)
    .filter(
      (p: PullRequest) =>
        p.projectId === projectId && (p.issueN === issue || p.closes.includes(issue)),
    )
    .sort((a, b) => b.n - a.n);
  if (pulls.length === 0) return null;
  return (
    <section className="ifocus-pulls" aria-labelledby="ifocus-pulls">
      <h3 id="ifocus-pulls" className="label">
        pull requests
      </h3>
      <ul>
        {pulls.map((p) => (
          <li key={p.n}>
            <Link
              className="ifocus-note"
              to={{ pathname, search: `?${PR_PARAM}=${p.n}` }}
              title="Open in PR focus"
            >
              #{p.n} {p.title}
            </Link>
            <span className="ifocus-terms">
              {p.state === 'merged' ? 'merged' : p.isDraft ? 'draft' : 'open'} · +{p.additions} −
              {p.deletions} · {p.changedFiles} files{p.checks ? ` · CI ${p.checks}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * What the Vault knows (#19): direct threads, then keyword ones, each marked as which it is.
 * A keyword thread says which words it shares; a cloud-only note says it was matched by its
 * title alone, since its body was never read.
 */
function Threads({
  state,
  issue,
  projectId,
}: {
  state: ThreadsState;
  issue: number;
  projectId: string;
}) {
  const answer = state.status === 'ok' ? state.threads : null;
  const threads = answer?.threads ?? [];
  const ordered = [
    ...threads.filter((t) => t.kind === 'direct'),
    ...threads.filter((t) => t.kind === 'keyword'),
  ];
  const direct = ordered.filter((t) => t.kind === 'direct').length;
  return (
    <section className="ifocus-threads" aria-labelledby="ifocus-threads">
      <h3 id="ifocus-threads" className="label">
        vault · threads touching #{issue}
      </h3>
      {ordered.length > 0 && (
        <ul>
          {ordered.map((t) => (
            <li key={t.note.path} data-kind={t.kind}>
              <span className="ifocus-kind">
                {t.kind === 'direct' ? '● direct' : '○ keyword'}
                {t.kind === 'direct' && t.via === 'title' && ' · named in title'}
              </span>
              <Link
                className="ifocus-note"
                to={noteHref(projectId, t.note)}
                title="Open in the Vault tab"
              >
                {t.note.cloudOnly && <span aria-label="cloud only">░ </span>}
                {t.note.title}
              </Link>
              {t.terms && t.terms.length > 0 && (
                <span className="ifocus-terms">shares “{t.terms.join('”, “')}”</span>
              )}
              {t.note.cloudOnly && (
                <span className="ifocus-terms">cloud-only: matched by its title alone</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="ifocus-quiet">
        {state.status === 'loading'
          ? 'Reading the Vault…'
          : state.status === 'error'
            ? `Couldn't read the Vault: ${state.error}`
            : threadsFootnote(direct, ordered.length - direct, answer!.terms, answer!.cloudOnly)}
      </p>
    </section>
  );
}

/** One quiet line under the threads: what was searched for, and what couldn't be seen. */
function threadsFootnote(direct: number, keyword: number, terms: string[], cloudOnly: number) {
  const parts = [
    direct + keyword === 0 ? 'No notes mention this issue yet.' : null,
    terms.length > 0
      ? `Keywords: ${terms.join(', ')}${keyword === 0 ? ' (no other notes use them)' : ''}.`
      : 'No word in the title is rare enough to search for.',
    cloudOnly > 0
      ? `${cloudOnly} of this project's notes are cloud-only, so only their titles were searched.`
      : null,
  ];
  return parts.filter(Boolean).join(' ');
}
