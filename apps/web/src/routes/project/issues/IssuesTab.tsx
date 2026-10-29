import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { openLaunch } from '../../../actions/launch';
import { useSignal } from '../../../store/signal';
import { Button } from '../../../ui/primitives';
import { Pane } from '../../../ui/Pane';
import { emptyWords, useFreshness } from '../../../ui/Freshness';
import { age } from '../../field/model';
import { ISSUE_PARAM, projectPath } from '../route';
import {
  filterRows,
  issueRows,
  labelFacets,
  moveCursor,
  nextSort,
  sortRows,
  STATUS_TEXT,
  type IssueRow,
  type SortKey,
  type StateFilter,
} from './model';
import { getIssueView, useIssueSelection, useIssueView } from './selection';
import { isTyping, within } from '../../../keys/typing';
import './issues.css';

const DAY = 86_400_000;
/** Labels offered before "more": the most used, plus any already chosen. */
const LABELS_SHOWN = 8;
const STATES: StateFilter[] = ['open', 'closed', 'all'];
const COLUMNS: { key: SortKey | 'labels'; label: string }[] = [
  { key: 'n', label: '#' },
  { key: 'title', label: 'Issue' },
  { key: 'labels', label: 'Labels' },
  { key: 'status', label: 'State' },
  { key: 'updated', label: 'Updated' },
];

/**
 * The project's issues (#15, DESIGN.md §4, mock-up `D-Project`): filter by state and label,
 * search, sort by any column, and pick work with the keyboard. j / k move, x selects, Enter
 * opens Issue focus, / jumps to search. What's picked is `useIssueSelection(projectId)`, which
 * the launch form (#22) reads.
 */
