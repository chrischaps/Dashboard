import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { isTyping, within } from '../../../keys/typing';
import { ISSUE_PARAM, PR_PARAM } from '../route';
import type { IssueStatus, Tone } from './model';
import './tables.css';

// Pieces the Sessions, Worktrees and CI tabs (#16) share: the table frame, a state word with
// its glyph, an issue that opens Issue focus, and a clock for ages.

/**
 * A table whose rows stack as cards at phone width, so nothing is off to the side. j / k (and the
 * arrows) walk a cursor down its rows, as on the Issues tab (#30); the cursor is the focused
 * row, so Tab goes on into that row's actions and Enter follows its first link.
 */
export function Table({
  label,
  head,
  children,
}: {
  label: string;
  head: string[];
  children: ReactNode;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const [params] = useSearchParams();
  // Issue focus or PR focus over the tab has the keys.
  const covered = params.get(ISSUE_PARAM) !== null || params.get(PR_PARAM) !== null;

  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const rows = [...(body.current?.rows ?? [])];
      if (rows.length === 0) return;
      const k = e.key;
      const at = rows.findIndex((r) => r.contains(document.activeElement));
      if (k === 'j' || k === 'k' || k === 'ArrowDown' || k === 'ArrowUp') {
        // The arrows belong to the tab bar while it has focus.
        if (k.startsWith('Arrow') && within(e.target, '[role="tablist"]')) return;
        e.preventDefault();
        const down = k === 'j' || k === 'ArrowDown';
        const to =
          at < 0
            ? down
              ? 0
              : rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, at + (down ? 1 : -1)));
        const row = rows[to]!;
        row.tabIndex = -1;
        row.focus();
        row.scrollIntoView({ block: 'nearest' });
      } else if (k === 'Enter' && at >= 0 && e.target === rows[at]) {
        const link = rows[at]!.querySelector<HTMLAnchorElement>('a[href]');
        if (!link) return;
        e.preventDefault();
        link.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [covered]);

  // #249: at phone width each row stacks as a card, and a cell says which column it was.
  const headKey = head.join('\n');
  useLayoutEffect(() => {
    const names = headKey.split('\n');
    for (const row of body.current?.rows ?? [])
      [...row.cells].forEach((cell, i) => {
        if (names[i]) cell.dataset.label = names[i];
      });
  });

  return (
    <div className="ptable-wrap">
      <table className="ptable" aria-label={label}>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body}>{children}</tbody>
      </table>
    </div>
  );
}

export function State({
  glyph,
  tone,
  children,
}: {
  glyph?: string;
  tone: Tone;
  children: ReactNode;
}) {
  return (
    <span className="pstate" data-tone={tone}>
      {glyph && <span aria-hidden="true">{glyph} </span>}
      {children}
    </span>
  );
}

const ISSUE_GLYPH: Record<string, string> = {
  open: '◇',
  claimed: '◇',
  decide: '◆',
  closed: '✓',
  unknown: '?',
};

/** `#216 · closed`. The number opens Issue focus over this tab (#17). */
export function IssueCell({ issue }: { issue: IssueStatus | null }) {
  const { pathname } = useLocation();
  if (!issue) return <span className="label">unlinked</span>;
  const why = issue.inferred
    ? 'not among the open issues GitHub reported, so closed'
    : (issue.title ?? undefined);
  return (
    <span className="pissue" title={why}>
      <Link to={`${pathname}?${ISSUE_PARAM}=${issue.n}`} replace className="pissue-n">
        #{issue.n}
      </Link>
      <State glyph={ISSUE_GLYPH[issue.text]} tone={issue.tone}>
        {issue.text}
      </State>
    </span>
  );
}

/** `Date.now()`, ticking every 30 s, so "8m ago" stays true while the tab is open. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** An empty tab says what it would show and why it's empty. */
export function Empty({ children }: { children: ReactNode }) {
  return <span className="pempty">{children}</span>;
}
