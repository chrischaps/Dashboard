import { Link } from 'react-router';
import {
  localPresentation,
  mergePresentations,
  presentationPlace,
  type IssueDetail,
  type Presentation,
  type PresentationSource,
} from '@signal/shared';
import { notePath } from '../vault/links';
import type { DetailState } from './useIssueDetail';
import type { ThreadsState } from './threads';

/**
 * The pages that show this issue's change: every task ends with one, linked from the issue's
 * comments, the PR that closed it, or the Vault note about it. signald finds the GitHub ones with
 * the issue (`IssueDetail.presentations`) and the Vault ones with its direct threads; this puts
 * them in one list. Each opens in its own tab: a page saved to OneDrive from signald (#318), an
 * older claude.ai Artifact on claude.ai, where the user is signed in.
 */
export function issuePresentations(
  detail: IssueDetail | null,
  threads: ThreadsState,
): Presentation[] {
  const fromNotes =
    threads.status === 'ok'
      ? threads.threads.threads.flatMap((t) =>
          t.presentations
            ? [
                {
                  source: {
                    kind: 'note',
                    name: t.note.title,
                    url: null,
                    notePath: t.note.path,
                    at: t.note.date,
                  } satisfies PresentationSource,
                  links: t.presentations,
                },
              ]
            : [],
        )
      : [];
  // GitHub's come merged already; spread back to one entry per source, they merge again here.
  const fromGithub = (detail?.presentations ?? []).flatMap((p) =>
    p.sources.map((source) => ({ source, links: [{ url: p.url, label: p.label }] })),
  );
  return mergePresentations([...fromGithub, ...fromNotes]);
}

export function Presentations({
  projectId,
  issue,
  detail,
  threads,
}: {
  projectId: string;
  issue: number;
  detail: DetailState;
  threads: ThreadsState;
}) {
  const list = issuePresentations(detail.detail, threads);
  const looking = detail.status === 'loading' || threads.status === 'loading';
  return (
    <section className="ifocus-decks" aria-labelledby="ifocus-decks" aria-busy={looking}>
      <h3 id="ifocus-decks" className="label">
        presentations{list.length > 0 && ` · ${list.length}`}
      </h3>
      {list.length > 0 && (
        <ol>
          {list.map((p, i) => (
            <li key={p.url}>
              <a
                className="ifocus-deck"
                href={p.url}
                target="_blank"
                rel="noreferrer noopener"
                title={
                  localPresentation(p.url)
                    ? `Open ${localPresentation(p.url)!.file} from OneDrive`
                    : 'Open the presentation on claude.ai'
                }
              >
                <span className="ifocus-slide" aria-hidden="true">
                  <span className="ifocus-slide-n">{String(i + 1).padStart(2, '0')}</span>
                  <span className="ifocus-slide-lines" />
                </span>
                <span className="ifocus-deck-text">
                  <span className="ifocus-deck-label">{p.label}</span>
                  <span className="ifocus-deck-id">{presentationPlace(p.url)} ↗</span>
                </span>
              </a>
              <span className="ifocus-deck-from">
                from{' '}
                {p.sources.map((s, j) => (
                  <span key={`${s.kind}:${s.url ?? s.notePath}`}>
                    {j > 0 && ', '}
                    <Source source={s} projectId={projectId} />
                  </span>
                ))}
                {p.sources[0]?.at && ` · ${day(p.sources[0].at)}`}
              </span>
            </li>
          ))}
        </ol>
      )}
      {list.length === 0 && (
        <p className="ifocus-quiet">
          {looking
            ? 'Looking in its comments, its PRs and the Vault…'
            : detail.status === 'error'
              ? "GitHub didn't answer, and no Vault note on it links a presentation."
              : `No presentation is linked from #${issue}'s comments, the PRs that closed it, or its Vault notes yet.`}
        </p>
      )}
      {detail.status === 'error' && list.length > 0 && (
        <p className="ifocus-quiet">GitHub didn't answer, so these are the Vault's alone.</p>
      )}
    </section>
  );
}

/** Where a presentation was linked: on GitHub, or a note in the Vault tab. */
function Source({ source, projectId }: { source: PresentationSource; projectId: string }) {
  if (source.notePath)
    return (
      <Link to={notePath(projectId, source.notePath)} title={source.name}>
        a Vault note
      </Link>
    );
  return source.url ? (
    <a href={source.url} target="_blank" rel="noreferrer noopener">
      {source.name}
    </a>
  ) : (
    <>{source.name}</>
  );
}

const day = (iso: string) =>
  new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
