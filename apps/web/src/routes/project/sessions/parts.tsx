import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { ISSUE_PARAM } from '../route';
import type { IssueStatus, Tone } from './model';
import './tables.css';

// Pieces the Sessions, Worktrees and CI tabs (#16) share: the table frame, a state word with
// its glyph, an issue that opens Issue focus, and a clock for ages.

/** A table that scrolls sideways in its own box at phone width, never the page. */
export function Table({
  label,
  head,
  children,
}: {
  label: string;
  head: string[];
  children: ReactNode;
}) {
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
        <tbody>{children}</tbody>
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
