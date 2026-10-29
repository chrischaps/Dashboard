import type { ButtonHTMLAttributes, ReactNode } from 'react';
import './primitives.css';

/** Block sparkline: commits per week, oldest first. Zero weeks keep a 1 px floor. */
export function Sparkline({
  values,
  label = 'Commits per week, last 8 weeks',
}: {
  values: readonly number[];
  label?: string;
}) {
  const max = Math.max(1, ...values);
  return (
    <span className="sparkline" role="img" aria-label={`${label}: ${values.join(', ')}`}>
      {values.map((v, i) => (
        <span key={i} className="sparkline-bar" style={{ height: `${(v / max) * 100}%` }} />
      ))}
    </span>
  );
}

type Tone = 'neutral' | 'signal' | 'live' | 'attention';

const GLYPH: Record<Tone, string> = { neutral: '', signal: '◇', live: '●', attention: '◆' };

/**
 * A chip: a short state or skill. It is a button when it does something, otherwise text.
 * Each tone carries its glyph, so state never rests on color alone.
 */
export function Chip({
  tone = 'neutral',
  children,
  onClick,
  pressed,
}: {
  tone?: Tone;
  children: ReactNode;
  onClick?: () => void;
  pressed?: boolean;
}) {
  const content = (
    <>
      {GLYPH[tone] && (
        <span className="chip-glyph" aria-hidden="true">
          {GLYPH[tone]}
        </span>
      )}
      {children}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className="chip"
        data-tone={tone}
        aria-pressed={pressed}
        onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return (
    <span className="chip chip-static" data-tone={tone}>
      {content}
    </span>
  );
}

/**
 * A button says what pressing it does (#73). One that opens a further step (a form, a confirm,
 * a picker, Issue focus to decide in) and does nothing until a later click ends its label in
 * `…`, one character, U+2026: `Send an agent…`, `Stop…`. One that acts at once (runs, sends,
 * closes, navigates, toggles, shows more) doesn't, and neither does the go button inside the
 * step. A button that only sometimes asks follows what this click will do. The ellipsis is
 * "more input follows", not "working": a busy label is a gerund (`stopping…`), never a bare `…`.
 */
export const asksFirst = (label: string, asks = true): string => (asks ? `${label}…` : label);

export function Button({
  variant = 'primary',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'attention' | 'ghost' }) {
  return (
    <button
      type="button"
      {...rest}
      className={['button', className].filter(Boolean).join(' ')}
      data-variant={variant}
    />
  );
}

/** A lime trace: one agent session at work. The dot runs while the session is live. */
export function Trace({
  issue,
  children,
  live,
}: {
  issue: string;
  children: ReactNode;
  live: boolean;
}) {
  return (
    <span className="trace" data-live={live}>
      <span className="trace-issue">{issue}</span>
      <span className="trace-line" aria-hidden="true" />
      <span className="trace-text">{children}</span>
    </span>
  );
}
