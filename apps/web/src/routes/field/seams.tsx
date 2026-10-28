import type { ComponentType } from 'react';
import { NeedsYou } from './NeedsYou';
import { StreamPane } from './StreamPane';
import { Traces } from './Traces';

// The two places later M1 work plugs into the Field without touching its layout.

/**
 * Inside each project pane, between its heading and its last commit: a lime trace per
 * working session and a cyan tick per claim (#11). Renders nothing when there are none,
 * and the pane looks as it would without it.
 */
export function PaneTraces(props: { projectId: string }) {
  return <Traces projectId={props.projectId} />;
}

/**
 * The column beside the Field, top to bottom: decisions waiting on you (#12), then the
 * Stream of recent activity (#11). Each renders a full-width `<Pane>` (no `size`). While the
 * list is empty the column isn't drawn and the Field takes the full width.
 */
export const FIELD_SIDE: { key: string; Pane: ComponentType }[] = [
  { key: 'needs-you', Pane: NeedsYou },
  { key: 'stream', Pane: StreamPane },
];
