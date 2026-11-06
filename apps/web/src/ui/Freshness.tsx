import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  SOURCE_LABEL,
  SOURCE_NAMES,
  ageText,
  worstFreshness,
  type Freshness,
  type SourceName,
  type Sources,
} from '@signal/shared';
import { useSignal, type Link } from '../store/signal';
import { lagLine, useGithubLag } from './lag';
import './Freshness.css';

// #31: real data only. Every pane and tab can say how old what it shows is, and when a source
// is failing it says what's wrong and how to fix it, instead of showing a blank or a false
// "nothing here".

/**
 * What the screen should say about some data. `line` is the line to signald itself being down:
 * nothing on screen can be newer than the last thing it heard.
 */
export type View = Freshness | { kind: 'line'; ageMs: number | null };

/** A source's view, or the worst of several, at `now`, given the line to signald. */
export function viewOf(
  sources: Sources,
  names: readonly SourceName[],
  link: Link,
  heardAt: number | null,
  now: number,
): View {
  const worst = worstFreshness(sources, names, now);
  // A source that's failing says more than a line that's down; anything else is as old as the line.
  if (link !== 'live' && heardAt !== null && worst.kind !== 'error')
    return { kind: 'line', ageMs: now - heardAt };
  return worst;
}

/** `Date.now()`, ticking every `everyMs`, so ages stay true while nothing else changes. */
export function useClock(everyMs = 5_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** The view of some sources, kept current with the clock and the line. */
export function useFreshness(names: readonly SourceName[]): View {
  const sources = useSignal((s) => s.state.sources);
  const link = useSignal((s) => s.link);
  const heardAt = useSignal((s) => s.heardAt);
  const now = useClock();
  return viewOf(sources, names, link, heardAt, now);
}

const GLYPH: Record<View['kind'], string> = {
  fresh: '◇',
  waiting: '…',
  stale: '◆',
  line: '◆',
  error: '✕',
};

const names = (list: readonly SourceName[]) => list.map((n) => SOURCE_LABEL[n]).join(' and ');

/**
 * The view in a few characters, for a pane's meta line: `12 s`, `40 min old`, `unread`. A
 * failure's message is the tooltip's and the alert's: eighteen panes saying it overflow.
 */
export function shortText(view: View): string {
  switch (view.kind) {
    case 'fresh':
      return ageText(view.ageMs);
    case 'waiting':
      return 'waiting for a first read';
    case 'stale':
      return `${ageText(view.ageMs)} old`;
    case 'line':
      return view.ageMs === null ? 'signald not heard' : `as of ${agoText(view.ageMs)}`;
    case 'error':
      return view.ageMs === null ? 'unread' : `${ageText(view.ageMs)} old`;
  }
}

/** The view in a sentence, for a tooltip or a screen reader. */
export function longText(view: View, sources: readonly SourceName[]): string {
  const what = names(sources);
  switch (view.kind) {
    case 'fresh':
      return `${what} read ${view.ageMs < 10_000 ? 'just now' : `${agoText(view.ageMs)}`}.`;
    case 'waiting':
      return `${what}: waiting for a first read.`;
    case 'stale':
      return `${SOURCE_LABEL[view.source]} last read ${agoText(view.ageMs)}; what's here may be out of date.`;
    case 'line':
      return `The line to signald is down; everything here is as of ${view.ageMs === null ? 'the last connection' : `${agoText(view.ageMs)}`}.`;
    case 'error':
      return `${SOURCE_LABEL[view.source]}: ${view.problem.message}. ${view.problem.hint}`;
  }
}

/**
 * How old a pane's data is, in its meta line. `quiet` keeps it out of the way while all is
 * well: the small project panes only speak up when they're behind.
 */
export function FreshnessTag({
  sources,
  quiet = false,
  bare = false,
}: {
  sources: readonly SourceName[];
  quiet?: boolean;
  /** The glyph alone, for the smallest panes; the words stay in the tooltip. */
  bare?: boolean;
}) {
  const view = useFreshness(sources);
  if (quiet && (view.kind === 'fresh' || view.kind === 'waiting')) return null;
  return <FreshnessTagView view={view} sources={sources} bare={bare} />;
}

export function FreshnessTagView({
  view,
  sources,
  bare = false,
}: {
  view: View;
  sources: readonly SourceName[];
  bare?: boolean;
}) {
  const long = longText(view, sources);
  return (
    <span className="fresh-tag" data-kind={view.kind} title={long}>
      <span aria-hidden="true">{GLYPH[view.kind]}</span>
      {bare ? <span className="visually-hidden">{long}</span> : ` ${shortText(view)}`}
    </span>
  );
}

/** A hint's `code` spans, as code. */
function Hint({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) => (
        <Fragment key={i}>{i % 2 === 1 ? <code>{part}</code> : part}</Fragment>
      ))}
    </>
  );
}

/**
 * A source that's failing or behind, said plainly with its fix, in the body of a pane or tab.
 * Renders nothing while every source is current.
 */
export function SourceAlert({ sources }: { sources: readonly SourceName[] }) {
  const view = useFreshness(sources);
  return <SourceAlertView view={view} />;
}

