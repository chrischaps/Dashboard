import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router';
import { create } from 'zustand';
import { commandsFor, type Command, type CommandContext } from '../actions/seams';
import { findProject } from '../routes/project/model';
import {
  ISSUE_PARAM,
  PROJECT_ROOT,
  parseIssueParam,
  parseProjectPath,
} from '../routes/project/route';
import { snippetParts, useVaultSearch } from '../routes/project/vault/search';
import { useSignal } from '../store/signal';
import { Pane } from '../ui/Pane';
import { marks } from './fuzzy';
import { noteCommand } from './goCommands';
import { listRows, noteRows, type Row, type Section, type Where } from './list';
import { loadRecents, remember, type Recent } from './recents';
import './command.css';

// The command bar (#25): Ctrl K (⌘K) from anywhere, one box for going places and doing
// things. It lists `commandsFor()` (every ticket's verbs, #24's seam), ranks them as you type,
// and adds Vault notes from #20's search underneath. Mounted once, in Shell.tsx.

interface BarStore {
  open: boolean;
  setOpen(open: boolean): void;
  toggle(): void;
}

export const useCommandBar = create<BarStore>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
}));

/** Opens the bar, for a button that shows where it is. */
export const openCommandBar = (): void => useCommandBar.getState().setOpen(true);

