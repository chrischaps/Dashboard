/**
 * The drill-down (DESIGN.md §3, Pane anatomy): the clicked pane's glass grows to fill the
 * viewport while the Field recedes behind it, and shrinks back into the same pane on the way
 * out. With reduced motion it is a crossfade: nothing scales. The Field stays mounted the whole
 * time, so its positions, its list/field view and the page's scroll are where they were.
 */

const OPEN_MS = 460;
const CLOSE_MS = 380;
const FADE_MS = 200;
const EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

export interface PullParts {
  /** The glass that grows out of the pane. */
  frame: HTMLElement;
  /** The dimming layer between the Field and the shell. */
  scrim: HTMLElement;
  /** The shell's words: header, tabs, the tab's body. */
  content: HTMLElement;
}

export const reducedMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.dataset.motion === 'reduce';

/** The pane on the Field for this project: its glass in the stage, or its row in the list. */
export function paneFor(projectId: string): HTMLElement | null {
  const slot = document.querySelector<HTMLElement>(
    `[data-project-pane="${CSS.escape(projectId)}"]`,
  );
  return slot?.querySelector<HTMLElement>('.pane') ?? slot;
}

/** The pane's box as `inset` keyframe values; null when it's gone or off screen entirely. */
function insetOf(pane: HTMLElement | null): Keyframe | null {
  if (!pane) return null;
  const r = pane.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  if (r.width === 0 || r.bottom < 0 || r.top > vh) return null;
  return {
    top: `${r.top}px`,
    left: `${r.left}px`,
    right: `${vw - r.right}px`,
    bottom: `${vh - r.bottom}px`,
  };
}

const FULL: Keyframe = { top: '0px', left: '0px', right: '0px', bottom: '0px' };

/** Bring the pane forward. `from` is the pane on the Field, or null to fade in (a deep link). */
export function pullForward(parts: PullParts, from: HTMLElement | null): Promise<void> {
  const start = insetOf(from);
  if (reducedMotion() || !start) return fadeAll(parts, 'in');
  const { frame, scrim, content } = parts;
  const opts = { duration: OPEN_MS, easing: EASE };
  return settle([
    frame.animate(
      [
        { ...start, opacity: 0.6 },
        { ...FULL, opacity: 1 },
      ],
      opts,
    ),
    scrim.animate([{ opacity: 0 }, { opacity: 1 }], opts),
    // The words arrive once the glass is mostly there, so they never read squeezed.
    content.animate(
      [
        { opacity: 0, transform: 'translateY(10px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: OPEN_MS * 0.55, delay: OPEN_MS * 0.45, easing: EASE, fill: 'backwards' },
    ),
  ]);
}

/** Send it back: the glass shrinks into its pane (wherever the pane is now). */
export function pushBack(parts: PullParts, to: HTMLElement | null): Promise<void> {
  const end = insetOf(to);
  if (reducedMotion() || !end) return fadeAll(parts, 'out');
  const { frame, scrim, content } = parts;
  const opts = { duration: CLOSE_MS, easing: EASE, fill: 'forwards' as const };
  return settle([
    content.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: CLOSE_MS * 0.3,
      easing: 'linear',
      fill: 'forwards',
    }),
    frame.animate(
      [
        { ...FULL, opacity: 1 },
        { ...end, opacity: 0.6 },
      ],
      opts,
    ),
    scrim.animate([{ opacity: 1 }, { opacity: 0 }], opts),
  ]);
}

function fadeAll({ frame, scrim, content }: PullParts, dir: 'in' | 'out'): Promise<void> {
  const keys = dir === 'in' ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
  const opts = { duration: FADE_MS, easing: 'linear', fill: 'forwards' as const };
  return settle([frame, scrim, content].map((el) => el.animate(keys, opts)));
}

const settle = (animations: Animation[]) =>
  Promise.all(animations.map((a) => a.finished.catch(() => undefined))).then(() => undefined);

/**
 * Hold the page still under the shell. A scrollbar that was there leaves its gutter behind
 * (`scrollbar-gutter`, so to the subpixel), because the Field re-lays itself out when its width
 * changes by even one pixel. Returns the release.
 */
export function lockScroll(): () => void {
  const html = document.documentElement;
  const y = window.scrollY;
  const hadBar = window.innerWidth > html.clientWidth;
  const before = { overflow: html.style.overflow, gutter: html.style.scrollbarGutter };
  if (hadBar) html.style.scrollbarGutter = 'stable';
  html.style.overflow = 'hidden';
  return () => {
    html.style.overflow = before.overflow;
    html.style.scrollbarGutter = before.gutter;
    window.scrollTo(window.scrollX, y);
  };
}
