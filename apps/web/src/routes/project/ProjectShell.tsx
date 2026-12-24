import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { issueKey, pullKey } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { Pane } from '../../ui/Pane';
import { waitingWords } from '../../ui/waiting';
import { age, ciLabel } from '../field/model';
import { projectHeader, tabCounts } from './model';
import { ISSUE_PARAM, PR_PARAM, parseIssueParam, projectPath, type ProjectTabKey } from './route';
import { openRequest } from '../../actions/request/request';
import {
  IssueFocusSlot,
  PROJECT_TABS,
  PrFocusSlot,
  ProjectDockSlot,
  RequestWorkSlot,
} from './seams';
import { isTyping } from '../../keys/typing';
import { SourceLine } from '../../ui/Freshness';

/**
 * One project, pulled forward (DESIGN.md §4, mock-up `D-Project`): the header (name, branch,
 * CI, last commit, worktrees), the tab bar, then the tab's body from `PROJECT_TABS`. Issue
 * focus sits over all of it while `?issue=N` is set, PR focus (#79) while `?pr=N` is.
 */
export function ProjectShell({
  projectId,
  tab,
  onClose,
  closing,
}: {
  projectId: string;
  tab: ProjectTabKey;
  onClose: () => void;
  closing: boolean;
}) {
  const navigate = useNavigate();
  const state = useSignal((s) => s.state);
  const link = useSignal((s) => s.link);
  const [now] = useState(() => Date.now());
  const head = useMemo(() => projectHeader(state, projectId, now), [state, projectId, now]);
  const counts = useMemo(() => tabCounts(state, projectId), [state, projectId]);
  const [params, setParams] = useSearchParams();
  const issue = parseIssueParam(params.get(ISSUE_PARAM));
  const pr = parseIssueParam(params.get(PR_PARAM));
  const tabs = useRef<HTMLDivElement>(null);

  const drop = (param: string) => () =>
    setParams(
      (p) => {
        p.delete(param);
        return p;
      },
      { replace: true },
    );
  const closeIssue = drop(ISSUE_PARAM);
  const closePr = drop(PR_PARAM);

  // Esc steps back one layer: PR focus, then Issue focus, then the shell itself.
  // R opens Request Work (#107), from anywhere in the shell but a text field.
  useEffect(() => {
    if (closing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target)) return;
      if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey && head) {
        e.preventDefault();
        openRequest(projectId);
        return;
      }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (pr !== null) closePr();
      else if (issue !== null) closeIssue();
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Land on the open tab, so the arrow keys work straight away.
  useEffect(() => {
    tabs.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.focus({ preventScroll: true });
    // Only when the shell (or its project) opens, not on every tab change.
  }, [projectId]);

  const go = (key: ProjectTabKey) => void navigate(projectPath(projectId, key), { replace: true });

  // Tabs: ← → (and Home / End) move and select; Tab leaves the bar for the body.
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = PROJECT_TABS.findIndex((t) => t.key === tab);
    const n = PROJECT_TABS.length;
    const to =
      e.key === 'ArrowRight'
        ? (i + 1) % n
        : e.key === 'ArrowLeft'
          ? (i - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    const next = PROJECT_TABS[to]!;
    go(next.key);
    tabs.current?.querySelector<HTMLElement>(`#pshell-tab-${next.key}`)?.focus();
  };

  const toField = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onClose();
  };

  const ci = head && ciLabel(head.ci);
  const current = PROJECT_TABS.find((t) => t.key === tab) ?? PROJECT_TABS[0]!;
  const Body = current.Tab;

  return (
    <div className="pshell">
      <header className="pshell-head">
        <a href="/" className="wordmark pshell-home" onClick={toField}>
          SIGNAL
        </a>
        <span className="pshell-slash" aria-hidden="true">
          /
        </span>
        <h1 className="pshell-name">{head?.name ?? projectId}</h1>
        {head && (
          <span className="label pshell-meta">
            {[
              head.branch,
              ci?.text,
              head.touchedAt && `last touch ${age(head.days)}`,
              `${head.worktrees} ${head.worktrees === 1 ? 'worktree' : 'worktrees'}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
        <span className="pshell-gap" />
        {head && head.needs > 0 && <span className="pshell-needs">◆ {head.needs} need you</span>}
        {head?.href && (
          <a className="label pshell-out" href={head.href} target="_blank" rel="noreferrer">
            github ↗
          </a>
        )}
        <button type="button" className="chip pshell-back" onClick={onClose}>
          <span>
            ← field<span className="key-hint"> · esc</span>
          </span>
        </button>
      </header>

      <div className="pshell-tabbar">
        <div
          ref={tabs}
          className="pshell-tabs"
          role="tablist"
          aria-label={`${head?.name ?? projectId} views`}
          onKeyDown={onTabKey}
        >
          {PROJECT_TABS.map((t) => {
            const selected = t.key === tab;
            const count = counts[t.key];
            return (
              <button
                key={t.key}
                id={`pshell-tab-${t.key}`}
                type="button"
                role="tab"
                className="pshell-tab"
                aria-selected={selected}
                aria-controls="pshell-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => go(t.key)}
              >
                {t.label}
                {count !== undefined && <span className="pshell-tab-count">{count}</span>}
              </button>
            );
          })}
        </div>
        {head && (
          <div className="pshell-acts">
            <RequestWorkSlot projectId={projectId} />
            <ProjectDockSlot projectId={projectId} />
          </div>
        )}
      </div>

      <section
        id="pshell-panel"
        className="pshell-panel"
        role="tabpanel"
        aria-labelledby={`pshell-tab-${current.key}`}
      >
        {head ? (
          <>
            {/* #31: how old this tab's data is, and what's wrong when a source fails. */}
            <SourceLine sources={current.sources} />
            <Body projectId={projectId} />
          </>
        ) : (
          <Pane title={link === 'live' ? 'no such project' : waitingWords(link)}>
            <span className="label">{projectId}</span>
          </Pane>
        )}
      </section>

      {/* Keyed, so going straight from one PR or issue to another starts a fresh pane: a note
          typed for one, its open step or its outcome never shows on the next (#329). */}
      {head && issue !== null && pr === null && (
        <IssueFocusSlot
          key={issueKey(projectId, issue)}
          projectId={projectId}
          issue={issue}
          onClose={closeIssue}
        />
      )}
      {head && pr !== null && (
        <PrFocusSlot key={pullKey(projectId, pr)} projectId={projectId} pr={pr} onClose={closePr} />
      )}
    </div>
  );
}