const isToggle = (e: globalThis.KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';

export function CommandBar() {
  const open = useCommandBar((s) => s.open);
  useEffect(() => {
    // Capture phase: ahead of anything focused (a text box, the launch form) and the browser's
    // own Ctrl K (its search bar).
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isToggle(e)) return;
      e.preventDefault();
      e.stopPropagation();
      useCommandBar.getState().toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return open ? <Bar /> : null;
}

const GLYPH: Record<Command['group'], string> = {
  go: '→',
  launch: '✦',
  skill: '⌁',
  session: '▣',
};

const SECTION: Record<Section, string> = {
  recent: 'recent',
  here: 'here',
  commands: 'commands',
  notes: 'notes',
};

const PAGE = 8;

/** The ticket a pending command waits on, for its tag: "#22". */
const ticketOf = (pending: string) => /#\d+/.exec(pending)?.[0] ?? 'soon';

function Bar() {
  const close = () => useCommandBar.getState().setOpen(false);
  const navigate = useNavigate();
  const location = useLocation();
  const state = useSignal((s) => s.state);

  const where = useMemo((): Where => {
    const splat = matchPath(`/${PROJECT_ROOT}/*`, location.pathname)?.params['*'];
    const route = splat === undefined ? null : parseProjectPath(splat, findProject(state));
    const issue = parseIssueParam(new URLSearchParams(location.search).get(ISSUE_PARAM));
    return { projectId: route?.projectId ?? null, issue: route ? issue : null };
  }, [location.pathname, location.search, state]);

  const ctx = useMemo(
    (): CommandContext => ({
      state,
      projectId: where.projectId,
      navigate: (to) => void navigate(to),
    }),
    [state, where.projectId, navigate],
  );

  const [recents, setRecents] = useState<Recent[]>(() => loadRecents());
  const commands = useMemo(() => {
    const seen = new Set<string>();
    const out: Command[] = [];
    for (const c of commandsFor(ctx)) if (!seen.has(c.id) && seen.add(c.id)) out.push(c);
    // Recent notes aren't verbs, so no source lists them; keep them reachable here.
    for (const r of recents) {
      const note = r.id.startsWith('note:') ? state.notes[r.id.slice(5)] : undefined;
      if (note && !seen.has(r.id)) out.push(noteCommand(note, ctx));
    }
    return out;
  }, [ctx, recents, state.notes]);

  const [query, setQuery] = useState('');
  const listed = useMemo(
    () => listRows(commands, query, recents, where),
    [commands, query, recents, where],
  );

  const typed = query.trim();
  const vault = useVaultSearch(typed.length >= 2 ? typed : '', { limit: 12, debounceMs: 90 });
  const notes = useMemo(() => {
    if (typed.length < 2) return [];
    const listedIds = new Set(listed.map((r) => r.command.id));
    const cmds = vault.hits
      .map((h) =>
        noteCommand(
          h.note,
          ctx,
          snippetParts(h.snippet)
            .map((p) => p.text)
            .join(''),
        ),
      )
      .filter((c) => !listedIds.has(c.id));
    return noteRows(cmds, typed);
  }, [vault.hits, typed, ctx, listed]);

  const rows: Row[] = useMemo(() => [...listed, ...notes], [listed, notes]);
  const [active, setActive] = useState(0);
  const current = rows[Math.min(active, rows.length - 1)];

  // Keypress → rows on the page, measured each time: the footer says it, the PR quotes it.
  // Taken when React commits the rows, so a background tab's slow frames don't count.
  const typedAt = useRef<number | null>(null);
  const [rowsMs, setRowsMs] = useState<number | null>(null);
  const [notesMs, setNotesMs] = useState<number | null>(null);
  useLayoutEffect(() => {
    const t0 = typedAt.current;
    if (t0 !== null) setRowsMs(performance.now() - t0);
  }, [listed]);
  useEffect(() => {
    const t0 = typedAt.current;
    if (vault.status === 'ok' && t0 !== null) setNotesMs(performance.now() - t0);
  }, [vault]);

  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => {
      // Back where it was, unless what ran put focus somewhere on purpose (the launch form).
      const now = document.activeElement;
      if (!now || now === document.body) before?.focus?.({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [active, rows]);

  const run = (row: Row | undefined) => {
    if (!row) return;
    setRecents(remember({ id: row.command.id, label: row.command.label }));
    close();
    row.command.run(ctx);
  };

  const move = (to: number) => {
    const n = rows.length;
    if (n > 0) setActive(((to % n) + n) % n);
  };
  const at = Math.min(active, Math.max(0, rows.length - 1));

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    let handled = true;
    if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey) || (ctrl && e.key === 'n'))
      move(at + 1);
    else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) || (ctrl && e.key === 'p'))
      move(at - 1);
    else if (e.key === 'PageDown') setActive(Math.min(rows.length - 1, at + PAGE));
    else if (e.key === 'PageUp') setActive(Math.max(0, at - PAGE));
    else if (ctrl && e.key === 'Home') setActive(0);
    else if (ctrl && e.key === 'End') setActive(Math.max(0, rows.length - 1));
    else if (e.key === 'Enter') run(current);
    else if (e.key === 'Escape') {
      // Ahead of the project shell's Esc, which would close what's under the bar.
      if (query) {
        setQuery('');
        setActive(0);
      } else close();
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) close();
  };

  const project = where.projectId ? state.projects[where.projectId] : null;
  const scope = project
    ? `${project.name}${where.issue !== null ? ` · #${where.issue}` : ''}`
    : 'the Field';
  const optionId = (i: number) => `cmdbar-row-${i}`;

  return (
    <div className="cmdbar" role="presentation" onMouseDown={backdrop}>
      <div className="cmdbar-dialog" role="dialog" aria-modal="true" aria-label="Command bar">
        <Pane title="Command" meta={`from ${scope}`} className="cmdbar-pane">
          <div className="cmdbar-field">
            <span className="cmdbar-prompt" aria-hidden="true">
              ›
            </span>
            <input
              ref={input}
              className="cmdbar-input"
              role="combobox"
              aria-expanded="true"
              aria-controls="cmdbar-list"
              aria-autocomplete="list"
              aria-activedescendant={current ? optionId(at) : undefined}
              aria-label="Search projects, issues, notes, skills and commands"
              placeholder="go anywhere · do anything — projects, issues, notes, skills"
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(e) => {
                typedAt.current = performance.now();
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKey}
            />
            <kbd className="cmdbar-kbd">esc</kbd>
          </div>

          <ul ref={list} id="cmdbar-list" className="cmdbar-list" role="listbox">
            {rows.map((row, i) => {
              const c = row.command;
              const head = i === 0 || rows[i - 1]!.section !== row.section;
              const selected = i === at;
              return (
                <li
                  key={`${row.section}:${c.id}`}
                  id={optionId(i)}
                  role="option"
                  aria-selected={selected}
                  className="cmdbar-row"
                  data-section={row.section}
                  data-head={head ? SECTION[row.section] : undefined}
                  data-pending={c.pending ? '' : undefined}
                  onMouseMove={() => i !== at && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(row)}
                >
                  <span className="cmdbar-glyph" aria-hidden="true">
                    {row.section === 'notes' || c.id.startsWith('note:') ? '¶' : GLYPH[c.group]}
                  </span>
                  <span className="cmdbar-text">
                    <span className="cmdbar-label">
                      {marks(c.label, row.at).map((p, k) =>
                        p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>,
                      )}
                    </span>
                    {c.hint && <span className="cmdbar-hint">{c.hint}</span>}
                  </span>
                  {c.pending && (
                    <span className="cmdbar-soon" title={c.pending}>
                      ◇ {ticketOf(c.pending)}
                    </span>
                  )}
                  {selected && (
                    <span className="cmdbar-enter" aria-hidden="true">
                      ↵
                    </span>
                  )}
                </li>
              );
            })}
            {rows.length === 0 && (
              <li className="cmdbar-empty" role="presentation">
                {vault.status === 'searching'
                  ? 'searching the Vault…'
                  : `nothing matches “${typed}”`}
              </li>
            )}
          </ul>

          <footer className="cmdbar-foot label">
            <span>
              {current?.command.pending ? (
                <span className="cmdbar-foot-soon">◇ {current.command.pending}</span>
              ) : (
                <span className="key-hint">↑↓ move · ↵ run · esc close</span>
              )}
            </span>
            <span className="cmdbar-gap" />
            <span title="keypress to rows on the page, and to Vault notes (debounced 90 ms)">
              {listed.length} of {commands.length}
              {rowsMs !== null && typed && ` · ${rowsMs.toFixed(0)} ms`}
              {typed.length >= 2 &&
                (vault.status === 'searching'
                  ? ' · notes…'
                  : vault.status === 'error'
                    ? ' · notes offline'
                    : ` · ${notes.length} notes${notesMs !== null ? ` · ${notesMs.toFixed(0)} ms` : ''}`)}
            </span>
          </footer>
        </Pane>
      </div>
    </div>
  );
}
