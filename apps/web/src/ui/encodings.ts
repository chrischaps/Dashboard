// The encodings in DESIGN.md §3 are the same everywhere, so the mapping from data to
// pane size and depth lives here rather than in each screen.

export const PANE_SIZES = ['xs', 's', 'm', 'l', 'xl'] as const;
export type PaneSize = (typeof PANE_SIZES)[number];

export const PANE_DEPTHS = [0, 1, 2, 3] as const;
export type PaneDepth = (typeof PANE_DEPTHS)[number];

/**
 * Pane area follows open issues on a square-root scale, with a floor so a repo with none
 * still has a pane. `max` is the busiest repo in view.
 */
export function sizeForOpen(open: number, max: number): PaneSize {
  if (open <= 0 || max <= 0) return 'xs';
  const t = Math.sqrt(Math.min(open, max) / max);
  const index = Math.min(PANE_SIZES.length - 1, Math.floor(t * PANE_SIZES.length));
  return PANE_SIZES[Math.max(1, index)]!;
}

/** Depth follows days since the last touch: in front if today, at the back after 10+ days. */
export function depthForDays(days: number): PaneDepth {
  if (days < 1) return 0;
  if (days < 4) return 1;
  if (days < 10) return 2;
  return 3;
}