export function IssuesTab({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const state = useSignal((s) => s.state);
  const [now] = useState(() => Date.now());
  const [view, patch] = useIssueView(projectId);
  const { filter, sort, cursor } = view;
  const selection = useIssueSelection(projectId);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);

  const all = useMemo(() => issueRows(state, projectId), [state, projectId]);
  // #31: "no issues" only when GitHub read them; a project off GitHub has none to read.
  const fresh = useFreshness(['github']);
  const onGithub = /github\.com[/:]/i.test(state.projects[projectId]?.remote ?? '');
  const rows = useMemo(() => sortRows(filterRows(all, filter), sort), [all, filter, sort]);
  const facets = useMemo(() => labelFacets(all, filter), [all, filter]);
  const [allLabels, setAllLabels] = useState(false);
  const offered = allLabels
    ? facets
    : facets.filter((f, i) => i < LABELS_SHOWN || filter.labels.includes(f.label));
  const order = useMemo(() => rows.map((r) => r.n), [rows]);
  const chosen = useMemo(() => new Set(selection.selected), [selection.selected]);

  const point = useCallback((n: number) => patch({ cursor: n }), [patch]);
  const open = (n: number) =>
    void navigate(projectPath(projectId, 'issues', { issue: n }), { replace: true });

  // The keys work wherever focus is in the shell, except while typing or with Issue focus up.
  // Re-bound each render, as the shell binds Esc, so the handler always sees this render's rows.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (params.get(ISSUE_PARAM) !== null || isTyping(e.target)) return;
      const k = e.key;
      // Read at the keypress, not from this render: held keys can outrun React.
      const { cursor } = getIssueView(projectId);
      if (k === 'j' || k === 'k' || k === 'ArrowDown' || k === 'ArrowUp') {
        // The arrows belong to the tab bar while it has focus.
        if (k.startsWith('Arrow') && within(e.target, '[role="tablist"]')) return;
        e.preventDefault();
        patch({ cursor: moveCursor(order, cursor, k === 'j' || k === 'ArrowDown' ? 1 : -1) });
      } else if (k === 'x' && cursor !== null && order.includes(cursor)) {
        e.preventDefault();
        selection.toggle(cursor);
      } else if (k === 'Enter' && cursor !== null && order.includes(cursor)) {
        // Enter on a link or button does its own thing.
        if (within(e.target, 'a, button')) return;
        e.preventDefault();
        open(cursor);
      } else if (k === '/') {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Keep the cursor row in sight as j / k walk past the edge of the shell.
  useEffect(() => {
    if (cursor === null) return;
    body.current
      ?.querySelector<HTMLElement>(`[data-n="${cursor}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const visibleChosen = order.filter((n) => chosen.has(n));
  const allChosen = order.length > 0 && visibleChosen.length === order.length;
  const toggleAll = () =>
    selection.set(
      allChosen
        ? selection.selected.filter((n) => !order.includes(n))
        : [...selection.selected, ...order],
    );

  const toggleLabel = (l: string) =>
    patch({
      filter: {
        ...filter,
        labels: filter.labels.includes(l)
          ? filter.labels.filter((x) => x !== l)
          : [...filter.labels, l],
      },
    });

  const shown = rows.length === all.length ? `${rows.length}` : `${rows.length} of ${all.length}`;

  return (
    <Pane
      title="Issues"
      className="iss"
      meta={
        <>
          {shown} shown
          {selection.selected.length > 0 && (
            <span className="iss-meta-chosen"> · {selection.selected.length} selected</span>
          )}
        </>
      }
    >
      <div className="iss-tools">
        <label className="iss-search">
          <span className="label">search</span>
          <input
            ref={search}
            type="search"
            value={filter.query}
            placeholder="#557, words, a label…   /"
            onChange={(e) => patch({ filter: { ...filter, query: e.target.value } })}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Enter') {
                // Leave the field and hand the keys back to the table.
                e.preventDefault();
                if (e.key === 'Escape' && filter.query) patch({ filter: { ...filter, query: '' } });
                else e.currentTarget.blur();
              }
            }}
          />
        </label>
        <div className="iss-states" role="group" aria-label="State">
          {STATES.map((s) => (
            <button
              key={s}
              type="button"
              className="iss-tag"
              aria-pressed={filter.state === s}
              onClick={() => patch({ filter: { ...filter, state: s } })}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {facets.length > 0 && (
        <div className="iss-labels" role="group" aria-label="Labels, any of">
          <span className="label">labels</span>
          {offered.map(({ label, count }) => (
            <button
              key={label}
              type="button"
              className="iss-tag"
              data-decide={label === 'needs-decision' || undefined}
              aria-pressed={filter.labels.includes(label)}
              onClick={() => toggleLabel(label)}
            >
              {label} <span className="iss-tag-count">{count}</span>
            </button>
          ))}
          {facets.length > offered.length || allLabels ? (
            <button
              type="button"
              className="iss-clear"
              aria-expanded={allLabels}
              onClick={() => setAllLabels(!allLabels)}
            >
              {allLabels ? 'fewer' : `${facets.length - offered.length} more`}
            </button>
          ) : null}
          {filter.labels.length > 0 && (
            <button
              type="button"
              className="iss-clear"
              onClick={() => patch({ filter: { ...filter, labels: [] } })}
            >
              clear
            </button>
          )}
        </div>
      )}

      <div className="iss-scroll">
        <table className="iss-table">
          <thead>
            <tr>
              <th scope="col" className="iss-check">
                <input
                  type="checkbox"
                  aria-label={allChosen ? 'Deselect every shown issue' : 'Select every shown issue'}
                  checked={allChosen}
                  ref={(el) => {
                    if (el) el.indeterminate = visibleChosen.length > 0 && !allChosen;
                  }}
                  onChange={toggleAll}
                  disabled={order.length === 0}
                />
              </th>
              {COLUMNS.map(({ key, label }) =>
                key === 'labels' ? (
                  <th key={key} scope="col" className="iss-col-labels">
                    {label}
                  </th>
                ) : (
                  <th
                    key={key}
                    scope="col"
                    className={`iss-col-${key}`}
                    aria-sort={
                      sort.key === key
                        ? sort.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      className="iss-sort"
                      onClick={() => patch({ sort: nextSort(sort, key) })}
                    >
                      {label}
                      <span className="iss-sort-dir" aria-hidden="true">
                        {sort.key === key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}
                      </span>
                    </button>
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody ref={body}>
            {rows.map((r) => (
              <Row
                key={r.n}
                row={r}
                href={projectPath(projectId, 'issues', { issue: r.n })}
                active={r.n === cursor}
                chosen={chosen.has(r.n)}
                updated={age((now - Date.parse(r.updatedAt)) / DAY)}
                onToggle={selection.toggle}
                onPoint={point}
              />
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="iss-empty label">
            {all.length > 0
              ? 'nothing matches'
              : !onGithub
                ? 'this project has no GitHub remote, so it has no issues here'
                : emptyWords(
                    fresh,
                    `no open issues in ${state.projects[projectId]?.name ?? projectId}`,
                  )}
          </p>
        )}
      </div>

      <footer className="iss-foot">
        {selection.selected.length > 0 ? (
          <>
            <span className="label iss-foot-chosen">picked for launch</span>
            {selection.selected.map((n) => (
              <button
                key={n}
                type="button"
                className="iss-tag iss-picked"
                aria-label={`Remove #${n} from the selection`}
                onClick={() => selection.toggle(n)}
              >
                #{n} <span aria-hidden="true">×</span>
              </button>
            ))}
            <button type="button" className="iss-clear" onClick={selection.clear}>
              clear
            </button>
            <span className="iss-foot-next">
              <Button
                onClick={() =>
                  openLaunch({
                    projectId,
                    issues: selection.selected,
                    skillId: null,
                    from: 'issues',
                  })
                }
              >
                Launch {selection.selected.length}…
              </Button>
            </span>
          </>
        ) : (
          <span className="label">
            <kbd>j</kbd> <kbd>k</kbd> move · <kbd>x</kbd> select · <kbd>enter</kbd> open ·{' '}
            <kbd>/</kbd> search
          </span>
        )}
      </footer>
    </Pane>
  );
}

/** One issue. Memoized, so moving the cursor re-renders two rows, not the table. */
const Row = memo(function Row({
  row,
  href,
  active,
  chosen,
  updated,
  onToggle,
  onPoint,
}: {
  row: IssueRow;
  href: string;
  active: boolean;
  chosen: boolean;
  updated: string;
  onToggle: (n: number) => void;
  onPoint: (n: number) => void;
}) {
  return (
    <tr
      data-n={row.n}
      data-status={row.status}
      data-active={active || undefined}
      aria-selected={chosen}
      onPointerDown={() => onPoint(row.n)}
    >
      <td className="iss-check">
        <input
          type="checkbox"
          aria-label={`Select #${row.n}`}
          checked={chosen}
          onChange={() => onToggle(row.n)}
        />
      </td>
      <td className="iss-n">{row.n}</td>
      <td className="iss-title">
        <Link to={href} replace>
          {row.title}
        </Link>
      </td>
      <td className="iss-labels-cell">
        <span className="iss-label-list">
          {row.labels.map((l) => (
            <span key={l} className="iss-label">
              {l}
            </span>
          ))}
        </span>
      </td>
      <td className="iss-status">
        {STATUS_TEXT[row.status]}
        {row.subIssues && (
          <span
            className="iss-sub"
            title={`${row.subIssues.completed} of ${row.subIssues.total} sub-issues closed`}
          >
            {' '}
            {row.subIssues.completed}/{row.subIssues.total}
          </span>
        )}
      </td>
      <td className="iss-updated label">{updated}</td>
    </tr>
  );
});
