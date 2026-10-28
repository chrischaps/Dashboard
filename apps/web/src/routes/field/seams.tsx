import type { ComponentType } from 'react';
import { NeedsYou } from './NeedsYou';

// The two places later M1 work plugs into the Field without touching its layout.

/**
 * Inside each project pane, between its heading and its last commit: #11 draws a lime trace
 * per working session and a cyan tick per claim here. Render nothing when there are none,
 * and the pane looks as it does today.
 */
export function PaneTraces(props: { projectId: string }) {
  void props;
  return null;
}

/**
 * The column beside the Field, top to bottom: #11 adds `{ key: 'stream', Pane: Stream }` and
 * #12 adds `{ key: 'needs-you', Pane: NeedsYou }`. Each renders a full-width `<Pane>` (no
 * `size`). While the list is empty the column isn't drawn and the Field takes the full width.
 */
export const FIELD_SIDE: { key: string; Pane: ComponentType }[] = [
  { key: 'needs-you', Pane: NeedsYou },
];
