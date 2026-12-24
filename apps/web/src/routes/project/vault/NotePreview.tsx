import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { Markdown } from '../focus/Markdown';
import { ISSUE_PARAM, projectPath } from '../route';
import { notePath, wikiTargets, withNote } from './links';
import { dayLabel, noteDay } from './timeline';
import { useNote } from './useNote';

/**
 * The open note (#20): its markdown drawn safely by #17's `Markdown` (React elements only, no
 * HTML from the note ever becomes markup), with `[[wiki links]]` resolved by signald to notes
 * and opened here, `#N` opening Issue focus over the tab, and a button that opens the note in
 * Obsidian. A cloud-only note shows its title and stays in the cloud: Signal never reads it.
 */
export function NotePreview({ projectId, path }: { projectId: string; path: string | null }) {
  const note = useSignal((s) => (path ? s.state.notes[path] : undefined));
  const owner = useSignal((s) => (note?.projectId ? s.state.projects[note.projectId] : undefined));
  const [params] = useSearchParams();
  const state = useNote(path);
  const answer = state.answer;
  const targets = useMemo(() => wikiTargets(answer?.links ?? []), [answer]);

  if (!path) {
    return (
      <Pane title="Note" className="vault-preview">
        <p className="vault-quiet">Pick a note from the river or the list.</p>
      </Pane>
    );
  }

  const shown = answer?.note ?? note;
  const title = shown?.title ?? path.split('/').pop()!.replace(/\.md$/i, '');
  const cloud = answer ? answer.state === 'cloud-only' : (note?.cloudOnly ?? false);

  const issueTo = (n: number) => {
    const next = withNote(params, path);
    next.set(ISSUE_PARAM, String(n));
    return { search: `?${next}` };
  };

  return (
    <Pane
      title="Note"
      className="vault-preview"
      meta={
        <>
          {shown && dayLabel(noteDay(shown))}
          {shown?.projectId && shown.projectId !== projectId && (
            <>
              {' · from '}
              <Link to={projectPath(shown.projectId, 'vault')}>
                {owner?.name ?? shown.projectId}
              </Link>
            </>
          )}
          {state.status === 'loading' && answer === null && ' · reading…'}
        </>
      }
    >
      <header className="vnote-head">
        <h2 className="vnote-title">
          {cloud && (
            <span className="vault-cloud-mark" role="img" aria-label="in the cloud, not downloaded">
              ░{' '}
            </span>
          )}
          {title}
        </h2>
        <span className="vnote-actions">
          {answer ? (
            <a
              className="button vnote-obsidian"
              data-variant="primary"
              href={answer.obsidian}
              title={answer.obsidian}
            >
              {answer.obsidianOpens === 'note' ? 'Open in Obsidian' : 'Find in Obsidian'}
            </a>
          ) : (
            <span className="button vnote-obsidian" data-variant="ghost" aria-disabled="true">
              Open in Obsidian
            </span>
          )}
          {answer?.obsidianOpens === 'search' && (
            <span className="vnote-why">
              Its name has a #, which Obsidian’s links can’t carry, so this opens Obsidian’s search
              on exactly this note.
            </span>
          )}
        </span>
      </header>

      {state.status === 'error' ? (
        <p className="vault-quiet">Couldn’t read this note: {state.error}</p>
      ) : answer?.state === 'cloud-only' ? (
        <div className="vnote-cloud">
          <span className="vnote-cloud-field" aria-hidden="true">
            ░░░░░░░░░░░░░░░░░░░░░░░░
          </span>
          <p>
            <strong>In the cloud, not downloaded.</strong> Your sync app keeps this note online
            only, so Signal lists it by its title and never opens it: reading it would download it.
          </p>
          <p className="vault-quiet">Open it in Obsidian to bring it down and read it there.</p>
        </div>
      ) : answer?.state === 'ok' ? (
        <>
          {answer.frontmatter && Object.keys(answer.frontmatter).length > 0 && (
            <dl className="vnote-front">
              {Object.entries(answer.frontmatter).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{Array.isArray(v) ? v.join(', ') : String(v)}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="vnote-body">
            {answer.body.trim() ? (
              <Markdown
                source={answer.body}
                issueTo={issueTo}
                wiki={(w, key) => {
                  const to = targets.get(w.target.toLowerCase());
                  if (to)
                    return (
                      <Link
                        key={key}
                        className="md-wiki"
                        to={notePath(projectId, to)}
                        title={w.target}
                      >
                        {w.embed ? `↳ ${w.label}` : w.label}
                      </Link>
                    );
                  return (
                    <span
                      key={key}
                      className="md-wiki"
                      data-missing
                      title={to === null ? `No note called “${w.target}” in the Vault` : w.raw}
                    >
                      {w.embed ? `embed: ${w.label}` : w.label}
                    </span>
                  );
                }}
              />
            ) : (
              <p className="vault-quiet">This note is empty.</p>
            )}
          </div>
        </>
      ) : null}
    </Pane>
  );
}
