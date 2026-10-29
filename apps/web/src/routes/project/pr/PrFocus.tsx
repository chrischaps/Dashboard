import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation } from 'react-router';
import {
  checkRank,
  findPresentations,
  pullKey,
  pullSession,
  type PullCheck,
  type PullComment,
  type PullDetail,
  type PullRequest,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { Button, asksFirst } from '../../../ui/primitives';
import { age, webUrl } from '../../field/model';
import { Markdown } from '../focus/Markdown';
import { ISSUE_PARAM, projectPath } from '../route';
import { PR_ACTIONS } from './actions';
import { Diff } from './Diff';
import { fileAt, layoutFiles, type FileLayout } from './layout';
import { usePullDetail } from './usePullDetail';
import '../focus/focus.css';
import './pr.css';

const DAY = 86_400_000;

/**
 * PR focus (#79): one pull request over the project shell, with what approving it needs in one
 * scroll, in the order it's read: why it exists, the page that shows the change, whether CI
 * agrees, what it changed, and what was said. The headline (title, state, +/−) comes from the
 * snapshot and paints at once; the rest is fetched from signald as the pane opens.
 *
 * Keys: `j` / `k` step through the changed files, `o` opens the PR on GitHub; Esc (the shell's)
 * closes it.
 */
export function PrFocus({
  projectId,
  pr,
  onClose,
}: {
  projectId: string;
  pr: number;
  onClose: () => void;
}) {
  const known = useSignal((s) => s.state.pulls[pullKey(projectId, pr)]);
  const project = useSignal((s) => s.state.projects[projectId]);
  const sessions = useSignal((s) => s.state.sessions);
  const worktrees = useSignal((s) => s.state.worktrees);
  const loaded = usePullDetail(projectId, pr);
  const detail = loaded.detail;
  const [now] = useState(() => Date.now());
  const dialog = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const diffBox = useRef<HTMLDivElement>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState(-1);

  useMark(pr, detail);

  // The dialog takes focus as it opens, so Tab starts inside it and j/k work at once.
  useEffect(() => dialog.current?.querySelector<HTMLElement>('.ifocus-close')?.focus(), []);

  const layout = useMemo(
    () => (detail ? layoutFiles(detail.files, unfolded) : []),
    [detail, unfolded],
  );
  const fold = useCallback(
    (path: string) =>
      setUnfolded((was) => {
        const next = new Set(was);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    [],
  );

  const web = webUrl(project?.remote ?? null);
  const href = detail?.url ?? known?.url ?? (web ? `${web}/pull/${pr}` : null);
  const title = detail?.title ?? known?.title ?? null;
  const state = detail?.state ?? known?.state;
  const headSha = detail?.headSha ?? known?.headSha ?? null;
  const session = known ? pullSession(known, sessions, worktrees) : null;

  /**
   * The file at the top of the view, the one whose sticky header is showing: a binary search
   * over the boxes' tops in the scroller's content (the scroller is their offsetParent).
   */
  const fileInView = useCallback(
    () =>
      fileAt(
        Array.from(diffBox.current?.children ?? [], (el) => (el as HTMLElement).offsetTop),
        (scroller.current?.scrollTop ?? 0) + 40,
      ),
    [],
  );

  const goToFile = useCallback((i: number) => {
    const s = scroller.current;
    const box = diffBox.current?.children[i] as HTMLElement | undefined;
    if (!s || !box) return;
    setCurrent(i);
    s.scrollTo({ top: box.offsetTop - 8 });
  }, []);

  // Which file the reader is in, for j/k and the file list's marker: one binary search over
  // the boxes' tops a frame while scrolling.
  useEffect(() => {
    const s = scroller.current;
    if (!s || layout.length === 0) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setCurrent(fileInView()));
    };
    s.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      s.removeEventListener('scroll', onScroll);
    };
  }, [layout, fileInView]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === 'j' || e.key === 'k') {
        if (layout.length === 0) return;
        e.preventDefault();
        const at = fileInView();
        goToFile(
          e.key === 'j' ? Math.min(layout.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1),
        );
      } else if (e.key === 'o' && href) {
        e.preventDefault();
        globalThis.open?.(href, '_blank', 'noopener,noreferrer');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [layout, goToFile, fileInView, href]);

  const meta = [
    state === 'open' ? (detail?.isDraft || known?.isDraft ? '◇ draft' : '◇ open') : null,
    state === 'merged' ? '■ merged' : state === 'closed' ? '□ closed' : null,
    known || detail
      ? `+${(detail ?? known)!.additions} −${(detail ?? known)!.deletions} · ${
          detail?.files.length ?? known?.changedFiles
        } files`
      : null,
    headSha ? `head ${headSha.slice(0, 7)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  const failing =
    detail?.checks.some((c) => c.outcome === 'failure') ?? known?.checks === 'failure';

  return (
    <div
      className="pshell-focus ifocus-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prfocus-title"
      ref={dialog}
      onClick={backdrop}
    >
      <Pane
        title={`${project?.name ?? projectId} · PR #${pr}`}
        meta={meta || 'loading…'}
        tone={failing || known?.mergeable === 'conflicting' ? 'attention' : 'signal'}
        className="ifocus prfocus"
      >
        <div className="ifocus-head">
          <h2 id="prfocus-title" className="ifocus-title">
            {title ?? `#${pr}`}
          </h2>
          <Button variant="ghost" className="ifocus-close" onClick={onClose}>
            close · esc
          </Button>
        </div>

        <div
          className="prfocus-scroll"
          ref={scroller}
          data-head-sha={headSha ?? undefined}
          aria-busy={loaded.status === 'loading'}
        >
          <Why
            projectId={projectId}
            pr={pr}
            known={known ?? null}
            detail={detail}
            loaded={loaded}
            session={session}
            href={href}
            now={now}
          />
          <PresentationCard detail={detail} known={known ?? null} loading={!detail} />
          <Checks detail={detail} known={known ?? null} />
          <section className="prfocus-section" aria-labelledby="prfocus-diff">
            <h3 id="prfocus-diff" className="prfocus-h">
              <span className="prfocus-num">04</span> the diff
              {detail && (
                <span className="prfocus-sub">
                  {detail.files.length} files · +{detail.additions} −{detail.deletions} · against{' '}
                  {detail.baseRef} · <kbd>j</kbd> <kbd>k</kbd> step through files
                </span>
              )}
            </h3>
            {detail ? (
              <>
                {detail.diffError && (
                  <p className="prfocus-warn">
                    GitHub didn't send the diff ({detail.diffError}). The files are listed; read the
                    lines on GitHub.
                  </p>
                )}
                {detail.filesTruncated && (
                  <p className="prfocus-warn">
                    GitHub lists the first 100 files; the rest come from the diff alone.
                  </p>
                )}
                <FileList layout={layout} current={current} onPick={goToFile} />
                <Diff
                  ref={diffBox}
                  layout={layout}
                  scroller={scroller}
                  current={current}
                  onFold={fold}
                />
              </>
            ) : (
              <Loading loaded={loaded} what="the diff" />
            )}
          </section>
          <Conversation
            detail={detail}
            loaded={loaded}
            now={now}
            onLine={(path) => {
              const i = layout.findIndex((f) => f.file.path === path);
              if (i >= 0) goToFile(i);
            }}
          />
        </div>
      </Pane>
    </div>
  );
}

