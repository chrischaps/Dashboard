import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { issueKey } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { Button, Chip } from '../../../ui/primitives';
import { age, webUrl } from '../../field/model';
import { NEEDS_DECISION } from '../../field/needs';
import { ISSUE_ACTIONS } from './actions';
import { Markdown } from './Markdown';
import { useIssueNotes, VAULT_THREADS_LIVE, type IssueThread } from './threads';
import { useIssueDetail } from './useIssueDetail';
import './focus.css';

const DAY = 86_400_000;

/**
 * Issue focus (#17, DESIGN.md §4): one issue over the project shell, with what deciding needs
 * in one place. The title, state and labels come from the snapshot and paint at once; the body
 * and comment count are fetched from signald as it opens. Beside the body: the Vault's threads
 * on this issue (#19 fills them) and the actions (Open in GitHub now, the rest with M4).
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
  const loaded = useIssueDetail(projectId, issue);
  const threads = useIssueNotes(projectId, issue);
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

  const meta = [
    state ? (state === 'open' ? '◇ open' : '■ closed') : null,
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
            close · esc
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
            <Threads threads={threads} issue={issue} />
            <section className="ifocus-actions" aria-labelledby="ifocus-actions">
              <h3 id="ifocus-actions" className="label">
                act
              </h3>
              {ISSUE_ACTIONS.map((a) => (
                <Button
                  key={a.key}
                  variant="ghost"
                  className="ifocus-action"
                  aria-disabled={a.run ? undefined : true}
                  title={a.run ? undefined : a.pending}
                  onClick={() => a.run?.(target)}
                >
                  <span>{a.label}</span>
                  {!a.run && <span className="ifocus-soon">{a.pending}</span>}
                </Button>
              ))}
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

/** What the Vault knows: direct threads, then keyword ones, each marked as which it is. */
function Threads({ threads, issue }: { threads: IssueThread[]; issue: number }) {
  const ordered = [
    ...threads.filter((t) => t.kind === 'direct'),
    ...threads.filter((t) => t.kind === 'keyword'),
  ];
  return (
    <section className="ifocus-threads" aria-labelledby="ifocus-threads">
      <h3 id="ifocus-threads" className="label">
        vault · threads touching #{issue}
      </h3>
      {ordered.length > 0 ? (
        <ul>
          {ordered.map((t) => (
            <li key={t.note.path} data-kind={t.kind}>
              <span className="ifocus-kind">{t.kind === 'direct' ? '● direct' : '○ keyword'}</span>
              <span className="ifocus-note">
                {t.note.cloudOnly && <span aria-label="cloud only">░ </span>}
                {t.note.title}
              </span>
              {t.terms && t.terms.length > 0 && (
                <span className="ifocus-terms">{t.terms.join(', ')}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ifocus-quiet">
          {VAULT_THREADS_LIVE
            ? 'No notes mention this issue yet.'
            : 'Vault links arrive with M3 (#19).'}
        </p>
      )}
    </section>
  );
}