export function SourceAlertView({ view }: { view: View }) {
  let head: ReactNode;
  let body: ReactNode;
  let foot: ReactNode = null;
  switch (view.kind) {
    case 'fresh':
    case 'waiting':
      return null;
    case 'error':
      head = SOURCE_LABEL[view.source];
      body = view.problem.message;
      foot = <Hint text={view.problem.hint} />;
      break;
    case 'stale':
      head = SOURCE_LABEL[view.source];
      body = `hasn't read for ${ageText(view.ageMs)}; what's here may be out of date`;
      foot = 'signald reads again on its own; if this stays, check its log.';
      break;
    case 'line':
      head = 'signald';
      body = 'the line is down';
      foot = <Hint text="Start signald (`pnpm start`); Signal reconnects on its own." />;
      break;
  }
  const kept =
    view.kind === 'error'
      ? view.ageMs === null
        ? 'No good read since signald started.'
        : `Showing what it read ${agoText(view.ageMs)}.`
      : view.kind === 'line' && view.ageMs !== null
        ? `Everything here is as of ${agoText(view.ageMs)}.`
        : null;
  return (
    <div className="source-alert" data-kind={view.kind} role="status">
      <span className="source-alert-glyph" aria-hidden="true">
        {GLYPH[view.kind]}
      </span>
      <span className="source-alert-text">
        <span className="source-alert-head">
          <strong>{head}</strong> · {body}
          {kept && <span className="source-alert-kept"> · {kept}</span>}
        </span>
        <span className="source-alert-hint">{foot}</span>
      </span>
    </div>
  );
}

/**
 * Under a tab bar: each source the tab reads and how old it is, then an alert for any that's
 * failing or behind. One line when all is well.
 */
export function SourceLine({ sources }: { sources: readonly SourceName[] }) {
  const all = useSignal((s) => s.state.sources);
  const link = useSignal((s) => s.link);
  const heardAt = useSignal((s) => s.heardAt);
  const now = useClock();
  const quota = useSignal((s) => s.state.github);
  const githubLag = useGithubLag(sources.includes('github'));
  const views = sources.map((name) => [name, viewOf(all, [name], link, heardAt, now)] as const);
  const line = views.find(([, v]) => v.kind === 'line')?.[1];
  const bad = views.filter(([, v]) => v.kind === 'error' || v.kind === 'stale');
  // #275: how far GitHub's data trails GitHub, beside how old it is. A failing or stale source
  // says more, so the lag waits until GitHub reads again.
  const githubView = views.find(([name]) => name === 'github')?.[1];
  const lag = githubView?.kind === 'fresh' ? lagLine(githubLag, quota, now) : null;
  return (
    <div className="source-line">
      <span className="source-line-list label">
        {views.map(([name, view]) => (
          <span
            key={name}
            className="source-line-item"
            data-kind={view.kind}
            title={longText(view, [name])}
          >
            <span aria-hidden="true">{GLYPH[view.kind]} </span>
            {SOURCE_LABEL[name]} {view.kind === 'error' ? 'failing' : shortText(view)}
            {name === 'github' && lag && (
              <span className="source-line-lag" data-warn={lag.warn} title={lag.title}>
                {' · '}
                {lag.warn && <span aria-hidden="true">◆ </span>}
                {lag.text}
              </span>
            )}
          </span>
        ))}
      </span>
      {line && <SourceAlertView view={line} />}
      {bad.map(([name, view]) => (
        <SourceAlertView key={name} view={view} />
      ))}
    </div>
  );
}

/**
 * Under the Field's header: every source that's failing or behind, each with its fix, and the
 * line to signald when it's down. Nothing at all while the whole workshop is current.
 */
export function SourceBar() {
  const all = useSignal((s) => s.state.sources);
  const link = useSignal((s) => s.link);
  const heardAt = useSignal((s) => s.heardAt);
  const now = useClock();
  const line = viewOf(all, [], link, heardAt, now);
  const bad = SOURCE_NAMES.map((name) => [name, viewOf(all, [name], 'live', null, now)] as const)
    // Usage has its own meter in the header, which already says how to get a first reading.
    .filter(([name, v]) => name !== 'usage' && (v.kind === 'error' || v.kind === 'stale'));
  if (line.kind !== 'line' && bad.length === 0) return null;
  return (
    <div className="source-bar">
      {line.kind === 'line' && <SourceAlertView view={line} />}
      {bad.map(([name, view]) => (
        <SourceAlertView key={name} view={view} />
      ))}
    </div>
  );
}

/**
 * An empty list's words that don't lie: "nothing" is only true when the source read it. While
 * the source fails, it's "nothing as of" when it last read, or "can't tell yet".
 */
export function emptyWords(view: View, nothing: string): string {
  if (view.kind === 'error' || view.kind === 'line')
    return view.ageMs === null
      ? "Can't tell: no good read since signald started."
      : `${nothing.replace(/\.$/, '')} as of ${agoText(view.ageMs)}, the last good read.`;
  if (view.kind === 'waiting') return 'Waiting for a first read…';
  return nothing;
}

/** "3 min ago", but never "just now ago". */
function agoText(ms: number): string {
  const age = ageText(ms);
  return age === 'just now' ? age : `${age} ago`;
}