type Loaded = ReturnType<typeof usePullDetail>;

function Loading({ loaded, what }: { loaded: Loaded; what: string }) {
  return loaded.status === 'error' ? (
    <p className="ifocus-error">
      <span className="label">couldn't read {what}</span>
      <span>{loaded.error}</span>
    </p>
  ) : (
    <p className="label ifocus-loading">reading {what} from github…</p>
  );
}

/** 01 · why: the body, the issue it closes, the session that opened it, the actions. */
function Why({
  projectId,
  pr,
  known,
  detail,
  loaded,
  session,
  href,
  now,
}: {
  projectId: string;
  pr: number;
  known: PullRequest | null;
  detail: PullDetail | null;
  loaded: Loaded;
  session: ReturnType<typeof pullSession>;
  href: string | null;
  now: number;
}) {
  const { pathname } = useLocation();
  const issues = useSignal((s) => s.state.issues);
  const closes = known?.closes.length
    ? known.closes
    : detail?.closes.length
      ? detail.closes
      : known?.issueN
        ? [known.issueN]
        : [];
  const opened = detail?.createdAt ?? known?.createdAt;
  const target = { projectId, pr, detail };
  // `#N` in the body opens Issue focus over the same tab, closing PR focus.
  const issueTo = (n: number) => ({ pathname, search: `?${ISSUE_PARAM}=${n}` });

  return (
    <section className="prfocus-section prfocus-why" aria-labelledby="prfocus-why">
      <h3 id="prfocus-why" className="prfocus-h">
        <span className="prfocus-num">01</span> why
      </h3>
      <div className="prfocus-why-grid">
        <article className="prfocus-body" aria-label="Pull request body">
          {detail ? (
            detail.body.trim() ? (
              <Markdown source={detail.body} issueTo={issueTo} />
            ) : (
              <p className="label">no description</p>
            )
          ) : (
            <Loading loaded={loaded} what="the description" />
          )}
        </article>
        <aside className="prfocus-facts">
          <dl>
            <dt className="label">closes</dt>
            <dd>
              {closes.length === 0 && <span className="prfocus-quiet">no issue</span>}
              {closes.map((n) => (
                <Link key={n} className="prfocus-issue" to={issueTo(n)} title="Open in Issue focus">
                  #{n} {issues[`${projectId}#${n}`]?.title ?? ''}
                </Link>
              ))}
            </dd>
            <dt className="label">session</dt>
            <dd>
              {session ? (
                <Link
                  className="prfocus-session"
                  to={projectPath(projectId, 'sessions')}
                  data-status={session.status}
                  title="Open the Sessions tab"
                >
                  <span className="prfocus-dot" aria-hidden="true" />
                  {session.name} · {session.status}
                </Link>
              ) : (
                <span className="prfocus-quiet">no session here</span>
              )}
            </dd>
            {(detail ?? known) && (
              <>
                <dt className="label">branch</dt>
                <dd className="prfocus-mono">
                  {(detail ?? known)!.headRef} → {(detail ?? known)!.baseRef}
                </dd>
                <dt className="label">head</dt>
                <dd className="prfocus-mono" title={(detail ?? known)!.headSha}>
                  {(detail ?? known)!.headSha.slice(0, 12)}
                </dd>
              </>
            )}
            {known && (
              <>
                <dt className="label">merge</dt>
                <dd data-tone={known.mergeable === 'conflicting' ? 'attention' : undefined}>
                  {known.mergeable === 'conflicting'
                    ? 'conflicts with ' + known.baseRef
                    : known.mergeState}
                </dd>
              </>
            )}
            {opened && (
              <>
                <dt className="label">opened</dt>
                <dd>
                  {age((now - Date.parse(opened)) / DAY)} ago
                  {detail?.author ? ` by ${detail.author}` : ''}
                </dd>
              </>
            )}
          </dl>
          <div className="prfocus-actions">
            {PR_ACTIONS.map((a) => (
              <Button
                key={a.key}
                variant="ghost"
                className="ifocus-action"
                aria-disabled={a.run ? undefined : true}
                title={a.run ? undefined : a.pending}
                onClick={() => a.run?.(target)}
              >
                <span>{asksFirst(a.label, a.asks)}</span>
                {a.pending && <span className="ifocus-soon">{a.pending}</span>}
              </Button>
            ))}
            {href && (
              <a
                className="button ifocus-action ifocus-github"
                data-variant="primary"
                href={href}
                target="_blank"
                rel="noreferrer noopener"
              >
                Open on GitHub ↗ <kbd>o</kbd>
              </a>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}

/**
 * 02 · the presentation. claude.ai won't be framed (`frame-ancestors 'self'`), so it's a card
 * that opens it in its own tab, signed in. Its absence is said plainly: every task ends with
 * one, so a PR without it isn't finished.
 */
function PresentationCard({
  detail,
  known,
  loading,
}: {
  detail: PullDetail | null;
  known: PullRequest | null;
  loading: boolean;
}) {
  const found = detail ? findPresentations(detail.body, undefined, detail.title) : [];
  const url = found[0]?.url ?? known?.presentation ?? null;
  const label = found[0]?.label ?? 'The presentation';
  return (
    <section className="prfocus-section" aria-labelledby="prfocus-pres">
      <h3 id="prfocus-pres" className="prfocus-h">
        <span className="prfocus-num">02</span> the presentation
      </h3>
      {url ? (
        <a className="prfocus-pres" href={url} target="_blank" rel="noreferrer noopener">
          <span className="prfocus-pres-label">{label}</span>
          <span className="prfocus-pres-url">{url.replace(/^https:\/\//, '')}</span>
          <span className="prfocus-pres-go">open in a new tab ↗</span>
        </a>
      ) : loading ? (
        <p className="label ifocus-loading">looking for it…</p>
      ) : (
        <p className="prfocus-missing">
          <span className="label">◆ no presentation linked</span>
          <span>
            Every task ends with a page that shows its change. This PR's body links none, so ask the
            agent for it before merging.
          </span>
        </p>
      )}
      {found.length > 1 && (
        <ul className="prfocus-more">
          {found.slice(1).map((p) => (
            <li key={p.url}>
              <a href={p.url} target="_blank" rel="noreferrer noopener">
                {p.label} ↗
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const OUTCOME_MARK: Record<PullCheck['outcome'], string> = {
  failure: '✕',
  pending: '◌',
  cancelled: '⊘',
  success: '✓',
  neutral: '·',
  skipped: '–',
};

/** 03 · checks, failing first, each with its time and its log. */
function Checks({ detail, known }: { detail: PullDetail | null; known: PullRequest | null }) {
  const sorted = useMemo(
    () => (detail ? [...detail.checks].sort((a, b) => checkRank(a) - checkRank(b)) : []),
    [detail],
  );
  const failed = sorted.filter((c) => c.outcome === 'failure').length;
  return (
    <section className="prfocus-section" aria-labelledby="prfocus-checks">
      <h3 id="prfocus-checks" className="prfocus-h">
        <span className="prfocus-num">03</span> checks
        {detail && sorted.length > 0 && (
          <span className="prfocus-sub">
            {failed > 0 ? `${failed} failing · ` : ''}
            {sorted.filter((c) => c.outcome === 'success').length} of {sorted.length} passed
          </span>
        )}
      </h3>
      {!detail ? (
        known?.checks ? (
          <p className="label">rollup: {known.checks}</p>
        ) : (
          <p className="label ifocus-loading">reading the checks…</p>
        )
      ) : sorted.length === 0 ? (
        <p className="prfocus-quiet">No checks ran on {detail.headSha.slice(0, 7)}.</p>
      ) : (
        <ul className="prfocus-checks">
          {sorted.map((c, i) => (
            <li key={`${c.name}-${i}`} data-outcome={c.outcome}>
              <span className="prfocus-check-mark" aria-label={c.outcome}>
                {OUTCOME_MARK[c.outcome]}
              </span>
              <span className="prfocus-check-name">
                {c.workflow && <span className="prfocus-quiet">{c.workflow} / </span>}
                {c.name}
              </span>
              <span className="prfocus-check-time">{duration(c)}</span>
              {c.url ? (
                <a href={c.url} target="_blank" rel="noreferrer noopener">
                  log ↗
                </a>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function duration(c: PullCheck): string {
  if (!c.startedAt) return c.outcome === 'pending' ? 'waiting' : '';
  const end = c.completedAt ? Date.parse(c.completedAt) : Date.now();
  const s = Math.max(0, Math.round((end - Date.parse(c.startedAt)) / 1000));
  const text = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return c.completedAt ? text : `${text} so far`;
}

/** The changed files at a glance: +/− as a bar, folded ones dimmed. A click jumps to the file. */
function FileList({
  layout,
  current,
  onPick,
}: {
  layout: FileLayout[];
  current: number;
  onPick: (i: number) => void;
}) {
  const most = Math.max(1, ...layout.map((f) => f.file.additions + f.file.deletions));
  return (
    <ol className="prfiles" aria-label="Changed files">
      {layout.map((f, i) => {
        const { additions: a, deletions: d } = f.file;
        return (
          <li
            key={f.file.path}
            data-current={i === current || undefined}
            data-folded={!f.shown || undefined}
          >
            <button type="button" onClick={() => onPick(i)} title={f.file.path}>
              <span className="prfiles-path">
                <bdi>{f.file.path}</bdi>
              </span>
              <span className="prfiles-n prdiff-add">+{a}</span>
              <span className="prfiles-n prdiff-del">−{d}</span>
              <span className="prfiles-bar" aria-hidden="true">
                <span className="prfiles-a" style={{ width: `${(a / most) * 100}%` }} />
                <span className="prfiles-d" style={{ width: `${(d / most) * 100}%` }} />
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** 05 · the conversation, newest last. A line comment's place jumps to its file. */
function Conversation({
  detail,
  loaded,
  now,
  onLine,
}: {
  detail: PullDetail | null;
  loaded: Loaded;
  now: number;
  onLine: (path: string) => void;
}) {
  const { pathname } = useLocation();
  const issueTo = (n: number) => ({ pathname, search: `?${ISSUE_PARAM}=${n}` });
  return (
    <section className="prfocus-section" aria-labelledby="prfocus-talk">
      <h3 id="prfocus-talk" className="prfocus-h">
        <span className="prfocus-num">05</span> conversation
        {detail && <span className="prfocus-sub">{detail.conversation.length} · newest last</span>}
      </h3>
      {!detail ? (
        <Loading loaded={loaded} what="the conversation" />
      ) : detail.conversation.length === 0 ? (
        <p className="prfocus-quiet">Nothing said yet.</p>
      ) : (
        <ol className="prtalk">
          {detail.conversation.map((c, i) => (
            <li key={`${c.url ?? ''}-${i}`} data-kind={c.kind}>
              <header className="label">
                <span>{c.author ?? 'someone'}</span>
                <span>{talkKind(c)}</span>
                {c.kind === 'line' && c.path && (
                  <button type="button" className="prtalk-place" onClick={() => onLine(c.path!)}>
                    {c.path}
                    {c.line ? `:${c.line}` : ''}
                  </button>
                )}
                <span>{age((now - Date.parse(c.at)) / DAY)} ago</span>
                {c.url && (
                  <a href={c.url} target="_blank" rel="noreferrer noopener">
                    ↗
                  </a>
                )}
              </header>
              {c.body.trim() && <Markdown source={c.body} issueTo={issueTo} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function talkKind(c: PullComment): string {
  if (c.kind === 'review')
    return c.verdict === 'approved' ? 'approved' : (c.verdict?.replace('_', ' ') ?? 'reviewed');
  return c.kind === 'line' ? 'on a line' : 'commented';
}

/**
 * Times PR focus with the User Timing API: `prfocus:open` as it mounts, and the measure
 * `prfocus:first-diff` once the fetched PR has painted (the frame after it lands). Read them
 * with `performance.getEntriesByName('prfocus:first-diff')`.
 */
function useMark(pr: number, detail: PullDetail | null) {
  const painted = useRef(false);
  useEffect(() => {
    performance.mark('prfocus:open', { detail: { pr } });
    painted.current = false;
  }, [pr]);
  useEffect(() => {
    if (!detail || painted.current) return;
    painted.current = true;
    // Not cancelled on cleanup: StrictMode's second run would skip it and nothing would be timed.
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        performance.measure('prfocus:first-diff', { start: 'prfocus:open', detail: { pr } }),
      ),
    );
  }, [detail, pr]);
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
