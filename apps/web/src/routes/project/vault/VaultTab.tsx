import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import type { Note } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { emptyWords, useFreshness } from '../../../ui/Freshness';
import { NOTE_PARAM, shortTitle, withNote } from './links';
import { NotePreview } from './NotePreview';
import { River } from './River';
import { snippetParts, useVaultSearch } from './search';
import {
  dayLabel,
  defaultRange,
  localToday,
  noteDay,
  RANGES,
  river,
  within,
  type Day,
  type RangeKey,
} from './timeline';
import { isTyping } from '../../../keys/typing';
import { onLoopback } from '../../../actions/devices/devices';
import { useSetup } from '../../../actions/setup/setup';
import './vault.css';

type Scope = 'all' | 'project';

/**
 * The Vault tab (#20, DESIGN.md §4): the project's notes as a river over time, the list of
 * them by day, and the open note's preview, with its wiki links followed inside Signal and a
 * button that opens it in Obsidian. Search covers the whole Vault (or just this project)
 * through signald's FTS; `search.ts` is the module the command bar (#25) reuses.
 *
 * The open note is `?note=<path>` (`notePath()` in links.ts builds the link), so a note has
 * a URL and #19's Vault threads can open one. Without it the newest note is shown.
 */
export function VaultTab({ projectId }: { projectId: string }) {
  const all = useSignal((s) => s.state.notes);
  const project = useSignal((s) => s.state.projects[projectId]);
  // #31: a missing Vault folder is not the same as a project with no notes.
  const fresh = useFreshness(['vault']);
  const [params, setParams] = useSearchParams();
  const [today] = useState(() => localToday());
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const notes = useMemo(
    () => Object.values(all).filter((n) => n.projectId === projectId),
    [all, projectId],
  );
  const flow = useMemo(() => river(notes, today), [notes, today]);
  const days = useMemo(() => (flow ? [...flow.days].reverse() : []), [flow]);
  const [chosenRange, setRange] = useState<RangeKey | null>(null);
  const range = chosenRange ?? (flow ? defaultRange(flow) : 'all');
  const shownFlow = useMemo(
    () => flow && within(flow, RANGES.find((r) => r.key === range)!.days),
    [flow, range],
  );
  const prefixes = project?.aliases ?? [];

  const asked = params.get(NOTE_PARAM);
  const newest = days[0]?.notes[0]?.path ?? null;
  const openPath = asked ?? newest;
  const openNote = openPath ? all[openPath] : undefined;

  const search = useVaultSearch(query, { projectId: scope === 'project' ? projectId : null });
  const searching = query.trim() !== '';

  const open = (path: string) => setParams((p) => withNote(p, path), { replace: true });
  const pick = (d: Day) => open(d.notes[0]!.path);

  // Keep the open note in sight in the list, as the river or a link moves it.
  useEffect(() => {
    if (!openPath) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-path="${CSS.escape(openPath)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [openPath, searching]);

  // `/` jumps to search, as on the Issues tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (params.get('issue') !== null || isTyping(e.target)) return;
      e.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const name = project?.name ?? projectId;
  // No Vault is set, rather than one with nothing for this project in it.
  const setup = useSetup((s) => s.status);
  if (setup && !setup.vault && Object.keys(all).length === 0)
    return (
      <Pane title="Vault" meta="no notes folder yet">
        <p className="vault-empty">
          Keep a folder of markdown notes, an Obsidian vault say, and Signal draws them here as a
          river and ties each one to the issues it names.
        </p>
        {onLoopback() && (
          <p className="vault-empty">
            <button
              type="button"
              className="vault-tag"
              onClick={() => useSetup.getState().setOpen(true)}
            >
              choose a folder…
            </button>
          </p>
        )}
      </Pane>
    );

  return (
    <div className="vault">
      <Pane
        title="River"
        className="vault-river"
        meta={
          flow ? (
            <>
              {flow.total} notes since {dayLabel(flow.start)}
              {flow.cloud > 0 && (
                <span className="vriver-cloud-ink"> · ░ {flow.cloud} in the cloud</span>
              )}
            </>
          ) : (
            'no notes yet'
          )
        }
      >
        {flow ? (
          <River
            river={shownFlow!}
            selected={openNote?.projectId === projectId ? noteDay(openNote) : null}
            onPick={pick}
            tools={
              <span className="vault-scope" role="group" aria-label="River range">
                {RANGES.map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    className="vault-tag"
                    aria-pressed={range === r.key}
                    onClick={() => setRange(r.key)}
                  >
                    {r.label}
                  </button>
                ))}
              </span>
            }
          />
        ) : fresh.kind === 'error' || fresh.kind === 'waiting' ? (
          <p className="vault-empty">{emptyWords(fresh, `No notes belong to ${name}.`)}</p>
        ) : (
          <p className="vault-empty">
            No notes belong to {name} yet. A note joins a project when its title starts with one of
            the project’s prefixes
            {prefixes.length > 0 && (
              <>
                {' '}
                (
                {prefixes.map((p, i) => (
                  <span key={p}>
                    {i > 0 && ', '}
                    <q>{p.trim()}</q>
                  </span>
                ))}
                )
              </>
            )}
            . Search still covers the whole Vault.
          </p>
        )}
      </Pane>

      <div className="vault-grid">
        <Pane
          title={searching ? 'Search' : 'Notes'}
          className="vault-list"
          meta={
            searching
              ? search.status === 'error'
                ? search.error
                : `${search.hits.length}${search.hits.length === 50 ? '+' : ''} ${search.hits.length === 1 ? 'match' : 'matches'}${search.status === 'searching' ? ' · searching…' : ''}`
              : `${notes.length} in ${name}`
          }
        >
          <div className="vault-tools">
            <label className="vault-search">
              <span className="label">search the vault</span>
              <input
                ref={searchBox}
                type="search"
                value={query}
                placeholder="faucet, grass, #557…   /"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.preventDefault();
                    setQuery('');
                  }
                }}
              />
            </label>
            <div className="vault-scope" role="group" aria-label="Search in">
              {(['all', 'project'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className="vault-tag"
                  aria-pressed={scope === s}
                  onClick={() => setScope(s)}
                >
                  {s === 'all' ? 'every note' : name}
                </button>
              ))}
            </div>
          </div>

          <div className="vault-scroll" ref={list}>
            {searching ? (
              <ol className="vault-hits">
                {search.hits.map((h) => (
                  <li key={h.note.path}>
                    <NoteButton
                      note={h.note}
                      title={
                        h.note.projectId === projectId
                          ? shortTitle(h.note.title, prefixes)
                          : h.note.title
                      }
                      open={h.note.path === openPath}
                      onOpen={open}
                      aside={h.note.date ?? undefined}
                    >
                      <span className="vault-snippet">
                        {snippetParts(h.snippet).map((p, i) =>
                          p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
                        )}
                      </span>
                    </NoteButton>
                  </li>
                ))}
                {search.status === 'ok' && search.hits.length === 0 && (
                  <li className="vault-quiet">Nothing in the Vault matches.</li>
                )}
              </ol>
            ) : (
              days.map((d) => (
                <section key={d.day} className="vault-day" aria-label={dayLabel(d.day)}>
                  <h3 className="vault-day-head">
                    <span>{dayLabel(d.day)}</span>
                    <span className="vault-day-count">{d.notes.length}</span>
                  </h3>
                  <ul>
                    {d.notes.map((n) => (
                      <li key={n.path}>
                        <NoteButton
                          note={n}
                          title={shortTitle(n.title, prefixes)}
                          open={n.path === openPath}
                          onOpen={open}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        </Pane>

        <NotePreview projectId={projectId} path={openPath} />
      </div>
    </div>
  );
}

function NoteButton({
  note,
  title,
  open,
  onOpen,
  aside,
  children,
}: {
  note: Note;
  title: string;
  open: boolean;
  onOpen: (path: string) => void;
  aside?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className="vault-note"
      data-path={note.path}
      data-cloud={note.cloudOnly || undefined}
      aria-current={open || undefined}
      title={note.title}
      onClick={() => onOpen(note.path)}
    >
      <span className="vault-note-line">
        {note.cloudOnly && (
          <span className="vault-cloud-mark" role="img" aria-label="in the cloud, not downloaded">
            ░
          </span>
        )}
        <span className="vault-note-title">{title}</span>
        {aside && <span className="vault-note-aside">{aside}</span>}
      </span>
      {children}
    </button>
  );
}
