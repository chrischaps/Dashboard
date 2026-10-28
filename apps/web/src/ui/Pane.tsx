import type { CSSProperties, MouseEventHandler, ReactNode } from 'react';
import { Link } from 'react-router';
import type { PaneDepth, PaneSize } from './encodings';
import './Pane.css';

interface PaneOwnProps {
  /** Tracked-caps name, e.g. the repo. */
  title: string;
  /** One line under the title: branch, CI, age. */
  meta?: ReactNode;
  /** The big Oxanium number: the pane's open count. */
  count?: number;
  countLabel?: string;
  /** Area. Omit to fill the container (side panels, lists). */
  size?: PaneSize;
  /** Time since the last touch; 0 is in front. */
  depth?: PaneDepth;
  /** Degrees about the vertical axis. Layout only; it carries no meaning. */
  tilt?: number;
  tone?: 'signal' | 'attention';
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

/** A pane is a real link, a real button, or (when nothing happens on click) a section. */
type PaneTarget =
  | { to: string; href?: never; onClick?: never }
  | { href: string; to?: never; onClick?: never }
  | { onClick: MouseEventHandler<HTMLButtonElement>; to?: never; href?: never }
  | { to?: never; href?: never; onClick?: never };

export type PaneProps = PaneOwnProps & PaneTarget;

export function Pane({
  title,
  meta,
  count,
  countLabel = 'open',
  size,
  depth = 0,
  tilt = 0,
  tone = 'signal',
  footer,
  children,
  className,
  style,
  ...target
}: PaneProps) {
  const props = {
    className: ['pane', className].filter(Boolean).join(' '),
    'data-size': size ?? 'fill',
    'data-depth': depth,
    'data-tone': tone,
    style: { '--tilt': `${tilt}deg`, ...style } as CSSProperties,
  };

  const body = (
    <>
      <span className="pane-frame" aria-hidden="true" />
      <span className="pane-body">
        <span className="pane-head">
          <span className="pane-heading">
            <span className="pane-title">{title}</span>
            {meta && <span className="pane-meta">{meta}</span>}
          </span>
          {count !== undefined && (
            <span className="pane-count">
              <span className="pane-number">{count}</span>
              {size !== 'xs' && <span className="pane-count-label">{countLabel}</span>}
            </span>
          )}
        </span>
        {children && <span className="pane-content">{children}</span>}
        {footer && <span className="pane-footer">{footer}</span>}
      </span>
    </>
  );

  if (target.to !== undefined) {
    return (
      <Link {...props} to={target.to}>
        {body}
      </Link>
    );
  }
  if (target.href !== undefined) {
    return (
      <a {...props} href={target.href}>
        {body}
      </a>
    );
  }
  if (target.onClick) {
    return (
      <button {...props} type="button" onClick={target.onClick}>
        {body}
      </button>
    );
  }
  return (
    <section {...props} aria-label={title}>
      {body}
    </section>
  );
}
